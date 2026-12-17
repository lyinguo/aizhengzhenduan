"""Disk accounting and automatic admission of WSI jobs waiting for capacity."""
import asyncio
import hashlib
import json
import logging
import shutil
from pathlib import Path
from sqlalchemy import select
from app.core.config import get_settings
from app.core.db import SessionLocal
from app.models.entities import Job, ArtifactSet, StorageGate


def recommendation_budget(db, settings):
    """Cheap conservative snapshot. The locked admission check remains authoritative."""
    try:
        free = shutil.disk_usage(settings.results_path).free
    except OSError:
        return None
    # Avoid walking potentially millions of result files just to open the viewer.
    active = db.scalars(select(Job.input_json).where(Job.state.in_(ACTIVE)))
    reserved = sum(int(((payload or {}).get("streaming_plan") or {}).get("estimated_disk_bytes", 0))
                   for payload in active)
    return max(0, free - settings.wsi_streaming_disk_reserve_bytes - reserved)


def stain_recommendation(kind, width, height, available):
    """Choose the finest supported output fitting the advisory budget.

    Give the actual planner each candidate count. It may select a finer scale
    on narrow slides. Never claim that an undersized disk can run a job.
    """
    from app.services.wsi_streaming import direct_stain_plan, SHG_SCALES
    from app.core.errors import AppError
    import math
    step = 2032 if kind == "virtual_shg" else 1024
    for factor in SHG_SCALES:
        count = math.ceil(width / (step * factor)) * math.ceil(height / (step * factor))
        try:
            candidate = direct_stain_plan(kind, width, height, count)
        except AppError:
            continue
        if candidate["estimated_disk_bytes"] <= available:
            return count
        if count == 1:
            break
    return 0

WAITING='waiting_resources'
ACTIVE=('queued','running','cancel_requested')
log=logging.getLogger(__name__)


def lock_storage(db):
    # A dedicated row avoids lock-order conflicts with worker heartbeat rows.
    if db.get_bind().dialect.name=='mysql':
        from sqlalchemy.dialects.mysql import insert
        statement=insert(StorageGate).values(id=1).on_duplicate_key_update(id=1)
    else:
        from sqlalchemy.dialects.sqlite import insert
        statement=insert(StorageGate).values(id=1).on_conflict_do_nothing(index_elements=['id'])
    db.execute(statement)
    db.scalar(select(StorageGate).where(StorageGate.id==1).with_for_update())


def job_root(settings,job):
    root=settings.results_path.resolve()
    if Path(job.id).name!=job.id or job.id in {'.','..'}:return None
    target=root/job.id
    if target.is_symlink() or not target.resolve().is_relative_to(root):return None
    return target


def allocated_bytes(path,seen=None):
    """Physical allocated blocks, not sparse-file logical size. Never follow symlinks."""
    if not path.is_dir() or path.is_symlink():return 0
    total=0
    if seen is None:seen=set()
    for item in path.rglob('*'):
        try:
            if item.is_symlink() or not item.is_file():continue
            stat=item.stat();key=(stat.st_dev,stat.st_ino)
            if key in seen:continue
            seen.add(key);total+=stat.st_blocks*512 if hasattr(stat,'st_blocks') else stat.st_size
        except FileNotFoundError:continue
    return total


def _nuclei_remaining(job, plan, root, original):
    """Finished vector blocks are read in place. Reserve only unfinished cores.

    The model's largest possible core bounds every remaining block, including
    those completed out of order. Keep the entire index/merge allowance.
    """
    if (job.kind != 'nuclei_segmentation' or job.state != 'running' or not root
            or job.phase != 'compute' or not job.attempt or not job.done_units
            or plan.get('output_type') != 'nucleus_vectors' or job.input_json.get('roi')
            or (job.input_json.get('params') or {}).get('partition_mode')):
        return original
    attempt = root / f'attempt-{job.attempt}'
    folder = attempt / 'blocks'
    marker = folder / 'active'
    try:
        if (attempt.is_symlink() or folder.is_symlink() or marker.is_symlink()
                or marker.stat().st_size > 4096):
            return original
        count, fingerprint = json.loads(marker.read_text())
        params, profile, w, h, first = fingerprint[:5]
        if (type(count) is not int or not 0 < job.done_units <= count == job.total_units
                or (w,h) != (plan['width'],plan['height'])
                or plan['estimated_disk_bytes'] != 2*w*h + 1024**3):
            return original
        from app.services.analysis.partition_grid import nucleus_geometry
        from app.services.analysis.hovernext import CONTRACTS
        # A lower configured pixel limit can only reduce this upper bound.
        edge, _ = nucleus_geometry(params['mpp_x'], params['mpp_y'], profile, CONTRACTS[profile][2])
        left, top, right, bottom = first[0]
        if left or top or not 0 < right <= edge or not 0 < bottom <= edge:
            return original
        sealed = 0
        for item in folder.glob('???????.json.gz'):
            if (item.name[:7].isascii() and item.name[:7].isdigit() and int(item.name[:7]) < count
                    and not item.is_symlink() and item.is_file() and item.stat().st_size > 0):
                sealed += 1
                if sealed == job.done_units:
                    break
        unfinished = count - sealed
        return min(original, 2 * unfinished * edge**2 + 1024**3)
    except (OSError, ValueError, KeyError, IndexError, TypeError, ArithmeticError):
        return original


def capacity(db,settings,plan,exclude_job=None,lock=False):
    if lock:lock_storage(db)
    statement=select(Job).where(Job.state.in_(ACTIVE))
    rows=list(db.scalars(statement.with_for_update() if lock else statement))
    blockers=[];reserved=0
    for job in rows:
        p=(job.input_json or {}).get('streaming_plan') or {}
        if job.id==exclude_job or not p:continue
        root=job_root(settings,job)
        # Old failed attempts cannot count as space already invested in this run.
        seen=set()
        written=sum(allocated_bytes(root/name,seen) for name in ['stream-cache','fine-cache',f'attempt-{max(1,job.attempt or 0)}']) if root else 0
        remaining=_nuclei_remaining(job,p,root,max(0,int(p['estimated_disk_bytes'])-written))
        reserved+=remaining
        blockers.append({'job_id':job.id,'project_id':job.project_id,'kind':job.kind,'state':job.state,'done_units':job.done_units or 0,'total_units':job.total_units or 0,'written_bytes':written,'remaining_bytes':remaining})
    usage=shutil.disk_usage(settings.results_path)
    requested=int(plan['estimated_disk_bytes']);safety=settings.wsi_streaming_disk_reserve_bytes
    return {'free_bytes':usage.free,'total_bytes':getattr(usage,'total',None),'requested_bytes':requested,
            'safety_reserve_bytes':safety,'reserved_remaining_bytes':reserved,
            'available_after_reservations_bytes':max(0,usage.free-reserved-safety),
            'can_start':usage.free>=requested+reserved+safety,'fits_without_other_jobs':usage.free>=requested+safety,
            'shortfall_bytes':max(0,requested+reserved+safety-usage.free),'blockers':blockers}


def public_status(snapshot,project_id,admin=False):
    result={k:v for k,v in snapshot.items() if k!='blockers'}
    result['blocking_jobs']=[{k:v for k,v in row.items() if k!='project_id' and (k!='job_id' or admin or row['project_id']==project_id)} for row in snapshot['blockers']]
    return result


def _sha(path):
    result=hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda:stream.read(4*1024*1024),b''):result.update(chunk)
    return result.hexdigest()


def prune_completed_caches(db,settings,limit=4):
    """Remove only own completed prediction chunks after verifying final artifacts."""
    freed=0;count=0
    rows=list(db.scalars(select(Job).where(Job.state=='succeeded',Job.kind.in_(['virtual_shg','virtual_her2'])).order_by(Job.finished_at.desc()).limit(200)))
    for candidate in rows:
        root=job_root(settings,candidate)
        if root is None or not (root/'stream-cache').is_dir():continue
        job=db.scalar(select(Job).where(Job.id==candidate.id,Job.state=='succeeded').with_for_update())
        if not job:continue
        cache=root/'stream-cache';published=root/'published';summary=(job.result_json or {}).get('streaming') or {}
        raw_name=summary.get('raw_file')
        chunks=summary.get('chunks')
        if raw_name not in {'virtual-shg-raw.tiff','virtual-her2.tiff'} or summary.get('coverage')!=1 or not isinstance(chunks,int) or chunks<=0 or summary.get('completed_chunks')!=chunks:db.rollback();continue
        if published.is_symlink() or not job.artifact_dir or Path(job.artifact_dir).resolve()!=published.resolve():db.rollback();continue
        artifact=db.scalar(select(ArtifactSet).where(ArtifactSet.job_id==job.id,ArtifactSet.attempt==job.attempt))
        manifest=published/'manifest.json';raw=published/raw_name
        if not artifact or not manifest.is_file() or raw.is_symlink() or not raw.is_file() or not artifact.manifest_sha256:db.rollback();continue
        if cache.is_symlink() or not cache.resolve().is_relative_to(root.resolve()) or any(p.is_symlink() for p in cache.rglob('*')):db.rollback();continue
        if _sha(manifest)!=artifact.manifest_sha256 or _sha(raw)!=summary.get('raw_sha256'):db.rollback();continue
        # The v3 cache links to the published TIFF. Unlinking that name
        # reclaims only the index and ancillary files, not the raw result.
        stat = raw.stat()
        size=allocated_bytes(cache, {(stat.st_dev, stat.st_ino)})
        # Final raw prediction, pyramid, summary and original slide stay in place.
        shutil.rmtree(cache)
        (root/'storage-cleanup.json').write_text(json.dumps({'job_id':job.id,'freed_bytes':size,'cache':'stream-cache','final_raw_sha256':summary['raw_sha256']},indent=2))
        from app.core.deps import record_audit
        record_audit(db,actor_id=None,action='job.completed_cache.cleanup',project_id=job.project_id,resource_type='job',resource_id=job.id,detail={'freed_bytes':size,'cache':'stream-cache'})
        db.commit();freed+=size;count+=1
        if count>=limit:break
    return freed


def refresh_waiting_plan(job, original):
    # Only refresh untouched, recognized plans. Never resize live reservations
    # or change model parameters, scope, source level or old attempt metadata.
    if job.kind not in ('virtual_shg', 'virtual_her2') or job.attempt or job.done_units:
        return original
    from app.services.wsi_streaming import plan, stain_budget
    w, h = original.get('width'), original.get('height')
    if not all(isinstance(v, int) and v > 0 for v in (w, h)):
        return original
    current = plan(job.kind, w, h)
    if original == current:
        return original
    old = stain_budget(job.kind, w, h, current['chunk_size'], legacy=True)
    if original != {**current, 'estimated_disk_bytes': old}:
        return original
    job.input_json = {**job.input_json, 'streaming_plan': current}
    return current


def dispatch_waiting(db,settings):
    ids=list(db.scalars(select(Job.id).where(Job.state==WAITING).order_by(Job.created_at,Job.id)))
    dispatched=[]
    for key in ids:
        lock_storage(db)
        job=db.scalar(select(Job).where(Job.id==key,Job.state==WAITING).with_for_update())
        if not job:db.commit();continue
        plan=(job.input_json or {}).get('streaming_plan') or {}
        if not plan.get('estimated_disk_bytes'):db.rollback();continue
        from app.services.wsi_streaming import worker_available
        if job.requested_device != "cuda" and not worker_available(db,job.kind,job.requested_device):db.commit();continue
        plan=refresh_waiting_plan(job,plan)
        snapshot=capacity(db,settings,plan,exclude_job=job.id,lock=True)
        if snapshot['can_start']:
            job.state='queued';job.phase='queued';dispatched.append(job.id)
        db.commit()
    return dispatched


async def resource_loop():
    while True:
        try:
            await asyncio.to_thread(resource_cycle)
        except asyncio.CancelledError:raise
        except Exception:log.exception('WSI storage maintenance failed; jobs remain waiting')
        await asyncio.sleep(10)


def resource_cycle():
    from app.services.job_cancellation import reconcile_cancellations
    try:
        with SessionLocal() as db:
            reconcile_cancellations(db)
    except Exception:
        log.exception("Analysis cancellation recovery failed; retrying next cycle")
    settings=get_settings()
    if not settings.wsi_streaming_enabled:
        return []
    try:
        with SessionLocal() as db:prune_completed_caches(db,settings)
    except Exception:log.exception('Completed cache cleanup failed; final results were retained')
    with SessionLocal() as db:return dispatch_waiting(db,settings)
