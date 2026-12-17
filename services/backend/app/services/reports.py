"""Persistent, scoped research reports and self-contained exports.

An optional configured LLM can write the narrative. With no provider configured the
engine is explicitly rule-based; no medical model, stain or diagnosis is simulated.
"""
from __future__ import annotations

import base64
from datetime import timedelta
from html import escape
from io import BytesIO
import json
import logging
import math
from pathlib import Path
from uuid import UUID

import numpy as np
import psutil
from PIL import Image, ImageDraw
from sqlalchemy import select

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.models.entities import AnalysisReport, Job, Slide, utcnow
from app.services.interpretation import generate, slide_context
from app.services.generative import generate_report, ReportGenerationError
from app.services.evidence_selection import select_evidence
from app.services.jobview import read_vector
from app.services.scoped_results import bounds, latest_jobs, scoped_summaries
from app.services.slide_io import get_reader
from app.services.tiles import _lut_for, load_manifest

logger = logging.getLogger(__name__)


def report_directory(report_id: str) -> Path:
    return get_settings().data_root / "reports" / str(UUID(report_id))


def _evidence(report, slide, job, index: int, selection: dict) -> dict:
    geometry = selection["geometry"]
    x, y = geometry["min_x"], geometry["min_y"]
    width, height = geometry["max_x"] - x, geometry["max_y"] - y
    reader = get_reader(slide.source_path)
    target_ds = max(1, width / 512, height / 512)
    levels = [i for i in range(len(reader.level_dimensions)) if reader.level_downsample(i) <= target_ds]
    arr = reader.read_region(x, y, width, height, levels[-1] if levels else 0)
    base = Image.fromarray(arr).convert("RGB")
    base.thumbnail((512, 512))
    manifest = load_manifest(job.artifact_dir or "")
    overlay = manifest.get("overlay")
    layer = Image.new("RGBA", base.size)
    if overlay:
        ds = float(overlay.get("downsample") or max(slide.width0 / overlay["width"], slide.height0 / overlay["height"]))
        ox, oy = float(overlay.get("origin_x", 0)), float(overlay.get("origin_y", 0))
        gx0, gy0 = int((x - ox) // ds), int((y - oy) // ds)
        gx1, gy1 = math.ceil((x + width - ox) / ds), math.ceil((y + height - oy) / ds)
        raw = np.zeros((max(1, gy1 - gy0), max(1, gx1 - gx0)), dtype=np.uint8)
        ts = int(overlay.get("tile_size", 254))
        for ty in range(gy0 // ts, math.ceil(gy1 / ts)):
            for tx in range(gx0 // ts, math.ceil(gx1 / ts)):
                p = Path(job.artifact_dir) / "overlay" / str(overlay["max_level"]) / f"{tx}_{ty}.png"
                if not p.exists():
                    continue
                with Image.open(p) as tile:
                    a = np.asarray(tile.convert("L"))
                    left, top = max(gx0, tx * ts), max(gy0, ty * ts)
                    right, bottom = min(gx1, tx * ts + a.shape[1]), min(gy1, ty * ts + a.shape[0])
                    if right > left and bottom > top:
                        raw[top - gy0:bottom - gy0, left - gx0:right - gx0] = a[top - ty * ts:bottom - ty * ts, left - tx * ts:right - tx * ts]
        palette = overlay.get("palette") or {row["key"]: row["color"] for row in overlay.get("legend", [])}
        lut = _lut_for(overlay.get("type", "mask"), json.dumps(palette), json.dumps(overlay.get("ramp") or [[0, "#000000"], [255, "#D64550"]]))
        native = Image.fromarray(lut[raw], "RGBA")
        layer = native.transform(base.size, Image.Transform.AFFINE,
                                 (width / ds / base.width, 0, (x - ox) / ds - gx0,
                                  0, height / ds / base.height, (y - oy) / ds - gy0), Image.Resampling.NEAREST)
        alpha = layer.getchannel("A").point(lambda value: int(value * 0.55))
        layer.putalpha(alpha)
    elif job.kind == "nuclei_segmentation":
        vector = read_vector(job) or {}
        colors = {row["key"]: row["color"] for row in vector.get("types", [])}
        draw = ImageDraw.Draw(layer)
        from app.services.analysis.tiled_nuclei import instances
        for instance in instances(job, vector, (x,y,x+width,y+height)):
            points = [((p[0] - x) * base.width / width, (p[1] - y) * base.height / height) for p in instance.get("points", [])]
            if len(points) >= 3:
                draw.polygon(points, outline=colors.get(instance.get("type"), "#f59e0b"))
    combined = Image.alpha_composite(base.convert("RGBA"), layer).convert("RGB")
    directory = report_directory(report.id)
    directory.mkdir(parents=True, exist_ok=True)
    filename = f"evidence-{index}.png"
    combined.save(directory / filename, "PNG")
    return {"index": index, "kind": job.kind, "job_id": job.id,
            "model": (job.result_json or {}).get("model"), "filename": filename,
            "caption": "基于已保存分析结果选择的局部复核图，非独立诊断结论。",
            "selection": selection,
            "geometry": {"min_x": x, "min_y": y, "max_x": x + width, "max_y": y + height}}


def _rule_narrative(interpretation: dict) -> str:
    sections = ["# 科研辅助分析报告", "## 分析依据"]
    sections.extend(f"- {row['label']}：{row['value']}；{row.get('detail', '')}" for row in interpretation["findings"])
    for title, key in (("观察", "observations"), ("复核建议", "suggestions"), ("局限与覆盖范围", "limitations")):
        sections.append(f"## {title}")
        sections.extend(f"- {line}" for line in interpretation[key])
    return "\n\n".join(sections)


def process_report(report_id: str) -> bool | None:
    """Called by the existing worker; row locking prevents duplicate processing."""
    with SessionLocal() as db:
        report = db.scalar(select(AnalysisReport).where(AnalysisReport.id == report_id).with_for_update(skip_locked=True))
        if not report or report.state != "queued":
            return
        settings = get_settings()
        if settings.report_llm_local and settings.report_llm_base_url and settings.report_llm_model:
            minimum = settings.report_llm_min_available_mib
            if minimum and psutil.virtual_memory().available < minimum * 1024**2:
                waiting = {"progress": {"stage": "memory", "done": 0, "total": 0}}
                if report.result_json != waiting:
                    report.result_json = waiting
                    db.commit()
                # Let the worker release its DB session before sleeping. No model
                # request has been sent and the generation deadline has not begun.
                return False
        def progress(stage: str, done: int = 0, total: int = 0) -> None:
            # No draft or clinical data is exposed while the job is running.
            report.result_json = {"progress": {"stage": stage, "done": done, "total": total}}
            db.commit()

        report.state = "running"
        report.started_at = utcnow()
        progress("statistics")
        try:
            slide = db.get(Slide, report.slide_id)
            if not slide or slide.state != "ready":
                raise ValueError("切片已不可用")
            jobs = list(db.scalars(select(Job).where(Job.slide_id == slide.id, Job.state == "succeeded", Job.id.in_(report.job_ids_json))))
            jobs = latest_jobs(jobs)
            summaries = scoped_summaries(jobs, slide, report.scope_json, db)
            interpretation = generate(slide_context(slide), summaries, report.scope_json)
            narrative = _rule_narrative(interpretation)
            engine = "rule-based-v1"
            generated = {}
            if settings.report_llm_base_url and settings.report_llm_model:
                progress("narrative")
                def writing(count):
                    stage = report.result_json["progress"]["stage"]
                    report.result_json = {"progress": {"stage": stage, "done": 0, "total": 0, "characters": count}}
                    db.commit()

                generated = generate_report(interpretation, summaries, report.scope_json, report.clinical_context,
                                            on_retry=lambda: progress("revising"), on_progress=writing)
                narrative, engine = generated["narrative"], generated["engine"]
            covered = {summary["job_id"] for summary in summaries if not summary.get("statistics_unavailable")}
            image_jobs = [job for job in jobs if job.id in covered and
                          (job.kind == "nuclei_segmentation" or load_manifest(job.artifact_dir or "").get("overlay"))]
            evidence, evidence_notes = [], []
            by_id = {row["job_id"]: row for row in summaries}
            targets = image_jobs[:6]
            for index, job in enumerate(targets):
                progress("evidence", index, len(targets))
                selection = select_evidence(job, slide, report.scope_json, by_id[job.id])
                if selection:
                    evidence.append(_evidence(report, slide, job, len(evidence), selection))
                else:
                    evidence_notes.append({"job_id": job.id, "kind": job.kind,
                        "reason": ("虚拟染色图像不作为病灶定位证据；可在对应模型查看并从任务产物导出预测原图。"
                                   if job.kind in {"virtual_her2", "virtual_shg"} else "当前范围未找到可定位的目标预测或完整原生结果；没有用中心截图代替分析证据。")})
            progress("saving")
            report_data = {"title": "科研辅助分析报告", "slide": interpretation["slide"], "scope": report.scope_json,
                                  "engine": engine, "clinical_context": report.clinical_context,
                                  "provenance": generated.get("provenance"), "sections": generated.get("sections"),
                                  "interpretation": interpretation, "narrative": narrative, "evidence": evidence,
                                  "evidence_notes": evidence_notes,
                                  "disclaimer": ("本报告由语言模型依据已记录的分析证据生成，内容须人工复核；仅供科研与教学参考，不构成诊断意见。"
                                                 if generated else interpretation["disclaimer"]),
                                  "generated_at": utcnow().isoformat() + "Z"}
            report_data["measurements"] = measurement_rows(report_data)
            report.result_json = report_data
            report.state = "succeeded"
            report.finished_at = utcnow()
            db.commit()
        except Exception as exc:
            logger.exception("Report generation failed: %s", report_id)
            db.rollback()
            report = db.get(AnalysisReport, report_id)
            if report:
                report.state = "failed"
                report.result_json = {}
                report.error_message = str(exc) if isinstance(exc, ReportGenerationError) else "报告生成失败，请检查切片、结果瓦片或已配置的解读服务。"
                report.finished_at = utcnow()
                db.commit()


def _image_bytes(report, evidence: dict) -> bytes:
    return (report_directory(report.id) / f"evidence-{int(evidence['index'])}.png").read_bytes()


def label(data, chinese, english):
    return english if data.get("language") == "en" else chinese


def provenance_lines(data: dict) -> list[str]:
    trace = data.get("provenance")
    if not trace:
        return []
    return ["## " + label(data, "生成追溯", "Generation provenance"),
            label(data, "模型：", "Model: ") + str(trace.get('model_requested')),
            label(data, "模型权重 SHA-256：", "Model weights SHA-256: ") + str(trace.get('weights_sha256') or label(data, "未记录", "Not recorded")),
            label(data, "提示版本：", "Prompt version: ") + str(trace.get('prompt_version')),
            label(data, "请求 SHA-256：", "Request SHA-256: ") + str(trace.get('request_sha256')),
            label(data, "响应 ID：", "Response ID: ") + str(trace.get('response_id')),
            label(data, "运行位置：", "Location: ") + str(trace.get('location')),
            label(data, "来源分析任务：", "Source analysis jobs: ") + ', '.join(str(row.get('job_id')) for row in trace.get('source_evidence', [])),
            label(data, "生成文本未经临床核验，须人工复核。", "Generated text has not been clinically validated and requires human review.")]


def measurement_rows(data: dict) -> list[dict]:
    if data.get("language") and "measurements" in data:
        return data["measurements"]
    rows = []
    source = (data.get("provenance") or {}).get("input_snapshot") or {}
    for item in source.get("evidence", []):
        if item.get("statistics_unavailable"):
            continue
        prefix = {"evidence_id": item["evidence_id"], "kind": item.get("kind")}
        for key, label in (("foreground_coverage_percent_of_sampled_pixels", "前景覆盖率"),
                           ("positive_probability_area_percent_of_sampled_pixels", "阳性概率区域占比"),
                           ("high_score_percent_of_saved_heatmap_grid", "热图高分网格占比（原始值≥128）")):
            if key in item:
                rows.append({**prefix, "label": label, "value": item[key], "unit": "%"})
        for value in item.get("class_area_percent_of_classified_pixels", []):
            rows.append({**prefix, "label": value.get("label", ""), "value": value.get("percent"), "unit": "% 已分类区域"})
        for value in item.get("class_patch_percent_of_classified_samples", []):
            rows.append({**prefix, "label": value.get("label", ""), "value": value.get("percent"), "unit": "% 已分类图块"})
        if "total_nuclei" in item:
            rows.append({**prefix, "label": "细胞核数量", "value": item["total_nuclei"], "unit": "个"})
        for value in item.get("nuclei_area_distribution", []):
            rows.append({**prefix, "label": value.get("label", "") + " · 实例掩码面积占比",
                         "value": value.get("percent"), "unit": "% 有效实例总面积"})
            rows.append({**prefix, "label": value.get("label", "") + " · 实例掩码面积",
                         "value": value.get("area_px"), "unit": "px²"})
    return rows


def measurement_lines(data: dict) -> list[str]:
    rows = measurement_rows(data)
    return (["## " + label(data, "原始分析指标（直接来自结果，不由语言模型生成）", "Original measurements (from saved results, not generated by the language model)")] +
            [f"{row['evidence_id']} · {row['label']}：{row['value']}{row['unit']}" for row in rows]) if rows else []


def selection_caption(evidence: dict, language="zh") -> str:
    selection = evidence.get("selection") or {}
    if not selection:
        return evidence["caption"]
    if language == "en":
        return (f"{evidence['caption']} {selection['description']} Source job: {selection['source_job_id']}; "
                f"method: {selection['method']}; {selection['metric']}={selection['score']} {selection['score_unit']}. {selection['limitation']}")
    return (f"{evidence['caption']} {selection['description']} "
            f"来源任务：{selection['source_job_id']}；方法：{selection['method']}；"
            f"{selection['metric']}={selection['score']} {selection['score_unit']}。{selection['limitation']}")


def export_markdown(report) -> str:
    data = report.result_json
    parts = [f"# {data['title']}", label(data, "切片：", "Slide: ") + data['slide']['name'],
             label(data, "范围：", "Scope: ") + json.dumps(data['scope'], ensure_ascii=False),
             label(data, "引擎：", "Engine: ") + data['engine'], label(data, "时间：", "Time: ") + data['generated_at'], data["narrative"]]
    if data.get("clinical_context"):
        parts.extend(["## " + label(data, "用户补充资料（未经核验）", "Supplementary user information (unverified)"), data["clinical_context"]])
    parts.extend(provenance_lines(data))
    parts.extend(measurement_lines(data))
    for evidence in data["evidence"]:
        encoded = base64.b64encode(_image_bytes(report, evidence)).decode()
        parts.extend([f"## {evidence['kind']}", selection_caption(evidence, data.get("language", "zh")), json.dumps(evidence["geometry"], ensure_ascii=False),
                      f"![{label(data, '局部复核图', 'Local review image')}](data:image/png;base64,{encoded})"])
    if data.get("translation"):
        parts += [label(data, "机器翻译须人工复核；原始报告 SHA-256：", "Machine translation requires review; original report SHA-256: ") + data["translation"]["source_report_sha256"]]
    parts.append(data["disclaimer"])
    return "\n\n".join(parts)


def export_html(report) -> str:
    data = report.result_json
    text = "".join(f"<p>{escape(line)}</p>" for line in data["narrative"].splitlines() if line)
    clinical = f"<h2>{label(data, '用户补充资料（未经核验）', 'Supplementary user information (unverified)')}</h2><p>{escape(data['clinical_context'])}</p>" if data.get("clinical_context") else ""
    trace = "".join(f"<p>{escape(line)}</p>" for line in provenance_lines(data) + measurement_lines(data))
    images = []
    for evidence in data["evidence"]:
        encoded = base64.b64encode(_image_bytes(report, evidence)).decode()
        images.append(f"<figure><h3>{escape(evidence['kind'])}</h3><img alt='{label(data, '局部复核图', 'Local review image')}' src='data:image/png;base64,{encoded}'><figcaption>{escape(selection_caption(evidence, data.get('language', 'zh')))}<br>{escape(json.dumps(evidence['geometry'], ensure_ascii=False))}</figcaption></figure>")
    translation = ("<p>" + label(data, "机器翻译须人工复核；原始报告 SHA-256：", "Machine translation requires review; original report SHA-256: ") + data["translation"]["source_report_sha256"] + "</p>") if data.get("translation") else ""
    return f"""<!doctype html><html lang="{label(data, 'zh-CN', 'en')}"><head><meta charset="utf-8"><title>{escape(data['title'])}</title>
<style>body{{font:16px/1.7 sans-serif;max-width:900px;margin:40px auto;padding:24px;color:#172033}}img{{max-width:100%}}figure{{break-inside:avoid}}p{{white-space:pre-wrap}}footer{{border-top:1px solid #ccc}}@media print{{body{{margin:0}}}}</style></head>
<body><h1>{escape(data['title'])}</h1><p>{escape(get_settings().app_name)} · {escape(data['slide']['name'])}</p><p>{label(data, '范围：', 'Scope: ')}{escape(json.dumps(data['scope'], ensure_ascii=False))}</p>
<p>{label(data, '引擎：', 'Engine: ')}{escape(data['engine'])} · {escape(data['generated_at'])}</p>{text}{clinical}{trace}{''.join(images)}{translation}<footer>{escape(data['disclaimer'])}</footer></body></html>"""


def export_pdf(report) -> bytes:
    import re
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Image as PDFImage

    if "STSong-Light" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    data = report.result_json
    styles = getSampleStyleSheet()
    for name in ("Normal", "Title", "Heading1", "Heading2", "Heading3"):
        style = styles[name]
        style.fontName = "Helvetica" if name == "Normal" else "Helvetica-Bold"
        style.leading = max(style.leading, 16)
    def pdf_text(value):
        text = escape(value)
        # Use Latin metrics for model names, hashes and IDs in either language.
        # CJK text and full-width punctuation retain the Unicode CID font.
        return re.sub(r"[^\x00-\xff]+", lambda match: '<font name="STSong-Light">' + match.group() + '</font>', text)
    stream = BytesIO()
    story = [Paragraph(pdf_text(data["title"]), styles["Title"]),
             Paragraph(pdf_text(f"{get_settings().app_name} · {data['slide']['name']}"), styles["Normal"]),
             Paragraph(pdf_text(label(data, "引擎：", "Engine: ") + f"{data['engine']} · {data['generated_at']}"), styles["Normal"]),
             Paragraph(pdf_text(label(data, "范围：", "Scope: ") + json.dumps(data["scope"], ensure_ascii=False)), styles["Normal"])]
    lines = data["narrative"].splitlines()
    if data.get("clinical_context"):
        lines += ["## " + label(data, "用户补充资料（未经核验）", "Supplementary user information (unverified)"), data["clinical_context"]]
    lines += provenance_lines(data)
    lines += measurement_lines(data)
    for line in lines:
        if line.strip():
            story.extend([Spacer(1, 5), Paragraph(pdf_text(line.lstrip("# ")), styles["Heading2"] if line.startswith("#") else styles["Normal"])])
    for evidence in data["evidence"]:
        story.extend([Spacer(1, 12), Paragraph(pdf_text(evidence["kind"] + " · " + selection_caption(evidence, data.get("language", "zh"))), styles["Normal"]),
                      PDFImage(BytesIO(_image_bytes(report, evidence)), width=240, height=240, kind="proportional"),
                      Paragraph(pdf_text(json.dumps(evidence["geometry"], ensure_ascii=False)), styles["Normal"])])
    story.extend([Spacer(1, 12), Paragraph(pdf_text(data["disclaimer"]), styles["Normal"])])
    if data.get("translation"):
        story.append(Paragraph(pdf_text(label(data, "机器翻译须人工复核；原始报告 SHA-256：", "Machine translation requires review; original report SHA-256: ") + data["translation"]["source_report_sha256"]), styles["Normal"]))
    SimpleDocTemplate(stream, title=data["title"], author=get_settings().app_name).build(story)
    return stream.getvalue()
