"""管理后台接口：门户内容（CMS）、用户、审计与总览。全部要求超级管理员。"""
from __future__ import annotations

import logging
import shutil
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.services import demo_snapshot
from app.core.config import get_settings
from app.core.db import get_db
from app.core.deps import record_audit, require_superuser
from app.core.errors import AppError
from app.core.security import hash_password
from app.models.entities import (
    AnnotationCategory,
    AnnotationStat,
    AuditEvent,
    CancerType,
    Dataset,
    DemoSlide,
    Deployment,
    Job,
    MLModel,
    ModelVersion,
    Organ,
    PortalSection,
    PortalStat,
    PortalStep,
    Project,
    ShowcaseModel,
    SiteSetting,
    Slide,
    TrainingRun,
    User,
)
from app.services.portal import portal_payload
from app.services.portal_menu import menu_rows

router = APIRouter(prefix="/admin", tags=["admin"])
AdminUser = Annotated[User, Depends(require_superuser)]
DB = Annotated[Session, Depends(get_db)]


def _serialize(row: Any) -> dict:
    out: dict[str, Any] = {}
    for column in row.__table__.columns:
        value = getattr(row, column.name)
        out[column.name] = value.isoformat() if hasattr(value, "isoformat") else value
    return out


def _apply(row: Any, payload: dict, fields: list[str]) -> None:
    for field in fields:
        if field in payload:
            setattr(row, field, payload[field])


def crud_router(
    path: str,
    model: Any,
    create_fields: list[str],
    update_fields: list[str],
    required: list[str] | None = None,
    order_by: Any = None,
) -> APIRouter:
    """生成一组标准 CRUD 路由（列表 / 创建 / 更新 / 删除）。"""
    sub = APIRouter(prefix=path)
    required = required or []

    @sub.get("")
    def list_items(admin: AdminUser, db: DB) -> dict:
        stmt = select(model)
        if order_by is not None:
            stmt = stmt.order_by(order_by)
        return {"items": [_serialize(row) for row in db.scalars(stmt)]}

    @sub.post("", status_code=201)
    def create_item(
        admin: AdminUser,
        db: DB,
        request: Request,
        payload: dict = Body(...),
    ) -> dict:
        for field in required:
            if field not in payload:
                raise AppError("INVALID_PARAMETER", f"缺少字段：{field}", 422)
        row = model()
        _apply(row, payload, create_fields)
        db.add(row)
        db.flush()
        record_audit(
            db,
            actor_id=admin.id,
            action=f"cms.{model.__tablename__}.create",
            resource_type=model.__tablename__,
            resource_id=str(getattr(row, "id", "")),
            request_id=getattr(request.state, "request_id", None),
        )
        if model is DemoSlide:
            demo_snapshot.commit_change(db)
        else:
            db.commit()
        return _serialize(row)

    @sub.patch("/{item_id}")
    def update_item(
        item_id: str,
        admin: AdminUser,
        db: DB,
        request: Request,
        payload: dict = Body(...),
    ) -> dict:
        row = db.get(model, item_id)
        if row is None:
            raise AppError("NOT_FOUND", "记录不存在", 404)
        _apply(row, payload, update_fields)
        record_audit(
            db,
            actor_id=admin.id,
            action=f"cms.{model.__tablename__}.update",
            resource_type=model.__tablename__,
            resource_id=item_id,
            request_id=getattr(request.state, "request_id", None),
        )
        if model is DemoSlide:
            demo_snapshot.commit_change(db)
        else:
            db.commit()
        return _serialize(row)

    @sub.delete("/{item_id}")
    def delete_item(item_id: str, admin: AdminUser, db: DB, request: Request) -> dict:
        row = db.get(model, item_id)
        if row is None:
            raise AppError("NOT_FOUND", "记录不存在", 404)
        db.delete(row)
        record_audit(
            db,
            actor_id=admin.id,
            action=f"cms.{model.__tablename__}.delete",
            resource_type=model.__tablename__,
            resource_id=item_id,
            request_id=getattr(request.state, "request_id", None),
        )
        if model is DemoSlide:
            demo_snapshot.commit_change(db)
        else:
            db.commit()
        return {"ok": True}

    return sub


router.include_router(
    crud_router(
        "/portal/sections",
        PortalSection,
        create_fields=[
            "key",
            "title",
            "subtitle",
            "body",
            "cta_label",
            "cta_href",
            "order_index",
            "visible",
            "config_json",
        ],
        update_fields=[
            "title",
            "subtitle",
            "body",
            "cta_label",
            "cta_href",
            "order_index",
            "visible",
            "config_json",
        ],
        required=["key", "title"],
        order_by=PortalSection.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/stats",
        PortalStat,
        create_fields=["label", "value", "unit", "note", "order_index", "visible"],
        update_fields=["label", "value", "unit", "note", "order_index", "visible"],
        required=["label", "value"],
        order_by=PortalStat.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/organs",
        Organ,
        create_fields=["code", "name_zh", "name_en", "description", "order_index", "visible"],
        update_fields=["name_zh", "name_en", "description", "order_index", "visible"],
        required=["code", "name_zh", "name_en"],
        order_by=Organ.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/cancer-types",
        CancerType,
        create_fields=[
            "organ_id",
            "code",
            "name_zh",
            "name_en",
            "cohort",
            "is_private",
            "order_index",
        ],
        update_fields=["code", "name_zh", "name_en", "cohort", "is_private", "order_index"],
        required=["organ_id", "code", "name_zh"],
        order_by=CancerType.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/annotation-categories",
        AnnotationCategory,
        create_fields=["organ_id", "name", "name_en", "instances", "color", "order_index"],
        update_fields=["organ_id", "name", "name_en", "instances", "color", "order_index"],
        required=["name"],
        order_by=AnnotationCategory.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/showcase-models",
        ShowcaseModel,
        create_fields=[
            "key",
            "title",
            "subtitle",
            "badge",
            "description",
            "kind",
            "legend_json",
            "order_index",
            "visible",
        ],
        update_fields=[
            "title",
            "subtitle",
            "badge",
            "description",
            "kind",
            "legend_json",
            "order_index",
            "visible",
        ],
        required=["key", "title", "kind"],
        order_by=ShowcaseModel.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/demo-slides",
        DemoSlide,
        create_fields=["slide_id", "title", "description", "organ_code", "order_index", "visible"],
        update_fields=["title", "description", "organ_code", "order_index", "visible"],
        required=["slide_id", "title"],
        order_by=DemoSlide.order_index,
    )
)
router.include_router(
    crud_router(
        "/portal/steps",
        PortalStep,
        create_fields=["step_no", "title", "description", "order_index", "visible"],
        update_fields=["step_no", "title", "description", "order_index", "visible"],
        required=["step_no", "title"],
        order_by=PortalStep.order_index,
    )
)


@router.get("/portal")
def admin_portal(admin: AdminUser, db: DB) -> dict:
    payload = portal_payload(db)
    payload["raw"] = {
        "sections": [_serialize(r) for r in db.scalars(select(PortalSection).order_by(PortalSection.order_index))],
        "stats": [_serialize(r) for r in db.scalars(select(PortalStat).order_by(PortalStat.order_index))],
        "organs": [_serialize(r) for r in db.scalars(select(Organ).order_by(Organ.order_index))],
        "cancer_types": [_serialize(r) for r in db.scalars(select(CancerType).order_by(CancerType.order_index))],
        "annotation_stats": [_serialize(r) for r in db.scalars(select(AnnotationStat))],
        "annotation_categories": [
            _serialize(r) for r in db.scalars(select(AnnotationCategory).order_by(AnnotationCategory.order_index))
        ],
        "showcase_models": [
            _serialize(r) for r in db.scalars(select(ShowcaseModel).order_by(ShowcaseModel.order_index))
        ],
        "demo_slides": [_serialize(r) for r in db.scalars(select(DemoSlide).order_by(DemoSlide.order_index))],
        "steps": [_serialize(r) for r in db.scalars(select(PortalStep).order_by(PortalStep.order_index))],
        "settings": {_serialize(r)["key"]: _serialize(r)["value_json"] for r in db.scalars(select(SiteSetting))},
        "available_slides": [
            {"id": s.id, "name": s.name, "state": s.state, "is_demo": s.is_demo}
            for s in db.scalars(select(Slide).order_by(Slide.created_at.desc()))
        ],
    }
    settings = payload["raw"]["settings"]
    settings["nav"] = menu_rows(settings.get("nav"))
    return payload


@router.get("/portal/settings")
def list_settings(admin: AdminUser, db: DB) -> dict:
    return {"items": [{"key": row.key, "value": row.value_json} for row in db.scalars(select(SiteSetting))]}


@router.put("/portal/settings/{key}")
def put_setting(key: str, admin: AdminUser, db: DB, payload: dict = Body(...)) -> dict:
    row = db.get(SiteSetting, key)
    from app.services import portal_demo
    value = payload.get("value", payload)
    if key.casefold() == "nav":
        if key != "nav":
            raise AppError("INVALID_MENU", "请通过导航菜单编辑", 422)
        value = menu_rows(value, saving=True)
    if key == portal_demo.KEY:
        portal_demo.validate(db, value)
    if row is None:
        row = SiteSetting(key=key, value_json=value)
        db.add(row)
    else:
        row.value_json = value
    if key == portal_demo.KEY:
        demo_snapshot.commit_change(db)
    else:
        db.commit()
    return {"key": key, "value": row.value_json}


@router.put("/portal/annotation-stats/{organ_id}")
def put_annotation_stat(organ_id: str, admin: AdminUser, db: DB, payload: dict = Body(...)) -> dict:
    organ = db.get(Organ, organ_id)
    if organ is None:
        raise AppError("NOT_FOUND", "器官不存在", 404)
    row = db.scalar(select(AnnotationStat).where(AnnotationStat.organ_id == organ_id))
    if row is None:
        row = AnnotationStat(organ_id=organ_id)
        db.add(row)
    for field in ("instances", "categories", "as_of"):
        if field in payload:
            setattr(row, field, payload[field])
    db.commit()
    return _serialize(row)


# ------------------------------------------------------------------ 用户


@router.get("/users")
def list_users(admin: AdminUser, db: DB) -> dict:
    users = db.scalars(select(User).order_by(User.created_at))
    return {
        "items": [
            {
                "id": u.id,
                "username": u.username,
                "email": u.email,
                "full_name": u.full_name,
                "is_superuser": u.is_superuser,
                "is_active": u.is_active,
                "created_at": u.created_at.isoformat() if u.created_at else None,
                "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
            }
            for u in users
        ]
    }


@router.post("/users", status_code=201)
def create_user(admin: AdminUser, db: DB, request: Request, payload: dict = Body(...)) -> dict:
    username = (payload.get("username") or "").strip()
    password = payload.get("password") or ""
    if not username or len(password) < 8:
        raise AppError("INVALID_PARAMETER", "用户名不能为空且密码至少 8 位", 422)
    if db.scalar(select(User).where(User.username == username)):
        raise AppError("CONFLICT", "用户名已存在", 409)
    user = User(
        username=username,
        email=payload.get("email"),
        full_name=payload.get("full_name"),
        password_hash=hash_password(password),
        is_superuser=bool(payload.get("is_superuser", False)),
        is_active=bool(payload.get("is_active", True)),
    )
    db.add(user)
    db.flush()
    record_audit(
        db,
        actor_id=admin.id,
        action="user.create",
        resource_type="user",
        resource_id=user.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"id": user.id, "username": user.username, "is_superuser": user.is_superuser}


@router.patch("/users/{user_id}")
def update_user(user_id: str, admin: AdminUser, db: DB, payload: dict = Body(...)) -> dict:
    user = db.get(User, user_id)
    if not user:
        raise AppError("NOT_FOUND", "用户不存在", 404)
    if payload.get("password"):
        if len(payload["password"]) < 8:
            raise AppError("INVALID_PARAMETER", "密码至少 8 位", 422)
        user.password_hash = hash_password(payload["password"])
    for field in ("email", "full_name", "is_active", "is_superuser"):
        if field in payload:
            setattr(user, field, payload[field])
    db.commit()
    return {"id": user.id, "username": user.username, "is_active": user.is_active, "is_superuser": user.is_superuser}


@router.delete("/users/{user_id}")
def delete_user(user_id: str, admin: AdminUser, db: DB) -> dict:
    user = db.get(User, user_id)
    if not user:
        raise AppError("NOT_FOUND", "用户不存在", 404)
    if user.id == admin.id:
        raise AppError("INVALID_PARAMETER", "不能删除当前登录账号", 422)
    db.delete(user)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ 总览与审计


def _results_disk() -> dict[str, int] | None:
    # Read the same filesystem the job scheduler checks, without walking WSI tiles.
    settings = get_settings()
    try:
        usage = shutil.disk_usage(settings.results_path)
    except OSError:
        logging.getLogger(__name__).warning("Could not read result volume capacity", exc_info=True)
        return None
    if usage.total <= 0:
        return None
    return {
        "total_bytes": usage.total,
        "used_bytes": usage.used,
        "free_bytes": usage.free,
        # Unix filesystems may reserve blocks that application users cannot write.
        "system_reserved_bytes": max(0, usage.total - usage.used - usage.free),
        "safety_reserve_bytes": settings.wsi_streaming_disk_reserve_bytes,
    }


@router.get("/overview")
def overview(admin: AdminUser, db: DB) -> dict:
    def count(model: Any, *conditions: Any) -> int:
        stmt = select(func.count()).select_from(model)
        for condition in conditions:
            stmt = stmt.where(condition)
        return int(db.scalar(stmt) or 0)

    job_states = dict(db.execute(select(Job.state, func.count(Job.id)).group_by(Job.state)).all())
    return {
        "results_disk": _results_disk(),
        "users": count(User),
        "projects": count(Project),
        "slides": count(Slide),
        "slides_ready": count(Slide, Slide.state == "ready"),
        "jobs": count(Job),
        "job_states": job_states,
        "datasets": count(Dataset),
        "models": count(MLModel),
        "model_versions": count(ModelVersion),
        "deployments": count(Deployment, Deployment.state == "healthy"),
        "training_runs": count(TrainingRun),
        "training_states": dict(
            db.execute(select(TrainingRun.state, func.count(TrainingRun.id)).group_by(TrainingRun.state)).all()
        ),
    }


@router.get("/audit")
def list_audit(
    admin: AdminUser,
    db: DB,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    rows = db.scalars(
        select(AuditEvent).order_by(AuditEvent.created_at.desc()).offset(offset).limit(limit)
    )
    return {"items": [_serialize(row) for row in rows]}
