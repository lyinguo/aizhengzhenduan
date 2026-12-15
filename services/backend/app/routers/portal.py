"""公开展示已选演示切片及保存结果。解读与项目操作需要登录。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import AppError
from app.core.deps import get_current_user, require_project_access
from app.models.entities import DemoSlide, Job, Slide, User
from app.services import tiles, portal_demo
from app.services.interpretation import generate, slide_context
from app.services.jobview import job_result, read_vector
from app.services.portal import DEMO_KINDS, portal_payload
from app.services.scoped_results import normalize_scope, scoped_summaries

router = APIRouter(prefix="/portal", tags=["portal"])


class InterpretRequest(BaseModel):
    job_ids: list[str] = Field(default_factory=list, max_length=64)
    scope: dict | None = None


def _public_result(value):
    """Keep display metrics without disclosing server paths or private training records."""
    if isinstance(value, list):
        return [_public_result(item) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        if key.endswith("_path") or key in {"artifact_dir", "worker", "project_id", "created_by"}:
            continue
        if key == "training_data" and isinstance(item, dict):
            item = {k: item[k] for k in ("demo_only", "synthetic", "pathology_validation") if k in item}
        result[key] = _public_result(item)
    return result


def _demo_slide(db: Session, slide_id: str) -> Slide:
    slide = portal_demo.visible_slide(db, slide_id)
    if not slide:
        raise AppError("NOT_FOUND", "演示切片不可用", 404)
    return slide


def _demo_job(db: Session, job_id: str) -> Job:
    job = db.scalar(select(Job).where(Job.id == job_id, portal_demo.job_filter(db)))
    if not job or not job.slide_id or job.state != "succeeded" or job.kind not in DEMO_KINDS:
        raise AppError("NOT_FOUND", "结果不存在", 404)
    if _demo_slide(db, job.slide_id).project_id != job.project_id:
        raise AppError("NOT_FOUND", "结果不属于演示切片", 404)
    return job


@router.get("")
def get_portal(db: Annotated[Session, Depends(get_db)]) -> dict:
    return portal_payload(db)


@router.get("/preview/{release_id}")
def preview(release_id: str, db: Annotated[Session, Depends(get_db)]) -> dict:
    from app.models.lifecycle import ModelRelease
    from app.services.model_releases import binding_for, release_preview
    row = db.get(ModelRelease, release_id)
    binding = binding_for(db, row.kind, 'portal_demo') if row else None
    if not binding or binding.release_id != release_id or row.state != 'published':
        raise AppError('PREVIEW_INACTIVE', '当前演示版本已更新，请刷新', 404)
    return release_preview.validate(db, row)


@router.get("/model-cards")
def get_model_cards(db: Annotated[Session, Depends(get_db)]) -> dict:
    from app.services.portal_cards import model_cards
    return model_cards(db)


@router.get("/demo/slides")
def demo_catalog(db: Annotated[Session, Depends(get_db)],
                 q: Annotated[str, Query(max_length=120)] = "",
                 organ: Annotated[str, Query(max_length=64)] = "") -> dict:
    rows = db.execute(select(DemoSlide, Slide).join(Slide, Slide.id == DemoSlide.slide_id)
                      .where(DemoSlide.visible.is_(True), Slide.state == "ready",
                             Slide.id == portal_demo.selection(db)[0])
                      .order_by(DemoSlide.order_index, DemoSlide.id)).all()
    organs = sorted({demo.organ_code for demo, _ in rows if demo.organ_code})
    ids = [slide.id for _, slide in rows]
    capabilities: dict[str, set] = {slide_id: set() for slide_id in ids}
    if ids:
        for slide_id, kind in db.execute(select(Job.slide_id, Job.kind).where(
                Job.slide_id.in_(ids), Job.project_id == rows[0][1].project_id, portal_demo.job_filter(db))):
            if kind in DEMO_KINDS:
                capabilities[slide_id].add(kind)
    items = []
    for demo, slide in rows:
        text = " ".join(str(value or "") for value in (demo.title, demo.description, demo.organ_code, slide.name, " ".join(slide.tags or [])))
        if (organ and demo.organ_code != organ) or (q.strip() and q.strip().casefold() not in text.casefold()):
            continue
        items.append({"id": slide.id, "slide_id": slide.id, "title": demo.title, "name": slide.name,
                      "description": demo.description, "organ_code": demo.organ_code,
                      "width": slide.width0, "height": slide.height0, "kinds": sorted(capabilities[slide.id])})
    return {"items": items, "organs": organs, "total": len(items)}


@router.get("/demo/slides/{slide_id}")
def demo_slide_detail(slide_id: str, db: Annotated[Session, Depends(get_db)]) -> dict:
    slide = _demo_slide(db, slide_id)
    return {
        "slide": {
            "id": slide.id,
            "name": slide.name,
            "width": slide.width0,
            "height": slide.height0,
            "mpp_x": slide.mpp_x,
            "mpp_y": slide.mpp_y,
            "objective_power": slide.objective_power,
            "tags": slide.tags,
            "levels": tiles.slide_levels(slide.source_path or ""),
        },
        "results": [
            {**_public_result(job_result(job, db)), "created_at": job.created_at.isoformat() + "Z"}
            for job in _demo_jobs(db, slide)
        ],
    }


@router.get("/demo/slides/{slide_id}/analysis-context")
def demo_analysis_context(
    slide_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    """Resolve the existing authorized project; never grant public compute access."""
    from app.routers.jobs import list_kinds

    slide = _demo_slide(db, slide_id)
    require_project_access(slide.project_id, db, user, min_role="researcher")
    return {"project_id": slide.project_id, **list_kinds(slide.project_id, db, user)}


def _demo_jobs(db: Session, slide: Slide) -> list[Job]:
    return list(
        db.scalars(
            select(Job)
            .where(Job.slide_id == slide.id, Job.project_id == slide.project_id,
                   portal_demo.job_filter(db))
            .order_by(Job.created_at)
        )
    )


@router.get("/demo/slides/{slide_id}/dzi")
def demo_dzi(slide_id: str, db: Annotated[Session, Depends(get_db)]) -> Response:
    slide = _demo_slide(db, slide_id)
    return Response(
        content=tiles.slide_dzi(slide.source_path or ""),
        media_type="application/xml",
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/demo/slides/{slide_id}/tiles/{z}/{x}_{y}.jpg")
def demo_tile(
    slide_id: str,
    z: int,
    x: int,
    y: int,
    db: Annotated[Session, Depends(get_db)],
) -> Response:
    slide = _demo_slide(db, slide_id)
    data = tiles.render_slide_tile(slide.id, slide.source_path or "", z, x, y)
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get("/demo/slides/{slide_id}/thumbnail")
def demo_thumbnail(slide_id: str, db: Annotated[Session, Depends(get_db)]) -> Response:
    slide = _demo_slide(db, slide_id)
    data = tiles.slide_thumbnail(slide.id, slide.source_path or "")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get("/demo/jobs/{job_id}/overlay/{z}/{x}_{y}.png")
def demo_overlay(
    job_id: str,
    z: int,
    x: int,
    y: int,
    db: Annotated[Session, Depends(get_db)],
    classes: Annotated[str | None, Query()] = None,
    intensity_min: Annotated[int | None, Query(ge=0, le=255)] = None,
    intensity_max: Annotated[int | None, Query(ge=0, le=255)] = None,
) -> Response:
    job = _demo_job(db, job_id)
    manifest = tiles.load_manifest(job.artifact_dir or "")
    overlay = manifest.get("overlay")
    if not overlay:
        raise AppError("NOT_FOUND", "该结果没有叠加层", 404)
    data = tiles.render_overlay_tile(
        job.artifact_dir or "",
        overlay,
        z,
        x,
        y,
        [c for c in classes.split(",") if c] if classes else None,
        tiles.validate_intensity_range(intensity_min, intensity_max),
    )
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "private, no-store"})


@router.get("/demo/jobs/{job_id}/vector")
def demo_vector(job_id: str, db: Annotated[Session, Depends(get_db)], box: str | None = None) -> dict:
    job = _demo_job(db, job_id)
    from app.services.analysis.tiled_nuclei import viewport
    payload = viewport(job, read_vector(job), box)
    if payload is None:
        raise AppError("NOT_FOUND", "该结果没有矢量产物", 404)
    return payload


@router.post("/demo/slides/{slide_id}/interpret", dependencies=[Depends(get_current_user)])
def demo_interpret(
    slide_id: str,
    payload: InterpretRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    slide = _demo_slide(db, slide_id)
    jobs = _demo_jobs(db, slide)
    if payload.job_ids:
        wanted = set(payload.job_ids)
        jobs = [job for job in jobs if job.id in wanted]
        if {job.id for job in jobs} != wanted:
            raise AppError("NOT_FOUND", "所选结果不属于当前演示切片", 404)
    scope = normalize_scope(payload.scope, slide.width0, slide.height0)
    summaries = scoped_summaries(jobs, slide, scope, db)
    return generate(
        slide_context(slide),
        summaries,
        scope,
    )


@router.post("/demo/slides/{slide_id}/statistics")
def demo_statistics(slide_id: str, payload: InterpretRequest, db: Annotated[Session, Depends(get_db)]) -> dict:
    slide = _demo_slide(db, slide_id)
    jobs = _demo_jobs(db, slide)
    if payload.job_ids:
        wanted = set(payload.job_ids)
        jobs = [job for job in jobs if job.id in wanted]
        if {job.id for job in jobs} != wanted:
            raise AppError("NOT_FOUND", "所选结果不属于当前演示切片", 404)
    scope = normalize_scope(payload.scope, slide.width0, slide.height0)
    return {"scope": scope, "items": _public_result(scoped_summaries(jobs, slide, scope, db))}
