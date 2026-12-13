"""依赖注入：当前用户、项目角色、审计。"""
from __future__ import annotations

from hashlib import sha256
from typing import Annotated

from fastapi import Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import AppError
from app.core.security import decode_access_token
from app.models.entities import AuditEvent, Membership, Project, RevokedSession, User

ROLE_RANK = {"observer": 1, "researcher": 2, "admin": 3}


def extract_token(request: Request, access_token: str | None) -> str | None:
    if access_token:
        return access_token
    header = request.headers.get("Authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return request.cookies.get("lamina_token")


def get_current_user_optional(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    access_token: Annotated[str | None, Query()] = None,
) -> User | None:
    token = extract_token(request, access_token)
    if not token:
        return None
    payload = decode_access_token(token)
    if not payload or "sub" not in payload or not isinstance(payload.get("exp"), int):
        return None
    # Hash the verified signing input, including the unique session ID for new
    # logins. Tokens issued before the upgrade can also be signed out.
    fingerprint = sha256(token.rsplit(".", 1)[0].encode()).hexdigest()
    revoked = select(RevokedSession.fingerprint).where(RevokedSession.fingerprint == fingerprint).exists()
    user = db.scalar(select(User).where(User.id == payload["sub"], User.is_active.is_(True), ~revoked))
    if user:
        request.state.session_fingerprint = fingerprint
        request.state.session_expires = payload["exp"]
    return user


def get_current_user(user: Annotated[User | None, Depends(get_current_user_optional)]) -> User:
    if user is None:
        raise AppError("UNAUTHENTICATED", "请先登录", 401)
    return user


def require_superuser(user: Annotated[User, Depends(get_current_user)]) -> User:
    if not user.is_superuser:
        raise AppError("FORBIDDEN", "需要管理员权限", 403)
    return user


def project_role(db: Session, user: User, project_id: str) -> str | None:
    if user.is_superuser:
        return "admin"
    membership = db.scalar(
        select(Membership).where(Membership.project_id == project_id, Membership.user_id == user.id)
    )
    return membership.role if membership else None


def get_project(project_id: str, db: Session) -> Project:
    project = db.get(Project, project_id)
    if not project:
        raise AppError("NOT_FOUND", "项目不存在", 404)
    return project


def require_project_access(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    min_role: str = "observer",
) -> tuple[Project, str]:
    project = get_project(project_id, db)
    role = project_role(db, user, project_id)
    if role is None:
        raise AppError("NOT_FOUND", "项目不存在或无访问权限", 404)
    if ROLE_RANK.get(role, 0) < ROLE_RANK[min_role]:
        raise AppError("FORBIDDEN", f"需要 {min_role} 及以上角色", 403)
    return project, role


def record_audit(
    db: Session,
    *,
    actor_id: str | None,
    action: str,
    project_id: str | None = None,
    resource_type: str | None = None,
    resource_id: str | None = None,
    request_id: str | None = None,
    detail: dict | None = None,
) -> None:
    db.add(
        AuditEvent(
            actor_id=actor_id,
            project_id=project_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            request_id=request_id,
            detail_json=detail or {},
        )
    )
