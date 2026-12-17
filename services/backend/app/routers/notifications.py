"""Account-scoped, durable analysis notifications derived from the real queue.

Workers need no browser connection or notification callback. Even an existing
worker finishing while the browser is closed appears in this inbox on return.
"""
from datetime import datetime, timezone
from math import ceil
import re
from typing import Annotated, Literal
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import get_current_user
from app.core.errors import AppError
from app.services.analysis_devices import live_analysis_gpus
from app.services.gpu_admission import reported_limit
from app.services.job_cancellation import LEASE_GRACE
from app.services.jobview import analysis_error_message, progress_units
from app.models.entities import Job, JobAttempt, JobInterruptionRead, JobNotificationRead, Membership, Project, ShowcaseModel, User, utcnow

router = APIRouter(prefix="/notifications", tags=["notifications"])
ACTIVE = ("waiting_resources", "queued", "running", "cancel_requested")
TERMINAL = ("succeeded", "failed", "canceled")
VIEWER_KINDS = {"tissue_semantic", "tumor_heatmap", "virtual_her2", "virtual_shg", "nuclei_segmentation"}
HISTORY_KINDS = {"fine_tissue", "lung_segmentation", "similar_patches", "tissue_mask"}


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


def payload(job, read_at, models):
    params = {"project": job.project_id, "slide": job.slide_id, "analysis_job": job.id,
              "model_environment": ((job.input_json or {}).get("params") or {}).get("model_environment", "production")}
    params["model"] = models.get(job.kind, job.kind)
    supports_viewer = job.slide_id and (job.kind in VIEWER_KINDS or (
        job.kind in HISTORY_KINDS and job.state == "succeeded"))
    tasks_url = "/console/jobs?" + urlencode({"project": job.project_id, "job_id": job.id})
    done, total = progress_units(job)
    return {"id": job.id, "project_id": job.project_id, "slide_id": job.slide_id,
            "kind": job.kind, "state": job.state,
            "requested_device": job.requested_device, "done_units": done, "total_units": total,
            "error_code": job.error_code,
            "error_message": re.sub(r"(?i)\bTCGA-[\w.-]+\.svs\b", "切片", analysis_error_message(job)) if job.error_message else None,
            "created_at": timestamp(job.created_at), "finished_at": timestamp(job.finished_at),
            "read_at": timestamp(read_at), "viewer_url": "/console/viewer?" + urlencode(params) if supports_viewer else None,
            "tasks_url": tasks_url}


@router.get("/tasks")
def task_center(db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)],
                category: Literal['slide','training','evaluation'] | None = None,
                state: Literal['active','completed','failed','paused','canceled'] | None = None,
                q: Annotated[str, Query(max_length=128)] = '',
                project: str | None = None, job_id: str | None = None,
                limit: Annotated[int, Query(ge=1, le=100)] = 20,
                offset: Annotated[int, Query(ge=0)] = 0):
    from app.services.task_center import page
    return page(db, user, category, state, q, project, job_id, limit, offset)


@router.get("/jobs")
def inbox(db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)],
          limit: Annotated[int, Query(ge=1, le=100)] = 30, offset: Annotated[int, Query(ge=0)] = 0):
    snapshot = utcnow()
    base = owned_jobs(user)
    # Match job_brief's grace period. A stalled run is neither complete nor
    # still computing. Keep it accessible without changing its persisted state.
    stalled = (Job.state == "running") & Job.lease_until.is_not(None) & (
        Job.lease_until <= snapshot - LEASE_GRACE)
    active = base.where(Job.state.in_(ACTIVE), ~stalled)
    # Count all of this user's jobs, even if the list below is paginated.
    # A worker can own one analysis. Helping with tiles never adds a job.
    counts = dict(db.execute(active.with_only_columns(Job.state, func.count()).group_by(Job.state)).all())
    capacity = reported_limit(list(live_analysis_gpus(db)))
    interrupted = base.where(stalled, ~exists(select(JobInterruptionRead.job_id).where(
        JobInterruptionRead.user_id == user.id, JobInterruptionRead.job_id == Job.id,
        JobInterruptionRead.attempt == Job.attempt, JobInterruptionRead.lease_until == Job.lease_until)))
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
    ).order_by(Job.created_at.desc(), Job.id.desc()).limit(100)).all()
    models = dict(db.execute(select(ShowcaseModel.kind, ShowcaseModel.key).where(ShowcaseModel.visible.is_(True))).all())
    from app.services.model_editions import version_identities
    stalled_rows = list(db.scalars(interrupted.order_by(Job.created_at.desc(), Job.id.desc()).limit(100)))
    ids = {job.model_version_id for job, _ in [*rows, *active_rows]}
    ids.update(job.model_version_id for job in stalled_rows)
    identities = version_identities(db, ids)

    def notice(job, read_at=None):
        return {**payload(job, read_at, models), "model_identity": identities.get(job.model_version_id)}

    return {"user_id": user.id, "server_time": timestamp(snapshot),
            "active_count": sum(counts.values()), "unread_count": count(db, unread),
            "gpu_worker_limit": capacity, "running_count": counts.get("running", 0),
            "queued_count": counts.get("queued", 0), "total": count(db, completed),
            "interrupted": [{**notice(job), "lease_expired": True,
                             "attempt": job.attempt, "lease_until": timestamp(job.lease_until)}
                            for job in stalled_rows],
            "items": [notice(job, read_at) for job, read_at in rows],
            "active": [{**notice(job),
                        "phase": job.phase,
                        "actual_device": (device or job.actual_device_json or {}).get("type"),
                        "remaining_seconds": remaining_seconds(job, snapshot)}
                       for job, device in active_rows]}


def mark(db, user_id, ids):
    if not ids:
        return
    values = [{"user_id": user_id, "job_id": key, "read_at": utcnow()} for key in ids]
    save_receipts(db, JobNotificationRead, values)


def save_receipts(db, model, values):
    if db.bind.dialect.name == "mysql":
        from sqlalchemy.dialects.mysql import insert
        statement = insert(model).values(values)
        statement = statement.on_duplicate_key_update(read_at=model.read_at)
    else:
        from sqlalchemy.dialects.sqlite import insert
        statement = insert(model).values(values).on_conflict_do_nothing()
    db.execute(statement)
    db.commit()


class Interruption(BaseModel):
    attempt: int
    lease_until: datetime


@router.post("/jobs/{job_id}/interruption/read")
def read_interruption(job_id: str, body: Interruption, db: Annotated[Session, Depends(get_db)],
                      user: Annotated[User, Depends(get_current_user)]):
    job = db.scalar(owned_jobs(user).where(Job.id == job_id))
    if not job:
        raise AppError("NOT_FOUND", "任务不存在或无访问权限", 404)
    until = body.lease_until
    if until.tzinfo:
        until = until.astimezone(timezone.utc).replace(tzinfo=None)
    # A stale tab must not silence a newer interruption or a finished job.
    if (job.state == "running" and job.attempt == body.attempt and job.lease_until == until
            and until <= utcnow() - LEASE_GRACE):
        save_receipts(db, JobInterruptionRead, [{
            "user_id": user.id, "job_id": job.id, "attempt": body.attempt, "lease_until": until,
        }])
    return {"ok": True}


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
