"""AI 辅助解读：基于已发布任务结果生成结构化科研辅助意见。

引擎为确定性规则（rule-based-v1）：只引用任务摘要中的实测指标，
不产生超出数据范围的结论，并固定附带「仅供科研」声明。
"""
from __future__ import annotations

from datetime import datetime, timezone

ENGINE = "rule-based-v1"
DISCLAIMER = "本解读由规则引擎依据已发布的任务指标生成，仅供科研与教学参考，不构成诊断意见。"


def _fmt_pct(value: float | None) -> str:
    return "无有效采样" if value is None else f"{value * 100:.1f}%"


def slide_context(slide) -> dict:
    return {"id": slide.id, "name": slide.name, "width": slide.width0, "height": slide.height0,
            "is_synthetic": bool({"synthetic", "合成示例"} & {str(tag).casefold() for tag in (slide.tags or [])})}


def generate(slide: dict, summaries: list[dict], scope: dict | None = None) -> dict:
    findings: list[dict] = []
    observations: list[str] = []
    suggestions: list[str] = []
    limitations: list[str] = []

    for summary in summaries:
        limitations.extend(summary.get("warnings") or [])
        if summary.get("statistics_unavailable"):
            limitations.append(f"{summary.get('result_name') or summary.get('kind')}：当前范围缺少完整结果覆盖，需要重新分析。")
            continue
        kind = summary.get("kind")
        if kind == "tissue_mask":
            coverage = summary.get("coverage")
            findings.append(
                {
                    "label": "组织前景估计",
                    "value": _fmt_pct(coverage),
                    "detail": f"分析网格 {summary['grid']['width']}×{summary['grid']['height']}，"
                    f"下采样 {summary['downsample']}×，设备 {summary.get('device', {}).get('type', 'cpu')}",
                }
            )
            if coverage is None:
                observations.append("所选范围内没有有效采样像素，无法估计组织前景。")
            elif coverage < 0.05:
                observations.append("组织前景占比很低，所选范围可能以空白背景为主。")
            elif coverage > 0.85:
                observations.append("所选范围几乎全部被判定为组织前景，空白区域很少。")
            else:
                observations.append(f"组织前景约占所选范围的 {_fmt_pct(coverage)}。")
        elif kind in {"tissue_semantic", "tumor_heatmap", "lung_segmentation", "fine_tissue"}:
            dist = summary.get("distribution") or []
            top = dist[0] if dist else None
            if dist or kind != "tumor_heatmap":
                findings.append(
                    {
                        "label": summary.get("result_name", "组织语义分割"),
                        "value": f"{len(dist)} 类",
                        "detail": (
                            f"占比最高：{top['label']} {top['percent']}%" if top else "无有效分类结果"
                        ),
                    }
                )
            if top:
                observations.append(
                    f"分类模型判定占比最高的组织类别为「{top['label']}」（{top['percent']}%）。"
                )
            if kind == "tumor_heatmap":
                frac = summary.get("positive_fraction")
                findings.append(
                    {
                        "label": "热图高分网格占比",
                        "value": _fmt_pct(frac),
                        "detail": f"保存原始值≥128；目标类别：{summary.get('positive_label')}；不是病理确诊阳性率",
                    }
                )
                if frac is not None and frac > 0.3:
                    observations.append("热图高分网格较多，需结合原图人工复核，不能据此确认肿瘤存在。")
                limitations.append("热图阈值统计来自量化模型分数，零值可能含空白或未分类网格；不是已校准患癌概率或病理确诊阳性率。")
            if len(dist) >= 2 and dist[1]["percent"] > 20:
                observations.append(
                    f"次要类别「{dist[1]['label']}」占 {dist[1]['percent']}%，提示组织成分较为混合。"
                )
        elif kind == "nuclei_segmentation":
            total = summary.get("total_nuclei", 0)
            density = summary.get("density_per_mm2")
            findings.append(
                {
                    "label": "细胞核计数",
                    "value": f"{total} 个",
                    "detail": f"密度 {density} 个/mm²" if density else "缺少校准值，密度以像素计",
                }
            )
            counts = {c["key"]: c for c in summary.get("counts", [])}
            if total:
                description = "、".join(f"{row.get('label', row['key'])} {row['percent']}%"
                                       for row in summary.get("counts", []) if row.get("count", 0) > 0)
                observations.append(f"共检出 {total} 个细胞核，分类模型/方法报告：{description}。")
            if density and density > 6000:
                observations.append("细胞核密度较高，提示细胞密集区域。")
            if summary.get("truncated"):
                limitations.append("细胞核实例数量超过上限，结果已按置信度截断。")
        elif kind == "virtual_her2":
            findings.append({"label": "HER2 虚拟染色（研究预测）", "value": "已生成",
                             "detail": "模型预测图像，不是免疫组化实测或 HER2 临床评分。"})
            observations.append("已生成 H&E 到 HER2 的研究预测图像；不能据此替代实际免疫组化检测。")
        elif kind == "virtual_shg":
            findings.append({"label": "SHG 虚拟染色（研究预测）", "value": "已生成",
                             "detail": "真实模型预测图像，不是实测 SHG 或胶原定量。"})
            observations.append("已生成 H&E 到 SHG 的研究预测图像，原始浮点预测及显示图分别保存；不能据此断言胶原比例。")
        elif kind == "similar_patches":
            matches = summary.get("matches") or []
            best = matches[0]["similarity"] if matches else None
            findings.append(
                {
                    "label": "相似图块检索",
                    "value": f"{len(matches)} 个匹配",
                    "detail": f"最高相似度 {best}" if best is not None else "无匹配",
                }
            )
            if best is not None:
                if best > 0.9:
                    observations.append("检索到高度相似的图块，可用于对照复核。")
                else:
                    observations.append("未检索到高相似度图块，提示该区域形态较为特殊。")

    if not findings:
        observations.append("当前范围内尚无已发布的分析结果。")
        suggestions.append("请先在分析面板中发起组织前景、语义分割或细胞核分割任务。")
    else:
        suggestions.append("建议在 20× 倍率下复核叠加层边界与代表性区域。")
        suggestions.append("如需定量对比，请导出任务摘要 JSON 与覆盖率 CSV 以便复现。")
    if any(row.get("kind") in {"tissue_semantic", "tumor_heatmap", "fine_tissue"} for row in summaries):
        limitations.append("分类与分型结果来自模型在采样网格上的推理，网格越粗估计越粗略。")
    if slide.get("is_synthetic"):
        limitations.append("合成演示切片与样例数据仅用于功能验证，不能代表真实切片分布。")

    return {
        "title": "科研辅助解读",
        "engine": ENGINE,
        "disclaimer": DISCLAIMER,
        "slide": slide,
        "scope": scope or {"type": "whole_slide"},
        "findings": findings,
        "observations": observations,
        "suggestions": suggestions,
        "limitations": list(dict.fromkeys(limitations)),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
