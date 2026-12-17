"""An explicit slide and saved job IDs, independent of the project job queue."""
from sqlalchemy import and_, false, or_, select

from app.core.errors import AppError
from app.models.entities import DemoSlide, Job, SiteSetting, Slide

KEY = "portal_demo_jobs_v1"
KINDS = {"tissue_semantic", "tumor_heatmap", "nuclei_segmentation", "virtual_shg", "virtual_her2", "tissue_mask"}


def selection(db):
    row = db.get(SiteSetting, KEY)
    data = row.value_json if row and isinstance(row.value_json, dict) else {}
    sid, jobs = data.get("slide_id"), data.get("jobs")
    if not isinstance(sid, str) or not sid or not isinstance(jobs, dict):
        return None, {}
    return sid, {kind: jid for kind, jid in jobs.items() if kind in KINDS and isinstance(jid, str) and jid}


def job_filter(db):
    sid, jobs = selection(db)
    if not jobs:
        return false()
    return and_(Job.slide_id == sid, Job.state == "succeeded",
                or_(*(and_(Job.kind == kind, Job.id == jid) for kind, jid in jobs.items())))


def visible_slide(db, slide_id):
    if not slide_id or slide_id != selection(db)[0]:
        return None
    return db.scalar(select(Slide).join(DemoSlide, DemoSlide.slide_id == Slide.id).where(
        Slide.id == slide_id, Slide.state == "ready", DemoSlide.visible.is_(True)))


def validate(db, value):
    if value == {}:  # Explicitly unpublish the demo.
        return
    sid = value.get("slide_id") if isinstance(value, dict) else None
    jobs = value.get("jobs") if isinstance(value, dict) else None
    if not isinstance(sid, str) or not isinstance(jobs, dict) or not jobs or set(jobs) - KINDS:
        raise AppError("INVALID_DEMO", "请指定一张演示切片和各模型的固定结果", 422)
    slide = db.scalar(select(Slide).join(DemoSlide, DemoSlide.slide_id == Slide.id).where(
        Slide.id == sid, Slide.state == "ready", DemoSlide.visible.is_(True)))
    if not slide:
        raise AppError("INVALID_DEMO", "请选择可见且已就绪的演示切片", 422)
    for kind, jid in jobs.items():
        job = db.get(Job, jid, with_for_update={"read": True}, populate_existing=True) if isinstance(jid, str) else None
        if not job or (job.kind, job.project_id, job.slide_id, job.state) != (kind, slide.project_id, sid, "succeeded"):
            raise AppError("INVALID_DEMO", "演示结果必须是所选切片上对应模型的已完成任务", 422)
