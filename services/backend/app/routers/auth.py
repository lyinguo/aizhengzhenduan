"""认证接口。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import get_current_user, record_audit
from app.core.errors import AppError
from app.core.security import create_access_token, verify_password
from app.models.entities import User, utcnow

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "is_superuser": user.is_superuser,
        "is_active": user.is_active,
    }


@router.post("/login")
def login(
    payload: LoginRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    user = db.scalar(select(User).where(User.username == payload.username))
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise AppError("INVALID_CREDENTIALS", "用户名或密码错误", 401)
    user.last_login_at = utcnow()
    record_audit(
        db,
        actor_id=user.id,
        action="auth.login",
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    token = create_access_token(user.id, {"username": user.username, "superuser": user.is_superuser})
    return {"access_token": token, "token_type": "bearer", "user": user_payload(user)}


@router.post("/logout")
def logout(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    record_audit(
        db,
        actor_id=user.id,
        action="auth.logout",
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"ok": True}


@router.get("/me")
def me(user: Annotated[User, Depends(get_current_user)]) -> dict:
    return {"user": user_payload(user)}
