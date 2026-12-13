"""门户内容聚合：把 CMS 表组装成前端可直接渲染的结构。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.entities import (
    AnnotationCategory,
    AnnotationStat,
    CancerType,
    DemoSlide,
    Job,
    Organ,
    PortalSection,
    PortalStat,
    PortalStep,
    ShowcaseModel,
    SiteSetting,
    Slide,
)

PRIMARY_MODELS = [
    {"key": "semantic", "kind": "tissue_semantic", "title": "组织语义分割", "subtitle": "组织分类与分割"},
    {"key": "shg", "kind": "virtual_shg", "title": "虚拟 SHG 成像", "subtitle": "UW-LOCI H&E-to-SHG"},
    {"key": "nuclei", "kind": "nuclei_segmentation", "title": "细胞核分割与分型", "subtitle": "细胞实例分析"},
    {"key": "her2", "kind": "virtual_her2", "title": "HER2 虚拟染色", "subtitle": "BCI Attention-U-Net"},
    {"key": "tumor", "kind": "tumor_heatmap", "title": "肿瘤分布热图", "subtitle": "肿瘤区域分析"},
]


# Only renderable outputs belong in a public demo. Patch indices and similarity
# searches may refer to other project slides.
DEMO_KINDS = {model["kind"] for model in PRIMARY_MODELS} | {"tissue_mask", "fine_tissue", "lung_segmentation"}


def portal_payload(db: Session) -> dict:
    settings_map = {row.key: row.value_json for row in db.scalars(
        select(SiteSetting).where(SiteSetting.key.in_(("brand", "nav", "hero", "footer"))))}
    sections = [
        {
            "key": s.key,
            "title": s.title,
            "subtitle": s.subtitle,
            "body": s.body,
            "cta_label": s.cta_label,
            "cta_href": s.cta_href,
            "order": s.order_index,
            "config": s.config_json,
        }
        for s in db.scalars(select(PortalSection).order_by(PortalSection.order_index))
        if s.visible
    ]
    stats = [
        {"label": s.label, "value": s.value, "unit": s.unit, "note": s.note, "order": s.order_index}
        for s in db.scalars(select(PortalStat).order_by(PortalStat.order_index))
        if s.visible
    ]

    organs = []
    stat_by_organ = {a.organ_id: a for a in db.scalars(select(AnnotationStat))}
    for organ in db.scalars(select(Organ).order_by(Organ.order_index)):
        if not organ.visible:
            continue
        stat = stat_by_organ.get(organ.id)
        organs.append(
            {
                "id": organ.id,
                "code": organ.code,
                "name_zh": organ.name_zh,
                "name_en": organ.name_en,
                "description": organ.description,
                "instances": stat.instances if stat else 0,
                "categories": stat.categories if stat else 0,
                "as_of": stat.as_of if stat else None,
                "cancer_types": [
                    {
                        "id": ct.id,
                        "code": ct.code,
                        "name_zh": ct.name_zh,
                        "name_en": ct.name_en,
                        "cohort": ct.cohort,
                        "is_private": ct.is_private,
                    }
                    for ct in organ.cancer_types
                ],
            }
        )
    total_instances = sum(o["instances"] for o in organs)
    for organ in organs:
        organ["percent"] = round(organ["instances"] / total_instances * 100, 1) if total_instances else 0.0

    categories = [
        {
            "id": c.id,
            "organ_id": c.organ_id,
            "name": c.name,
            "name_en": c.name_en,
            "instances": c.instances,
            "color": c.color,
        }
        for c in db.scalars(select(AnnotationCategory).order_by(AnnotationCategory.order_index))
    ]

    models = [
        {
            "key": m.key,
            "title": m.title,
            "subtitle": m.subtitle,
            "badge": m.badge,
            "description": m.description,
            "kind": m.kind,
            "legend": m.legend_json,
            "order": m.order_index,
        }
        for m in db.scalars(select(ShowcaseModel).order_by(ShowcaseModel.order_index))
        if m.visible
    ]

    demo_slides = []
    from app.services.analysis.virtual_stain import available
    if available() and not any(m["kind"] == "virtual_her2" for m in models):
        models.append({"key": "her2", "title": "H&E→HER2 虚拟染色（研究预测）", "subtitle": "BCI attention_unet_32",
            "badge": "VIRTUAL HER2", "description": "真实模型预测，不替代免疫组化检测。", "kind": "virtual_her2", "legend": [], "order": 50})
    from app.services.analysis.lung import available as lung_available
    if lung_available() and not any(m["kind"] == "lung_segmentation" for m in models):
        models.append({"key": "lung", "title": "肺腺癌区域分割（研究基线）", "subtitle": "Lamina Lung U-Net",
            "badge": "LUAD SEGMENTATION", "description": "真实肺组织像素标注训练的分割基线。", "kind": "lung_segmentation", "legend": [], "order": 60})
    from app.services.analysis.shg import available as shg_available
    if shg_available() and not any(m["kind"] == "virtual_shg" for m in models):
        models.append({"key": "shg", "title": "H&E→SHG 虚拟染色（研究预测）", "subtitle": "UW-LOCI SHG generator",
            "badge": "VIRTUAL SHG", "description": "真实模型生成的SHG预测，非实测信号。", "kind": "virtual_shg", "legend": [], "order": 55})
    from app.core.config import get_settings
    from app.services.analysis.fine_tissue import available as fine_available
    if fine_available() and not any(m["kind"] == "fine_tissue" for m in models):
        models.append({"key": "fine", "title": "九类结直肠组织分类", "subtitle": "PathMNIST ResNet18",
            "badge": "9-CLASS TISSUE", "description": "真实图块分类模型，仅适用于结直肠研究。", "kind": "fine_tissue", "legend": [], "order": 65})
    if get_settings().research_models_enabled and get_settings().hovernext_base_url:
        for model in models:
            if model["kind"] == "nuclei_segmentation":
                model.update({"title": "细胞核分割与分型", "subtitle": "细胞实例分析", "badge": "NUCLEI",
                              "description": "新研究任务可使用HoVer-NeXt；已有结果保留其实际模型与分类。"})
    saved_kinds: dict[str, set[str]] = {}
    for sid, kind in db.execute(select(Job.slide_id, Job.kind).join(DemoSlide, DemoSlide.slide_id == Job.slide_id)
                               .where(DemoSlide.visible.is_(True), Job.state == "succeeded")):
        if kind in DEMO_KINDS:
            saved_kinds.setdefault(sid, set()).add(kind)
    for demo in db.scalars(select(DemoSlide).order_by(DemoSlide.order_index)):
        if not demo.visible:
            continue
        slide = db.get(Slide, demo.slide_id)
        if not slide or slide.state != "ready":
            continue
        demo_slides.append(
            {
                "slide_id": slide.id,
                "title": demo.title,
                "description": demo.description,
                "organ_code": demo.organ_code,
                "name": slide.name,
                "width": slide.width0,
                "height": slide.height0,
                "mpp_x": slide.mpp_x,
                "mpp_y": slide.mpp_y,
                "objective_power": slide.objective_power,
                "tags": slide.tags,
                "result_kinds": sorted(saved_kinds.get(slide.id, set())),
            }
        )

    steps = [
        {"no": s.step_no, "title": s.title, "description": s.description, "order": s.order_index}
        for s in db.scalars(select(PortalStep).order_by(PortalStep.order_index))
        if s.visible
    ]
    # Five perspectives are stable user-facing categories, not a count of every
    # implementation. Preserve the full analysis catalog and all saved kinds.
    by_kind = {model["kind"]: model for model in models}
    primary = [{**default, **by_kind.get(default["kind"], {})} for default in PRIMARY_MODELS]
    readiness = {"virtual_shg": shg_available(), "virtual_her2": available()}
    for model in primary:
        if model["kind"] in readiness:
            model["model_available"] = readiness[model["kind"]]
    analysis_models = [*models]
    for model in primary:
        if model["kind"] not in by_kind:
            analysis_models.append(model)
        else:
            analysis_models = [model if row["kind"] == model["kind"] else row for row in analysis_models]
    models = primary

    # Derive counts from the five categories; do not overwrite CMS records.
    for stat in stats:
        if stat["label"] == "可体验模型":
            stat["value"] = str(len(models))
    for section in sections:
        if section["key"] == "models" and section["title"] == "同一切片，多模型洞察":
            section["title"] = "同一切片，五重洞察"
    for step in steps:
        if step["description"] == "切换五类模型结果，框选 ROI，在 20× 倍率下查看细节。":
            step["description"] = "切换已保存的模型结果，框选 ROI，放大查看细节。"

    return {
        "settings": settings_map,
        "sections": sections,
        "stats": stats,
        "organs": organs,
        "total_instances": total_instances,
        "cancer_type_count": sum(len(o["cancer_types"]) for o in organs),
        "annotation_categories": categories,
        "showcase_models": models,
        "analysis_models": analysis_models,
        "demo_slides": demo_slides,
        "steps": steps,
    }


def demo_slide_results(db: Session, slide_id: str) -> list[dict]:
    jobs = db.scalars(
        select(Job)
        .where(Job.slide_id == slide_id, Job.state == "succeeded")
        .order_by(Job.created_at)
    )
    results = []
    for job in jobs:
        results.append(
            {
                "job_id": job.id,
                "kind": job.kind,
                "algorithm_version": job.algorithm_version,
                "device": job.actual_device_json,
                "created_at": job.created_at.isoformat() if job.created_at else None,
                "summary": job.result_json,
                "artifact_dir": job.artifact_dir,
            }
        )
    return results
