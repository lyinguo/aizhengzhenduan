"""分片续传上传：创建会话、提交分片、完成并触发导入。"""
from __future__ import annotations

import hashlib
import os
from datetime import timedelta
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import SessionLocal, get_db
from app.core.deps import get_current_user, record_audit, require_project_access
from app.core.errors import AppError
from app.models.entities import Slide, Upload, UploadPart, User, utcnow
from app.services.importer import finalize_upload, import_slide

settings = get_settings()
router = APIRouter(prefix="/projects/{project_id}/uploads", tags=["uploads"])


class UploadCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    size_bytes: int = Field(gt=0)


def _upload_dir(upload_id: str) -> Path:
    path = settings.uploads_path / upload_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def _get_upload(db: Session, project_id: str, upload_id: str, user: User) -> Upload:
    upload = db.get(Upload, upload_id)
    if not upload or upload.project_id != project_id:
        raise AppError("NOT_FOUND", "上传会话不存在", 404)
    if upload.owner_id != user.id and not user.is_superuser:
        raise AppError("FORBIDDEN", "只能操作自己的上传会话", 403)
    return upload


def _import_task(slide_id: str) -> None:
    with SessionLocal() as db:
        slide = db.get(Slide, slide_id)
        if slide:
            import_slide(db, slide)


@router.post("", status_code=201)
def create_upload(
    project_id: str,
    payload: UploadCreate,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user, min_role="researcher")
    if payload.size_bytes > settings.max_upload_bytes:
        raise AppError("PAYLOAD_TOO_LARGE", "文件超过上传上限", 413)
    open_sessions = db.scalar(
        select(func.count(Upload.id)).where(
            Upload.owner_id == user.id, Upload.state == "open", Upload.project_id == project_id
        )
    )
    if open_sessions and open_sessions >= 2:
        raise AppError("TOO_MANY_UPLOADS", "同时最多打开两个上传会话", 429)
    upload = Upload(
        project_id=project_id,
        owner_id=user.id,
        display_name=payload.name,
        expected_bytes=payload.size_bytes,
        expires_at=utcnow() + timedelta(hours=settings.upload_session_hours),
    )
    db.add(upload)
    db.commit()
    return {
        "upload_id": upload.id,
        "next_offset": 0,
        "chunk_bytes": settings.upload_chunk_bytes,
        "expires_at": upload.expires_at.isoformat(),
    }


@router.get("/{upload_id}")
def get_upload(
    project_id: str,
    upload_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    upload = _get_upload(db, project_id, upload_id, user)
    parts = db.scalars(select(UploadPart).where(UploadPart.upload_id == upload.id).order_by(UploadPart.offset))
    return {
        "upload_id": upload.id,
        "name": upload.display_name,
        "state": upload.state,
        "expected_bytes": upload.expected_bytes,
        "next_offset": upload.next_offset,
        "chunk_bytes": settings.upload_chunk_bytes,
        "slide_id": upload.slide_id,
        "expires_at": upload.expires_at.isoformat(),
        "parts": [
            {"offset": p.offset, "byte_count": p.byte_count, "sha256": p.sha256} for p in parts
        ],
    }


@router.put("/{upload_id}/parts/{offset}")
async def put_part(
    project_id: str,
    upload_id: str,
    offset: int,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> JSONResponse:
    upload = _get_upload(db, project_id, upload_id, user)
    if upload.state != "open":
        raise AppError("UPLOAD_CLOSED", "上传会话已关闭", 409)
    if utcnow() > upload.expires_at:
        upload.state = "expired"
        db.commit()
        raise AppError("UPLOAD_EXPIRED", "上传会话已过期", 409)
    body = await request.body()
    if not body:
        raise AppError("INVALID_PARAMETER", "分片内容为空", 422)
    if len(body) > settings.upload_chunk_bytes:
        raise AppError("PAYLOAD_TOO_LARGE", "分片超过大小上限", 413)
    expected_hash = request.headers.get("X-Chunk-SHA256")
    digest = hashlib.sha256(body).hexdigest()
    if expected_hash and expected_hash.lower() != digest:
        raise AppError("CHECKSUM_MISMATCH", "分片校验值不一致", 422)

    existing = db.scalar(
        select(UploadPart).where(UploadPart.upload_id == upload.id, UploadPart.offset == offset)
    )
    if existing:
        if existing.sha256 == digest:
            return JSONResponse({"next_offset": upload.next_offset, "replayed": True})
        raise AppError(
            "OFFSET_CONFLICT",
            "该偏移已存在不同内容",
            409,
            {"authoritative_offset": upload.next_offset},
        )
    if offset != upload.next_offset:
        raise AppError(
            "OFFSET_CONFLICT",
            "偏移与服务器进度不一致",
            409,
            {"authoritative_offset": upload.next_offset},
        )
    if offset + len(body) > upload.expected_bytes:
        raise AppError("INVALID_PARAMETER", "分片超出声明的文件大小", 422)

    part_path = _upload_dir(upload.id) / f"part-{offset:012d}"
    tmp_path = part_path.with_suffix(".tmp")
    with open(tmp_path, "wb") as fh:
        fh.write(body)
        fh.flush()
        os.fsync(fh.fileno())
    tmp_path.rename(part_path)

    db.add(
        UploadPart(
            upload_id=upload.id,
            offset=offset,
            byte_count=len(body),
            sha256=digest,
            storage_key=str(part_path),
        )
    )
    upload.next_offset = offset + len(body)
    db.commit()
    return JSONResponse({"next_offset": upload.next_offset})


@router.post("/{upload_id}/complete", status_code=202)
def complete_upload(
    project_id: str,
    upload_id: str,
    background: BackgroundTasks,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    upload = _get_upload(db, project_id, upload_id, user)
    if upload.state == "completed" and upload.slide_id:
        return {"slide_id": upload.slide_id, "state": "completed", "idempotent": True}
    if upload.next_offset != upload.expected_bytes:
        raise AppError("UPLOAD_INCOMPLETE", "分片尚未上传完整", 409)

    slide = Slide(
        project_id=project_id,
        created_by=user.id,
        name=upload.display_name,
        tags=[],
        state="validating",
    )
    db.add(slide)
    db.flush()
    parts = [
        (p.offset, Path(p.storage_key))
        for p in db.scalars(select(UploadPart).where(UploadPart.upload_id == upload.id))
    ]
    try:
        finalize_upload(db, slide, parts, upload.expected_bytes)
    except Exception as exc:  # noqa: BLE001
        slide.state = "failed"
        slide.error_code = "UPLOAD_ASSEMBLE_FAILED"
        slide.error_message = str(exc)
        db.commit()
        raise AppError("UPLOAD_ASSEMBLE_FAILED", f"合并分片失败：{exc}", 500) from exc

    upload.state = "completed"
    upload.slide_id = slide.id
    record_audit(
        db,
        actor_id=user.id,
        action="slide.upload",
        project_id=project_id,
        resource_type="slide",
        resource_id=slide.id,
        detail={"name": slide.name, "bytes": upload.expected_bytes},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    background.add_task(_import_task, slide.id)
    return {"slide_id": slide.id, "state": slide.state}
