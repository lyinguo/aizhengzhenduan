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
        for instance in vector.get("instances", []):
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


def process_report(report_id: str) -> None:
    """Called by the existing worker; row locking prevents duplicate processing."""
    with SessionLocal() as db:
        report = db.scalar(select(AnalysisReport).where(AnalysisReport.id == report_id).with_for_update(skip_locked=True))
        if not report or report.state != "queued":
            return
        if report.expires_at <= utcnow():
            report.state = "expired"
            db.commit()
            return
        report.state = "running"
        report.started_at = utcnow()
        db.commit()
        try:
            slide = db.get(Slide, report.slide_id)
            if not slide or slide.state != "ready":
                raise ValueError("切片已不可用")
            jobs = list(db.scalars(select(Job).where(Job.slide_id == slide.id, Job.state == "succeeded", Job.id.in_(report.job_ids_json))))
            jobs = latest_jobs(jobs)
            summaries = scoped_summaries(jobs, slide, report.scope_json)
            interpretation = generate(slide_context(slide), summaries, report.scope_json)
            narrative = _rule_narrative(interpretation)
            engine = "rule-based-v1"
            generated = {}
            settings = get_settings()
            if settings.report_llm_base_url and settings.report_llm_model:
                generated = generate_report(interpretation, summaries, report.scope_json, report.clinical_context)
                narrative, engine = generated["narrative"], generated["engine"]
            covered = {summary["job_id"] for summary in summaries if not summary.get("statistics_unavailable")}
            image_jobs = [job for job in jobs if job.id in covered and
                          (job.kind == "nuclei_segmentation" or load_manifest(job.artifact_dir or "").get("overlay"))]
            evidence, evidence_notes = [], []
            by_id = {row["job_id"]: row for row in summaries}
            for job in image_jobs[:6]:
                selection = select_evidence(job, slide, report.scope_json, by_id[job.id])
                if selection:
                    evidence.append(_evidence(report, slide, job, len(evidence), selection))
                else:
                    evidence_notes.append({"job_id": job.id, "kind": job.kind,
                        "reason": ("虚拟染色图像不作为病灶定位证据；可在对应模型查看并从任务产物导出预测原图。"
                                   if job.kind in {"virtual_her2", "virtual_shg"} else "当前范围未找到可定位的目标预测或完整原生结果；没有用中心截图代替分析证据。")})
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
                report.error_message = str(exc) if isinstance(exc, ReportGenerationError) else "报告生成失败，请检查切片、结果瓦片或已配置的解读服务。"
                report.finished_at = utcnow()
                db.commit()


def _image_bytes(report, evidence: dict) -> bytes:
    return (report_directory(report.id) / f"evidence-{int(evidence['index'])}.png").read_bytes()


def provenance_lines(data: dict) -> list[str]:
    trace = data.get("provenance")
    if not trace:
        return []
    return ["## 生成追溯", f"模型：{trace.get('model_requested')}",
            f"模型权重 SHA-256：{trace.get('weights_sha256') or '未记录'}",
            f"提示版本：{trace.get('prompt_version')}", f"请求 SHA-256：{trace.get('request_sha256')}",
            f"响应 ID：{trace.get('response_id')}", f"运行位置：{trace.get('location')}",
            f"来源分析任务：{', '.join(str(row.get('job_id')) for row in trace.get('source_evidence', []))}",
            "生成文本未经临床核验，须人工复核。"]


def measurement_rows(data: dict) -> list[dict]:
    rows = []
    source = (data.get("provenance") or {}).get("input_snapshot") or {}
    for item in source.get("evidence", []):
        if item.get("statistics_unavailable"):
            continue
        prefix = {"evidence_id": item["evidence_id"], "kind": item.get("kind")}
        for key, label in (("foreground_coverage_percent_of_sampled_pixels", "前景覆盖率"),
                           ("positive_probability_area_percent_of_sampled_pixels", "阳性概率区域占比")):
            if key in item:
                rows.append({**prefix, "label": label, "value": item[key], "unit": "%"})
        for value in item.get("class_area_percent_of_classified_pixels", []):
            rows.append({**prefix, "label": value.get("label", ""), "value": value.get("percent"), "unit": "% 已分类区域"})
        for value in item.get("class_patch_percent_of_classified_samples", []):
            rows.append({**prefix, "label": value.get("label", ""), "value": value.get("percent"), "unit": "% 已分类图块"})
        if "total_nuclei" in item:
            rows.append({**prefix, "label": "细胞核数量", "value": item["total_nuclei"], "unit": "个"})
    return rows


def measurement_lines(data: dict) -> list[str]:
    rows = measurement_rows(data)
    return (["## 原始分析指标（直接来自结果，不由语言模型生成）"] +
            [f"{row['evidence_id']} · {row['label']}：{row['value']}{row['unit']}" for row in rows]) if rows else []


def selection_caption(evidence: dict) -> str:
    selection = evidence.get("selection") or {}
    if not selection:
        return evidence["caption"]
    return (f"{evidence['caption']} {selection['description']} "
            f"来源任务：{selection['source_job_id']}；方法：{selection['method']}；"
            f"{selection['metric']}={selection['score']} {selection['score_unit']}。{selection['limitation']}")


def export_markdown(report) -> str:
    data = report.result_json
    parts = [f"# {data['title']}", f"切片：{data['slide']['name']}", f"范围：{json.dumps(data['scope'], ensure_ascii=False)}",
             f"引擎：{data['engine']}", f"时间：{data['generated_at']}", data["narrative"]]
    if data.get("clinical_context"):
        parts.extend(["## 用户补充资料（未经核验）", data["clinical_context"]])
    parts.extend(provenance_lines(data))
    parts.extend(measurement_lines(data))
    for evidence in data["evidence"]:
        encoded = base64.b64encode(_image_bytes(report, evidence)).decode()
        parts.extend([f"## {evidence['kind']}", selection_caption(evidence), json.dumps(evidence["geometry"], ensure_ascii=False),
                      f"![局部复核图](data:image/png;base64,{encoded})"])
    parts.append(data["disclaimer"])
    return "\n\n".join(parts)


def export_html(report) -> str:
    data = report.result_json
    text = "".join(f"<p>{escape(line)}</p>" for line in data["narrative"].splitlines() if line)
    clinical = f"<h2>用户补充资料（未经核验）</h2><p>{escape(data['clinical_context'])}</p>" if data.get("clinical_context") else ""
    trace = "".join(f"<p>{escape(line)}</p>" for line in provenance_lines(data) + measurement_lines(data))
    images = []
    for evidence in data["evidence"]:
        encoded = base64.b64encode(_image_bytes(report, evidence)).decode()
        images.append(f"<figure><h3>{escape(evidence['kind'])}</h3><img alt='局部复核图' src='data:image/png;base64,{encoded}'><figcaption>{escape(selection_caption(evidence))}<br>{escape(json.dumps(evidence['geometry'], ensure_ascii=False))}</figcaption></figure>")
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{escape(data['title'])}</title>
<style>body{{font:16px/1.7 sans-serif;max-width:900px;margin:40px auto;padding:24px;color:#173c34}}img{{max-width:100%}}figure{{break-inside:avoid}}p{{white-space:pre-wrap}}footer{{border-top:1px solid #ccc}}@media print{{body{{margin:0}}}}</style></head>
<body><h1>{escape(data['title'])}</h1><p>Lamina Workbench · {escape(data['slide']['name'])}</p><p>范围：{escape(json.dumps(data['scope'], ensure_ascii=False))}</p>
<p>引擎：{escape(data['engine'])} · {escape(data['generated_at'])}</p>{text}{clinical}{trace}{''.join(images)}<footer>{escape(data['disclaimer'])}</footer></body></html>"""


def export_pdf(report) -> bytes:
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Image as PDFImage

    if "STSong-Light" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    styles = getSampleStyleSheet()
    for name in ("Normal", "Title", "Heading1", "Heading2", "Heading3"):
        style = styles[name]
        style.fontName = "STSong-Light"
        style.leading = max(style.leading, 16)
    data = report.result_json
    stream = BytesIO()
    story = [Paragraph(escape(data["title"]), styles["Title"]),
             Paragraph(escape(f"Lamina Workbench · {data['slide']['name']}"), styles["Normal"]),
             Paragraph(escape(f"引擎：{data['engine']} · {data['generated_at']}"), styles["Normal"]),
             Paragraph(escape("范围：" + json.dumps(data["scope"], ensure_ascii=False)), styles["Normal"])]
    lines = data["narrative"].splitlines()
    if data.get("clinical_context"):
        lines += ["## 用户补充资料（未经核验）", data["clinical_context"]]
    lines += provenance_lines(data)
    lines += measurement_lines(data)
    for line in lines:
        if line.strip():
            story.extend([Spacer(1, 5), Paragraph(escape(line.lstrip("# ")), styles["Heading2"] if line.startswith("#") else styles["Normal"])])
    for evidence in data["evidence"]:
        story.extend([Spacer(1, 12), Paragraph(escape(evidence["kind"] + " · " + selection_caption(evidence)), styles["Normal"]),
                      PDFImage(BytesIO(_image_bytes(report, evidence)), width=240, height=240, kind="proportional"),
                      Paragraph(escape(json.dumps(evidence["geometry"], ensure_ascii=False)), styles["Normal"])])
    story.extend([Spacer(1, 12), Paragraph(escape(data["disclaimer"]), styles["Normal"])])
    SimpleDocTemplate(stream, title=data["title"], author="Lamina Workbench").build(story)
    return stream.getvalue()
