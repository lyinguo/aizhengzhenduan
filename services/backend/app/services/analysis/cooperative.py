"""One publishing worker, idle GPU peers, attempt-local atomic block files.

The project uses a shared local Linux volume. A crashed helper releases its
advisory file lock, so the owner can recompute any unfinished block.
"""
import gzip
import json
import os
import time
from pathlib import Path


def block_path(root, index):
    return root / f"{index:07d}.json.gz"


def read_block(root, index):
    with gzip.open(block_path(root, index), "rt", encoding="utf8") as f:
        return json.load(f)


def try_lock(handle):
    # The OS releases the advisory lock when the file closes or a worker exits.
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except PermissionError:
            return False
    else:
        import fcntl
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
    return True


def process(ctx, count, predict, fingerprint, *, completed=None):
    root = ctx.artifact_dir / "blocks"
    marker = root / "active"
    helper = getattr(ctx, "assisting", False)
    worker = getattr(ctx, "worker_name", "local")
    spec = json.dumps([count, fingerprint], sort_keys=True)
    if helper:
        try:
            if marker.read_text() != spec:
                return
        except FileNotFoundError:
            return
    else:
        root.mkdir(exist_ok=True)
        (root / "plan").write_text(spec)
        (root / "plan").replace(marker)
    pending = list(range(count))
    try:
        while pending:
            retry = []
            for offset, i in enumerate(pending):
                if ctx.cancelled():
                    raise RuntimeError("CANCELLED")
                path = block_path(root, i)
                if not path.exists():
                    if helper and not marker.exists():
                        return
                    with (root / f"{i}.lock").open("a") as lock:
                        if not try_lock(lock):
                            retry.append(i)
                            continue
                        if not path.exists():
                            data = predict(i)
                            if ctx.cancelled() or not marker.exists():
                                raise RuntimeError("CANCELLED")
                            tmp = path.with_suffix(".part")
                            with gzip.open(tmp, "wt", compresslevel=1, encoding="utf8") as f:
                                json.dump({"worker": worker, "index": i, "data": data}, f,
                                          separators=(",", ":"), allow_nan=False)
                            tmp.replace(path)
                if not helper:
                    if completed is not None:
                        completed(i)
                    else:
                        ctx.report("compute", count - len(pending) + offset + 1 - len(retry), count)
            if helper:
                return
            pending = retry
            if pending:
                time.sleep(.15)
    finally:
        if not helper:
            marker.unlink(missing_ok=True)


def idle_target(db, kinds, settings):
    from sqlalchemy import select
    from app.models.entities import Job, utcnow
    from app.services.analysis_devices import gpu_ready
    from . import stain_peers
    # Reserve capacity for independent model requests before duplicating a large
    # worker's model and native slide buffers on another device.
    if db.scalar(select(Job.id).where(Job.state == 'queued', Job.requested_device == 'cuda',
                                      Job.kind.in_(kinds)).limit(1)) is not None:
        return None
    jobs = db.scalars(select(Job).where(
        Job.state == "running", Job.requested_device == "cuda", Job.lease_until > utcnow(),
        Job.cancel_requested_at.is_(None), Job.kind.in_(kinds),
    ).order_by(Job.created_at))
    for job in jobs:
        path = settings.results_path / job.id / f"attempt-{job.attempt}" / "blocks" / "active"
        # Let the owner load HoVer-NeXt and publish its first block before
        # idle GPUs start additional copies of the model on the same host.
        if job.kind == "nuclei_segmentation" and not block_path(path.parent, 0).is_file():
            continue
        if path.is_file() and gpu_ready():
            import psutil
            if psutil.virtual_memory().available < settings.gpu_assist_min_host_bytes:
                return None
            if job.kind in stain_peers.KINDS and not stain_peers.available(path.parent):
                continue
            return job.id, job.attempt


def assist(loop, target, sessions, settings):
    """Do not take the owner lease, update its state, or publish results."""
    from sqlalchemy import select
    from app.models.entities import Job, Slide, utcnow
    from app.services.slide_io import get_reader, dzi_max_level
    from .base import AnalysisContext
    from . import semantic, tiled_nuclei
    job_id, attempt = target
    work = settings.results_path / job_id / f"attempt-{attempt}"
    marker = work / "blocks" / "active"
    last = 0.
    def cancelled():
        nonlocal last
        if not marker.exists():
            return True
        if time.monotonic() - last < 2:
            return False
        last = time.monotonic()
        from app.services.gpu_admission import memory_low
        if memory_low():
            return True
        with sessions() as db:
            loop.heartbeat(db)
            row = db.get(Job, job_id)
            if (not row or row.attempt != attempt or row.state != "running" or row.cancel_requested_at
                    or not row.lease_until or row.lease_until <= utcnow()):
                return True
            # Give new independent GPU jobs priority over assisting a large slide.
            return db.scalar(select(Job.id).where(Job.state == "queued", Job.requested_device == "cuda",
                                                  Job.kind.in_(loop.kinds)).limit(1)) is not None

    with sessions() as db:
        job = db.get(Job, job_id)
        if not job or job.attempt != attempt or job.state != "running":
            return
        slide = db.get(Slide, job.slide_id)
        kind = job.kind
        path = slide.source_path
        slide_id = slide.id
        params = dict(job.input_json.get("params") or {})
        version = job.model_version_id
        roi = job.input_json.get("roi")
        if roi and (not job.input_json.get("streaming_plan") or roi.get("type") != "rectangle"
                    or job.input_json.get("stain_source_id")):
            return
    if cancelled():
        return
    from . import stain_peers
    if kind in stain_peers.KINDS:
        from . import streaming_stain
        from app.services.local_presets import selected_path
        with stain_peers.slot(marker.parent) as acquired:
            if not acquired or cancelled():
                return
            meta = get_reader(path).metadata()
            ctx = AnalysisContext(job_id, slide_id, Path(path), meta.width0, meta.height0,
                                  dzi_max_level(meta.width0, meta.height0), meta.mpp_x, meta.mpp_y,
                                  work, device="cuda", roi=roi, params=params, is_cancelled=cancelled,
                                  worker_name=loop.name, assisting=True)
            with sessions() as db:
                ctx.local_weights = selected_path(db, kind, version)
            if not cancelled():
                streaming_stain.run(ctx, kind)
        return
    meta = get_reader(path).metadata()
    ctx = AnalysisContext(job_id, slide_id, Path(path), meta.width0, meta.height0,
                          dzi_max_level(meta.width0, meta.height0), meta.mpp_x, meta.mpp_y,
                          work, device="cuda", roi=roi, params=params, is_cancelled=cancelled)
    ctx.worker_name = loop.name
    ctx.assisting = True
    if kind == "nuclei_segmentation":
        from app.services.local_presets import selected_path
        with sessions() as db:
            ctx.local_weights = selected_path(db, kind, version)
        tiled_nuclei.run(ctx)
    elif kind in ("tissue_semantic", "tumor_heatmap"):
        from app.services.inference import resolve_classifier
        with sessions() as db:
            bundle, labels, info = resolve_classifier(db, version, "cuda", kind=kind)
        params.update(_classifier=bundle, _labels=labels, _model_info=info)
        semantic.run(ctx, "classes" if kind == "tissue_semantic" else "heatmap")
