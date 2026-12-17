"""切片库、瓦片服务与标注（ROI / 测量）。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import (
    get_current_user,
    get_current_user_optional,
    project_role,
    record_audit,
    require_project_access,
)
from app.core.errors import AppError
from app.models.entities import Annotation, DemoSlide, Job, Slide, User
from app.services import tiles

router = APIRouter(prefix="/projects/{project_id}/slides", tags=["slides"])

MAX_POLYGON_POINTS = 2000


class AnnotationCreate(BaseModel):
    type: str = Field(pattern="^(rectangle|polygon|measurement)$")
    geometry: dict
    label: str | None = Field(default=None, max_length=128)
    note: str | None = None
    color: str | None = Field(default=None, max_length=16)


class AnnotationUpdate(BaseModel):
    geometry: dict | None = None
    label: str | None = Field(default=None, max_length=128)
    note: str | None = None
    color: str | None = Field(default=None, max_length=16)


def slide_payload(slide: Slide) -> dict:
    return {
        "id": slide.id,
        "project_id": slide.project_id,
        "name": slide.name,
        "tags": slide.tags,
        "state": slide.state,
        "format": slide.format,
        "width": slide.width0,
        "height": slide.height0,
        "level_count": slide.level_count,
        "levels": slide.levels_json,
        "mpp_x": slide.mpp_x,
        "mpp_y": slide.mpp_y,
        "objective_power": slide.objective_power,
        "is_demo": slide.is_demo,
        "error_code": slide.error_code,
        "error_message": slide.error_message,
        "source_sha256": slide.source_sha256,
        "created_at": slide.created_at.isoformat() if slide.created_at else None,
    }


def get_slide_or_404(db: Session, project_id: str, slide_id: str) -> Slide:
    slide = db.get(Slide, slide_id)
    if not slide or slide.project_id != project_id:
        raise AppError("NOT_FOUND", "切片不存在", 404)
    return slide


def validate_geometry(kind: str, geometry: dict, width: int, height: int) -> dict:
    def in_bounds(x: float, y: float) -> bool:
        return 0 <= x <= width and 0 <= y <= height

    if kind == "rectangle":
        keys = {"min_x", "min_y", "max_x", "max_y"}
        if not keys <= set(geometry):
            raise AppError("INVALID_PARAMETER", "矩形需要 min_x/min_y/max_x/max_y", 422)
        if geometry["max_x"] <= geometry["min_x"] or geometry["max_y"] <= geometry["min_y"]:
            raise AppError("INVALID_PARAMETER", "矩形范围非法", 422)
        for key in ("min_x", "max_x"):
            if not in_bounds(geometry[key], 0):
                raise AppError("INVALID_PARAMETER", "矩形超出切片范围", 422)
        for key in ("min_y", "max_y"):
            if not in_bounds(0, geometry[key]):
                raise AppError("INVALID_PARAMETER", "矩形超出切片范围", 422)
        return {k: float(geometry[k]) for k in keys}

    points = geometry.get("points")
    if not isinstance(points, list):
        raise AppError("INVALID_PARAMETER", "需要 points 数组", 422)
    if len(points) > MAX_POLYGON_POINTS:
        raise AppError("INVALID_PARAMETER", f"顶点数量超过上限 {MAX_POLYGON_POINTS}", 422)
    min_points = 3 if kind == "polygon" else 2
    if len(points) < min_points:
        raise AppError("INVALID_PARAMETER", f"至少需要 {min_points} 个顶点", 422)
    normalized = []
    for point in points:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise AppError("INVALID_PARAMETER", "顶点格式应为 [x, y]", 422)
        x, y = float(point[0]), float(point[1])
        if not in_bounds(x, y):
            raise AppError("INVALID_PARAMETER", "顶点超出切片范围", 422)
        normalized.append([x, y])
    if kind == "polygon":
        distinct = {(round(x, 3), round(y, 3)) for x, y in normalized}
        if len(distinct) < 3:
            raise AppError("INVALID_PARAMETER", "多边形至少需要 3 个不同顶点", 422)
        if _self_intersects(normalized):
            raise AppError("INVALID_PARAMETER", "多边形存在自交", 422)
    return {"points": normalized}


def _self_intersects(points: list[list[float]]) -> bool:
    def orient(a, b, c) -> int:
        value = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        return 0 if abs(value) < 1e-9 else (1 if value > 0 else -1)

    def intersect(p1, p2, p3, p4) -> bool:
        o1, o2 = orient(p1, p2, p3), orient(p1, p2, p4)
        o3, o4 = orient(p3, p4, p1), orient(p3, p4, p2)
        return o1 != o2 and o3 != o4 and o1 != 0 and o2 != 0 and o3 != 0 and o4 != 0

    n = len(points)
    for i in range(n):
        a1, a2 = points[i], points[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            b1, b2 = points[j], points[(j + 1) % n]
            if intersect(a1, a2, b1, b2):
                return True
    return False


# ------------------------------------------------------------------ 切片


@router.get("")
def list_slides(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    q: Annotated[str | None, Query()] = None,
    tag: Annotated[str | None, Query()] = None,
    state: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    require_project_access(project_id, db, user)
    stmt = select(Slide).where(Slide.project_id == project_id)
    if q:
        stmt = stmt.where(Slide.name.like(f"%{q}%"))
    if state:
        stmt = stmt.where(Slide.state == state)
    else:
        stmt = stmt.where(Slide.state != "archived")
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    slides = list(db.scalars(stmt.order_by(Slide.created_at.desc()).offset(offset).limit(limit)))
    if tag:
        slides = [s for s in slides if tag in (s.tags or [])]
    return {
        "items": [slide_payload(s) for s in slides],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@router.get("/{slide_id}")
def get_slide(
    project_id: str,
    slide_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    _, role = require_project_access(project_id, db, user)
    slide = get_slide_or_404(db, project_id, slide_id)
    payload = slide_payload(slide)
    payload["project_role"] = role
    payload["viewer"] = tiles.slide_levels(slide.source_path or "") if slide.state == 'ready' else {}
    return payload


@router.post("/{slide_id}/archive")
def archive_slide(
    project_id: str,
    slide_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user, min_role="admin")
    slide = get_slide_or_404(db, project_id, slide_id)
    active = db.scalar(
        select(func.count(Job.id)).where(
            Job.slide_id == slide_id, Job.state.in_(["waiting_resources", "queued", "running", "cancel_requested"])
        )
    )
    if active:
        raise AppError("SLIDE_BUSY", "存在未完成的任务，无法归档", 409)
    slide.state = "archived"
    record_audit(
        db,
        actor_id=user.id,
        action="slide.archive",
        project_id=project_id,
        resource_type="slide",
        resource_id=slide_id,
        request_id=getattr(request.state, "request_id", None),
    )
    if slide.is_demo:
        from app.services.demo_snapshot import commit_change
        commit_change(db)
    else:
        db.commit()
    return {"id": slide.id, "state": slide.state}


def _slide_read_access(db: Session, user: User | None, slide: Slide) -> None:
    if slide.is_demo and db.scalar(select(DemoSlide).where(DemoSlide.slide_id == slide.id)):
        return
    if user is None:
        raise AppError("UNAUTHENTICATED", "请先登录", 401)
    role = project_role(db, user, slide.project_id)
    if role is None:
        raise AppError("NOT_FOUND", "切片不存在", 404)


@router.get("/{slide_id}/dzi")
def slide_dzi(
    project_id: str,
    slide_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User | None, Depends(get_current_user_optional)],
) -> Response:
    slide = get_slide_or_404(db, project_id, slide_id)
    _slide_read_access(db, user, slide)
    return Response(
        content=tiles.slide_dzi(slide.source_path or ""),
        media_type="application/xml",
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/{slide_id}/tiles/{z}/{x}_{y}.jpg")
def slide_tile(
    project_id: str,
    slide_id: str,
    z: int,
    x: int,
    y: int,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User | None, Depends(get_current_user_optional)],
) -> Response:
    slide = get_slide_or_404(db, project_id, slide_id)
    _slide_read_access(db, user, slide)
    data = tiles.render_slide_tile(slide.id, slide.source_path or "", z, x, y)
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get("/{slide_id}/thumbnail")
def slide_thumbnail(
    project_id: str,
    slide_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User | None, Depends(get_current_user_optional)],
) -> Response:
    slide = get_slide_or_404(db, project_id, slide_id)
    _slide_read_access(db, user, slide)
    data = tiles.slide_thumbnail(slide.id, slide.source_path or "")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


# ------------------------------------------------------------------ 标注


def annotation_payload(annotation: Annotation) -> dict:
    return {
        "id": annotation.id,
        "slide_id": annotation.slide_id,
        "type": annotation.type,
        "geometry": annotation.geometry_json,
        "label": annotation.label,
        "note": annotation.note,
        "color": annotation.color,
        "revision": annotation.revision,
        "creator_id": annotation.creator_id,
        "created_at": annotation.created_at.isoformat() if annotation.created_at else None,
        "updated_at": annotation.updated_at.isoformat() if annotation.updated_at else None,
    }


@router.get("/{slide_id}/annotations")
def list_annotations(
    project_id: str,
    slide_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user)
    slide = get_slide_or_404(db, project_id, slide_id)
    rows = db.scalars(
        select(Annotation)
        .where(Annotation.slide_id == slide.id, Annotation.deleted_at.is_(None))
        .order_by(Annotation.created_at)
    )
    return {
        "items": [annotation_payload(a) for a in rows],
        "coordinate_space": "level0_px",
        "slide": {"width": slide.width0, "height": slide.height0},
    }


@router.post("/{slide_id}/annotations", status_code=201)
def create_annotation(
    project_id: str,
    slide_id: str,
    payload: AnnotationCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user, min_role="researcher")
    slide = get_slide_or_404(db, project_id, slide_id)
    geometry = validate_geometry(payload.type, payload.geometry, slide.width0, slide.height0)
    annotation = Annotation(
        slide_id=slide.id,
        project_id=project_id,
        creator_id=user.id,
        type=payload.type,
        geometry_json=geometry,
        label=payload.label,
        note=payload.note,
        color=payload.color,
    )
    db.add(annotation)
    record_audit(
        db,
        actor_id=user.id,
        action="annotation.create",
        project_id=project_id,
        resource_type="annotation",
        resource_id=annotation.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return annotation_payload(annotation)


@router.patch("/{slide_id}/annotations/{annotation_id}")
def update_annotation(
    project_id: str,
    slide_id: str,
    annotation_id: str,
    payload: AnnotationUpdate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
) -> dict:
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    slide = get_slide_or_404(db, project_id, slide_id)
    annotation = db.get(Annotation, annotation_id)
    if not annotation or annotation.slide_id != slide.id or annotation.deleted_at is not None:
        raise AppError("NOT_FOUND", "标注不存在", 404)
    if role != "admin" and annotation.creator_id != user.id:
        raise AppError("FORBIDDEN", "只能编辑自己创建的标注", 403)
    if if_match is not None and str(annotation.revision) != if_match.strip('"'):
        raise AppError("REVISION_CONFLICT", "标注已被他人更新，请重新加载", 412)
    if payload.geometry is not None:
        annotation.geometry_json = validate_geometry(
            annotation.type, payload.geometry, slide.width0, slide.height0
        )
    if payload.label is not None:
        annotation.label = payload.label
    if payload.note is not None:
        annotation.note = payload.note
    if payload.color is not None:
        annotation.color = payload.color
    annotation.revision += 1
    record_audit(
        db,
        actor_id=user.id,
        action="annotation.update",
        project_id=project_id,
        resource_type="annotation",
        resource_id=annotation.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return annotation_payload(annotation)


@router.delete("/{slide_id}/annotations/{annotation_id}")
def delete_annotation(
    project_id: str,
    slide_id: str,
    annotation_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    annotation = db.get(Annotation, annotation_id)
    if not annotation or annotation.slide_id != slide_id or annotation.deleted_at is not None:
        raise AppError("NOT_FOUND", "标注不存在", 404)
    if role != "admin" and annotation.creator_id != user.id:
        raise AppError("FORBIDDEN", "只能删除自己创建的标注", 403)
    annotation.deleted_at = func.now()
    record_audit(
        db,
        actor_id=user.id,
        action="annotation.delete",
        project_id=project_id,
        resource_type="annotation",
        resource_id=annotation.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"ok": True}


@router.get("/{slide_id}/annotations/export")
def export_annotations(
    project_id: str,
    slide_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user)
    slide = get_slide_or_404(db, project_id, slide_id)
    rows = db.scalars(
        select(Annotation).where(Annotation.slide_id == slide.id, Annotation.deleted_at.is_(None))
    )
    return {
        "coordinate_space": "level0_px",
        "slide": {
            "id": slide.id,
            "name": slide.name,
            "width": slide.width0,
            "height": slide.height0,
            "mpp_x": slide.mpp_x,
            "mpp_y": slide.mpp_y,
            "source_sha256": slide.source_sha256,
        },
        "annotations": [annotation_payload(a) for a in rows],
    }
