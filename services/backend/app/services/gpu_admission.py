"""Shared host memory guard for single-machine GPU inference."""
import psutil
from sqlalchemy import func, select

from app.models.entities import Job, Worker, utcnow
from app.services.job_cancellation import LEASE_GRACE

GIB = 1024**3
MIN_HOST_AVAILABLE = 2 * GIB


def host_limit():
    # Four large slides can exhaust a 16 GiB host well before VRAM runs out.
    # Larger hosts retain one independent job per device.
    return 2 if psutil.virtual_memory().total <= 18 * GIB else None


def memory_low():
    return psutil.virtual_memory().available < MIN_HOST_AVAILABLE


def queue_details(job):
    """Live host admission check, independent of the GPU's free VRAM."""
    if job.state == "queued" and job.requested_device == "cuda":
        available = psutil.virtual_memory().available
        if available < MIN_HOST_AVAILABLE:
            return {"memory_wait": {"available_bytes": available, "required_bytes": MIN_HOST_AVAILABLE}}
    return {}


def can_claim(db):
    if memory_low():
        return False
    limit = host_limit()
    if limit is None:
        return True
    # Each worker has registered before serving. Lock the same stable row until
    # the caller commits its claim. The count must happen after acquiring it.
    db.scalar(select(Worker.id).where(Worker.device == "cuda").order_by(Worker.id).limit(1).with_for_update())
    occupied = db.scalar(select(func.count(Job.id)).where(
        Job.requested_device == "cuda", Job.state.in_(("running", "cancel_requested")),
        (Job.lease_until.is_(None)) | (Job.lease_until > utcnow() - LEASE_GRACE)))
    return occupied < limit and not memory_low()


def reported_limit(workers):
    limits = [(worker.capabilities_json or {}).get("host_job_limit") for worker in workers]
    if limits and all(isinstance(limit, int) and limit > 0 for limit in limits):
        return min(len(workers), min(limits))
    return len(workers)
