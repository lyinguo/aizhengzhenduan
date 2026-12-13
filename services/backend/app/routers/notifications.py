"""Account-scoped, durable analysis notifications derived from the real queue.

Workers need no browser connection or notification callback. Even an existing
worker finishing while the browser is closed appears in this inbox on return.
"""
from datetime import datetime, timezone
from math import ceil
from typing import Annotated
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import get_current_user
from app.core.errors import AppError
from app.models.entities import Job, JobAttempt, JobNotificationRead, Membership, Project, ShowcaseModel, Slide, User, utcnow

router = APIRouter(prefix="/notifications", tags=["notifications"])
ACTIVE = ("waiting_resources", "queued", "running", "cancel_requested")
TERMINAL = ("succeeded", "failed", "canceled")


def owned_jobs(user):
    query = select(Job).join(Project, Project.id == Job.project_id).where(Job.created_by == user.id)
    if not user.is_superuser:
        query = query.where(exists(select(Membership.id).where(
            Membership.project_id == Job.project_id, Membership.user_id == user.id)))
    return query


def count(db, query):
    return db.scalar(select(func.count()).select_from(query.subquery())) or 0


def timestamp(value):
    return value.replace(tzinfo=timezone.utc).isoformat() if value else None


def remaining_seconds(job: Job, now: datetime) -> int | None:
    """Estimate recognition time from this attempt, excluding time spent queued."""
    if job.state != "running" or job.phase != "compute" or not job.started_at:
        return None
    if job.lease_until and job.lease_until <= now:
        return None
    done, total = job.done_units or 0, job.total_units or 0
    elapsed = (now - job.started_at).total_seconds()
    if elapsed < 5 or not 0 < done < total:
        return None
    return ceil(elapsed * (total - done) / done)


def payload(job, read_at, slides, models):
    params = {"project": job.project_id, "slide": job.slide_id, "analysis_job": job.id,
              "model_environment": ((job.input_json or {}).get("params") or {}).get("model_environment", "production")}
    params["model"] = models.get(job.kind, job.kind)
    return {"id": job.id, "project_id": job.project_id, "slide_id": job.slide_id,
            "slide_name": slides.get(job.slide_id), "kind": job.kind, "state": job.state,
            "requested_device": job.requested_device, "done_units": job.done_units, "total_units": job.total_units,
            "error_code": job.error_code, "error_message": job.error_message,
            "created_at": timestamp(job.created_at), "finished_at": timestamp(job.finished_at),
            "read_at": timestamp(read_at), "viewer_url": "/viewer?" + urlencode(params) if job.slide_id else None,
            "tasks_url": "/console/jobs?" + urlencode({"project": job.project_id})}


@router.get("/jobs")
def inbox(db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)],
          limit: Annotated[int, Query(ge=1, le=100)] = 30, offset: Annotated[int, Query(ge=0)] = 0):
    snapshot = utcnow()
    base = owned_jobs(user)
    active = base.where(Job.state.in_(ACTIVE))
    completed = base.where(Job.state.in_(TERMINAL))
    unread = completed.where(~exists(select(JobNotificationRead.job_id).where(
        JobNotificationRead.job_id == Job.id, JobNotificationRead.user_id == user.id)))
    # Unread entries stay visible until explicitly read, across devices and sessions.
    recent = completed.add_columns(JobNotificationRead.read_at).outerjoin(JobNotificationRead,
        (JobNotificationRead.job_id == Job.id) & (JobNotificationRead.user_id == user.id))
    rows = list(db.execute(recent.order_by(JobNotificationRead.read_at.is_(None).desc(),
        Job.finished_at.desc(), Job.id.desc()).limit(limit).offset(offset)))
    active_rows = db.execute(active.add_columns(JobAttempt.device_json).outerjoin(
        JobAttempt, (JobAttempt.job_id == Job.id) & (JobAttempt.attempt == Job.attempt)
    ).order_by(Job.created_at.desc(), Job.id.desc()).limit(10)).all()
    all_jobs = [job for job, _ in rows] + [job for job, _ in active_rows]
    ids = {job.slide_id for job in all_jobs if job.slide_id}
    slides = dict(db.execute(select(Slide.id, Slide.name).where(Slide.id.in_(ids))).all()) if ids else {}
    models = dict(db.execute(select(ShowcaseModel.kind, ShowcaseModel.key).where(ShowcaseModel.visible.is_(True))).all())
    return {"user_id": user.id, "server_time": timestamp(snapshot),
            "active_count": count(db, active), "unread_count": count(db, unread), "total": count(db, completed),
            "items": [payload(job, read_at, slides, models) for job, read_at in rows],
            "active": [{**payload(job, None, slides, models),
                        "phase": job.phase,
                        "actual_device": (device or job.actual_device_json or {}).get("type"),
                        "remaining_seconds": remaining_seconds(job, snapshot)}
                       for job, device in active_rows]}


def mark(db, user_id, ids):
    if not ids:
        return
    values = [{"user_id": user_id, "job_id": key, "read_at": utcnow()} for key in ids]
    if db.bind.dialect.name == "mysql":
        from sqlalchemy.dialects.mysql import insert
        statement = insert(JobNotificationRead).values(values)
        statement = statement.on_duplicate_key_update(read_at=JobNotificationRead.read_at)
    else:
        from sqlalchemy.dialects.sqlite import insert
        statement = insert(JobNotificationRead).values(values).on_conflict_do_nothing()
    db.execute(statement)
    db.commit()


class ReadAll(BaseModel):
    through: datetime


@router.post("/jobs/read-all")
def read_all(body: ReadAll, db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)]):
    through = body.through
    if through.tzinfo:
        through = through.astimezone(timezone.utc).replace(tzinfo=None)
    through = min(through, utcnow())
    # Only acknowledge the snapshot the user saw; a concurrent completion stays unread.
    ids = list(db.scalars(owned_jobs(user).with_only_columns(Job.id).where(
        Job.state.in_(TERMINAL), func.coalesce(Job.finished_at, Job.created_at) <= through)))
    mark(db, user.id, ids)
    return {"ok": True}


@router.post("/jobs/{job_id}/read")
def read_one(job_id: str, db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)]):
    job = db.scalar(owned_jobs(user).where(Job.id == job_id))
    if not job:
        raise AppError("NOT_FOUND", "任务不存在或无访问权限", 404)
    if job.state not in TERMINAL:
        raise AppError("INVALID_STATE", "任务尚未结束", 409)
    mark(db, user.id, [job.id])
    return {"ok": True}
