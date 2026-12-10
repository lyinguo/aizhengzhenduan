"""项目与成员管理。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import (
    get_current_user,
    project_role,
    record_audit,
    require_project_access,
)
from app.core.errors import AppError
from app.models.entities import Membership, Project, Slide, User

router = APIRouter(prefix="/projects", tags=["projects"])


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = None


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=128)
    description: str | None = None


class MemberUpsert(BaseModel):
    username: str
    role: str = Field(default="observer", pattern="^(admin|researcher|observer)$")


class MemberRole(BaseModel):
    role: str = Field(pattern="^(admin|researcher|observer)$")


@router.get("")
def list_projects(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    if user.is_superuser:
        projects = list(db.scalars(select(Project).order_by(Project.created_at)))
        roles = {p.id: "admin" for p in projects}
    else:
        memberships = list(db.scalars(select(Membership).where(Membership.user_id == user.id)))
        roles = {m.project_id: m.role for m in memberships}
        projects = [db.get(Project, pid) for pid in roles]
        projects = [p for p in projects if p]
    counts = dict(
        db.execute(select(Slide.project_id, func.count(Slide.id)).group_by(Slide.project_id)).all()
    )
    return {
        "items": [
            {
                "id": p.id,
                "name": p.name,
                "description": p.description,
                "is_demo": p.is_demo,
                "role": roles.get(p.id, "observer"),
                "slide_count": counts.get(p.id, 0),
                "created_at": p.created_at.isoformat() if p.created_at else None,
                "updated_at": p.updated_at.isoformat() if p.updated_at else None,
            }
            for p in projects
        ]
    }


@router.post("", status_code=201)
def create_project(
    payload: ProjectCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    project = Project(name=payload.name, description=payload.description)
    db.add(project)
    db.flush()
    db.add(Membership(project_id=project.id, user_id=user.id, role="admin"))
    record_audit(
        db,
        actor_id=user.id,
        action="project.create",
        project_id=project.id,
        resource_type="project",
        resource_id=project.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"id": project.id, "name": project.name, "role": "admin"}


@router.get("/{project_id}")
def get_project_detail(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    project, role = require_project_access(project_id, db, user)
    slide_count = db.scalar(select(func.count(Slide.id)).where(Slide.project_id == project_id)) or 0
    return {
        "id": project.id,
        "name": project.name,
        "description": project.description,
        "is_demo": project.is_demo,
        "role": role,
        "slide_count": slide_count,
        "created_at": project.created_at.isoformat() if project.created_at else None,
    }


@router.patch("/{project_id}")
def update_project(
    project_id: str,
    payload: ProjectUpdate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    project, _ = require_project_access(project_id, db, user, min_role="admin")
    if payload.name is not None:
        project.name = payload.name
    if payload.description is not None:
        project.description = payload.description
    record_audit(
        db,
        actor_id=user.id,
        action="project.update",
        project_id=project.id,
        resource_type="project",
        resource_id=project.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"id": project.id, "name": project.name, "description": project.description}


@router.get("/{project_id}/members")
def list_members(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user)
    rows = db.execute(
        select(Membership, User).join(User, User.id == Membership.user_id).where(
            Membership.project_id == project_id
        )
    ).all()
    return {
        "items": [
            {
                "user_id": member.user_id,
                "username": u.username,
                "full_name": u.full_name,
                "email": u.email,
                "role": member.role,
                "created_at": member.created_at.isoformat() if member.created_at else None,
            }
            for member, u in rows
        ]
    }


@router.put("/{project_id}/members/{user_id}")
def upsert_member(
    project_id: str,
    user_id: str,
    payload: MemberRole,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user, min_role="admin")
    target = db.get(User, user_id)
    if not target:
        raise AppError("NOT_FOUND", "用户不存在", 404)
    membership = db.scalar(
        select(Membership).where(Membership.project_id == project_id, Membership.user_id == user_id)
    )
    if membership is None:
        membership = Membership(project_id=project_id, user_id=user_id, role=payload.role)
        db.add(membership)
    else:
        if membership.role == "admin" and payload.role != "admin":
            admins = db.scalar(
                select(func.count(Membership.id)).where(
                    Membership.project_id == project_id, Membership.role == "admin"
                )
            )
            if admins <= 1:
                raise AppError("LAST_ADMIN", "项目至少需要保留一位管理员", 409)
        membership.role = payload.role
    record_audit(
        db,
        actor_id=user.id,
        action="project.member.upsert",
        project_id=project_id,
        resource_type="user",
        resource_id=user_id,
        detail={"role": payload.role},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"user_id": user_id, "role": payload.role}


@router.post("/{project_id}/members", status_code=201)
def add_member_by_username(
    project_id: str,
    payload: MemberUpsert,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user, min_role="admin")
    target = db.scalar(select(User).where(User.username == payload.username))
    if not target:
        raise AppError("NOT_FOUND", "用户不存在", 404)
    membership = db.scalar(
        select(Membership).where(Membership.project_id == project_id, Membership.user_id == target.id)
    )
    if membership is None:
        db.add(Membership(project_id=project_id, user_id=target.id, role=payload.role))
    else:
        membership.role = payload.role
    record_audit(
        db,
        actor_id=user.id,
        action="project.member.add",
        project_id=project_id,
        resource_type="user",
        resource_id=target.id,
        detail={"role": payload.role},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"user_id": target.id, "username": target.username, "role": payload.role}


@router.delete("/{project_id}/members/{user_id}")
def remove_member(
    project_id: str,
    user_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user, min_role="admin")
    membership = db.scalar(
        select(Membership).where(Membership.project_id == project_id, Membership.user_id == user_id)
    )
    if not membership:
        raise AppError("NOT_FOUND", "成员不存在", 404)
    if membership.role == "admin":
        admins = db.scalar(
            select(func.count(Membership.id)).where(
                Membership.project_id == project_id, Membership.role == "admin"
            )
        )
        if admins <= 1:
            raise AppError("LAST_ADMIN", "项目至少需要保留一位管理员", 409)
    db.delete(membership)
    record_audit(
        db,
        actor_id=user.id,
        action="project.member.remove",
        project_id=project_id,
        resource_type="user",
        resource_id=user_id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"ok": True}


@router.get("/{project_id}/role")
def my_role(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    role = project_role(db, user, project_id)
    return {"role": role}
