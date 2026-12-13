"""Finish explicit cancellations even when the original analysis worker is gone."""
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import record_audit
from app.models.entities import Job, JobAttempt, utcnow

# A missed renewal alone is not a cancellation. Allow a minute for late workers.
LEASE_GRACE = timedelta(minutes=1)


def finish_cancellation(db: Session, job: Job, now) -> None:
    """Caller holds the job row lock. Keep progress and all files for inspection."""
    job.state = "canceled"
    job.phase = None
    job.finished_at = now
    job.lease_token = None
    job.lease_until = None
    if job.attempt:
        attempt = db.scalar(select(JobAttempt).where(
            JobAttempt.job_id == job.id, JobAttempt.attempt == job.attempt
        ).with_for_update())
        if attempt and attempt.finished_at is None:
            attempt.finished_at = now
            attempt.exit_reason = "CANCELED"


def request_cancellation(db: Session, job: Job) -> None:
    now = utcnow()
    job.cancel_requested_at = job.cancel_requested_at or now
    if job.state in {"queued", "waiting_resources"} or (job.lease_until or job.cancel_requested_at) <= now - LEASE_GRACE:
        finish_cancellation(db, job, now)
    else:
        job.state = "cancel_requested"


def reconcile_cancellations(db: Session) -> int:
    """Only reap jobs with a persisted request, never other interrupted analyses."""
    now = utcnow()
    rows = list(db.scalars(select(Job).where(
        Job.state == "cancel_requested",
        Job.cancel_requested_at.is_not(None),
        func.coalesce(Job.lease_until, Job.cancel_requested_at) <= now - LEASE_GRACE,
    ).limit(100).with_for_update(skip_locked=True)))
    for job in rows:
        finish_cancellation(db, job, now)
        record_audit(db, actor_id=None, action="job.cancel.expired", project_id=job.project_id,
                     resource_type="job", resource_id=job.id, detail={"attempt": job.attempt})
    db.commit()
    return len(rows)
