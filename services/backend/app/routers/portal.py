"""门户公开接口：首页内容、演示切片与预计算结果、AI 辅助解读。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import AppError
from app.models.entities import DemoSlide, Job, Slide
from app.services import tiles
from app.services.interpretation import generate
from app.services.jobview import job_result, read_vector
from app.services.portal import demo_slide_results, portal_payload

router = APIRouter(prefix="/portal", tags=["portal"])


class InterpretRequest(BaseModel):
    job_ids: list[str] = Field(default_factory=list)
    scope: dict | None = None


def _demo_slide(db: Session, slide_id: str) -> Slide:
    demo = db.scalar(select(DemoSlide).where(DemoSlide.slide_id == slide_id, DemoSlide.visible.is_(True)))
    if not demo:
        raise AppError("NOT_FOUND", "演示切片不存在", 404)
    slide = db.get(Slide, slide_id)
    if not slide or slide.state != "ready":
        raise AppError("NOT_FOUND", "演示切片不可用", 404)
    return slide


def _demo_job(db: Session, job_id: str) -> Job:
    job = db.get(Job, job_id)
    if not job or job.state != "succeeded":
        raise AppError("NOT_FOUND", "结果不存在", 404)
    demo = db.scalar(
        select(DemoSlide).where(DemoSlide.slide_id == job.slide_id, DemoSlide.visible.is_(True))
    )
    if not demo:
        raise AppError("NOT_FOUND", "结果不属于演示切片", 404)
    return job


@router.get("")
def get_portal(db: Annotated[Session, Depends(get_db)]) -> dict:
    return portal_payload(db)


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
            {**job_result(job), "artifact_dir": None}
            for job in _demo_jobs(db, slide_id)
        ],
    }


def _demo_jobs(db: Session, slide_id: str) -> list[Job]:
    return list(
        db.scalars(
            select(Job)
            .where(Job.slide_id == slide_id, Job.state == "succeeded")
            .order_by(Job.created_at)
        )
    )


@router.get("/demo/slides/{slide_id}/dzi")
def demo_dzi(slide_id: str, db: Annotated[Session, Depends(get_db)]) -> Response:
    slide = _demo_slide(db, slide_id)
    return Response(
        content=tiles.slide_dzi(slide.source_path or ""),
        media_type="application/xml",
        headers={"Cache-Control": "public, max-age=3600"},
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
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=3600"})


@router.get("/demo/slides/{slide_id}/thumbnail")
def demo_thumbnail(slide_id: str, db: Annotated[Session, Depends(get_db)]) -> Response:
    slide = _demo_slide(db, slide_id)
    data = tiles.slide_thumbnail(slide.id, slide.source_path or "")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=3600"})


@router.get("/demo/jobs/{job_id}/overlay/{z}/{x}_{y}.png")
def demo_overlay(
    job_id: str,
    z: int,
    x: int,
    y: int,
    db: Annotated[Session, Depends(get_db)],
    classes: Annotated[str | None, Query()] = None,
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
    )
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})


@router.get("/demo/jobs/{job_id}/vector")
def demo_vector(job_id: str, db: Annotated[Session, Depends(get_db)]) -> dict:
    job = _demo_job(db, job_id)
    payload = read_vector(job)
    if payload is None:
        raise AppError("NOT_FOUND", "该结果没有矢量产物", 404)
    return payload


@router.post("/demo/slides/{slide_id}/interpret")
def demo_interpret(
    slide_id: str,
    payload: InterpretRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    slide = _demo_slide(db, slide_id)
    jobs = _demo_jobs(db, slide_id)
    if payload.job_ids:
        wanted = set(payload.job_ids)
        jobs = [job for job in jobs if job.id in wanted]
    summaries = [job.result_json for job in jobs if job.result_json]
    return generate(
        {
            "id": slide.id,
            "name": slide.name,
            "width": slide.width0,
            "height": slide.height0,
        },
        summaries,
        payload.scope,
    )
