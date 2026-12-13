"""Single-appliance Redis training queue. SQL owns the durable run and checkpoints."""
import logging
import time
import os
from datetime import timezone
from pathlib import Path

import psutil
from sqlalchemy import select
from app.models.entities import TrainingRun, utcnow

log = logging.getLogger(__name__)
WAITING = ("pending_queue","queued")


def enabled():
    return bool(os.getenv("TRAINING_REDIS_URL"))


def client():
    from redis import Redis
    return Redis.from_url(os.environ["TRAINING_REDIS_URL"], decode_responses=True,
                          socket_timeout=1, socket_connect_timeout=1)


def queue(device):
    return "lamina:training:queue:" + device


def status(key):
    return "lamina:training:status:" + key


def device_of(row):
    return (row.config_json or {}).get("device") or "cpu"


def sync(conn, row):
    device = device_of(row)
    state = "queued" if row.state in WAITING else row.state
    phase = "queued" if row.state == "pending_queue" else row.phase
    with conn.pipeline() as pipe:
        if state == "queued":
            score = (row.config_json or {}).get("queue_time") or row.created_at.replace(tzinfo=timezone.utc).timestamp()
            pipe.zadd(queue(device), {row.id: score})
        else:
            pipe.zrem(queue(device), row.id)
        if state == "running":
            pipe.sadd("lamina:training:active:"+device,row.id)
        else:
            pipe.srem("lamina:training:active:"+device,row.id)
        pipe.hset(status(row.id), mapping=dict(state=state, phase=phase or state,
                                              device=device, epoch=row.epoch, progress=row.progress))
        pipe.expire(status(row.id), 86400)
        pipe.execute()
    row.state, row.phase = state, phase


def submit(db, row):
    """Commit the outbox first. A disconnected Redis never loses a submitted job."""
    if enabled() and row.state == "queued":
        row.state = row.phase = "pending_queue"
        row.config_json = {**(row.config_json or {}), "queue_time":time.time()}
    if row.state in {"canceled","paused"}:
        row.phase = row.state
    key = row.id
    db.commit()
    if enabled():
        from redis.exceptions import RedisError
        try:
            current = db.get(TrainingRun,key,with_for_update=True,populate_existing=True)
            sync(client(),current)
            db.commit()
        except RedisError:
            db.rollback()
            log.warning("Training queue unavailable, retrying from SQL run %s", key)
            db.refresh(row)


def resource_wait(device):
    if psutil.cpu_percent(interval=.12) >= float(os.getenv("TRAINING_MAX_CPU_PERCENT","90")):
        return "cpu_busy"
    free = psutil.virtual_memory().available
    root = Path("/sys/fs/cgroup")
    for limit, used in [("memory.max","memory.current"),("memory/memory.limit_in_bytes","memory/memory.usage_in_bytes")]:
        try:
            stats = dict(line.split() for line in (root/limit).with_name("memory.stat").read_text().splitlines())
            reclaimable = int(stats.get("inactive_file",0))
            free = min(free,int((root/limit).read_text())-int((root/used).read_text())+reclaimable)
            break
        except (OSError,ValueError):
            pass
    if free < int(os.getenv("TRAINING_MIN_RAM_MB","1024")) * 2**20:
        return "memory_busy"
    if device == "cuda":
        import torch
        if not torch.cuda.is_available() or torch.cuda.mem_get_info()[0] < int(os.getenv("TRAINING_MIN_VRAM_MB","2048")) * 2**20:
            return "gpu_busy"
    return None


def claim(db, device, conn):
    # One consumer per device. Repair pending submissions, evictions and stale cancellations.
    for key in conn.smembers("lamina:training:active:"+device):
        active = db.get(TrainingRun,key,with_for_update=True)
        if active and active.state == "running":
            return None
        if active:
            sync(conn,active)
        else:
            conn.srem("lamina:training:active:"+device,key)
    rows = list(db.scalars(select(TrainingRun).where(TrainingRun.state.in_(WAITING))
                           .order_by(TrainingRun.created_at,TrainingRun.id).with_for_update()))
    pending = {r.id:r for r in rows if device_of(r)==device}
    for row in pending.values():
        sync(conn,row)
    order = conn.zrange(queue(device),0,-1)
    for key in order:
        if key not in pending:
            conn.zrem(queue(device),key)
            stale = db.get(TrainingRun,key)
            if stale:
                sync(conn,stale)
    first = next((pending[k] for k in order if k in pending),None)
    if not first:
        db.commit()
        return None
    reason = resource_wait(device)
    for row in pending.values():
        row.phase = reason if row is first else "worker_busy"
        if row is first and not reason:
            row.state, row.phase = "running","train"
            row.started_at, row.finished_at = utcnow(),None
        sync(conn,row)
    key = first.id if not reason else None
    db.commit()
    return key


def finish(db, key, conn):
    row = db.get(TrainingRun,key,with_for_update=True)
    if row and row.state == "running":
        row.state = "canceled" if row.cancel_requested else "failed"
        row.error_message = "训练进程中断，请检查资源后从检查点恢复"
        row.finished_at = utcnow()
        db.commit()
    if row:
        row.phase = row.state
        sync(conn,row)
        db.commit()
