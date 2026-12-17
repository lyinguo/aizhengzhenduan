"""Retire one viewer result. Keep the job, attempts, input slide and model history."""
import logging
import os
import shutil
import stat
from pathlib import Path
from uuid import UUID

from sqlalchemy import delete, select

from app.core.config import get_settings
from app.core.deps import record_audit
from app.core.errors import AppError
from app.models.entities import AnalysisReport, ArtifactSet, Job, SiteSetting
from app.services import portal_demo
from app.services.analysis_reuse import VIEWER_TASKS

log = logging.getLogger(__name__)
PENDING = "result_deleting"
REMOVED = "result_deleted"


def checked_root(job):
    # No client paths, manifest paths, model paths or checkpoint paths are followed.
    settings = get_settings()
    root = settings.results_path.absolute()
    try:
        if str(UUID(job.id)) != job.id:
            raise ValueError()
    except ValueError:
        raise AppError("UNSAFE_RESULT", "结果编号异常，无法删除", 409)
    path = root / job.id
    published = path / "published"
    protected = [settings.models_path, settings.datasets_path, settings.slides_path, settings.uploads_path]
    if (root.resolve() != root or published.resolve() != published
            or job.artifact_dir != str(published)
            or any(p.resolve().is_relative_to(path) or path.is_relative_to(p.resolve()) for p in protected)):
        raise AppError("UNSAFE_RESULT", "结果目录异常，无法删除", 409)
    return path


def inspect_tree(path, pending=False):
    if pending and not path.exists():
        return 0
    if not path.is_dir() or (not pending and not (path / "published").is_dir()):
        raise AppError("RESULT_MISSING", "结果目录不存在，请刷新列表", 409)
    allowed = {"published", "stream-cache", "fine-cache", "storage-cleanup.json"}
    device = path.parent.stat().st_dev
    total = 0
    # Streaming models hard-link the raw prediction from cache to published.
    # Count the inode once and require all its links to be inside this job.
    links = {}
    stack = [path]
    while stack:
        folder = stack.pop()
        if folder.is_symlink() or os.path.ismount(folder) or folder.stat().st_dev != device:
            raise AppError("UNSAFE_RESULT", "结果目录含外部挂载，无法删除", 409)
        total += getattr(folder.stat(), "st_blocks", 0) * 512
        with os.scandir(folder) as entries:
            for entry in entries:
                if folder == path and entry.name not in allowed:
                    raise AppError("UNSAFE_RESULT", "结果目录含其他文件，无法删除", 409)
                info = os.stat(entry.path, follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    stack.append(Path(entry.path))
                elif stat.S_ISREG(info.st_mode) and info.st_dev == device:
                    if info.st_nlink > 1:
                        if info.st_ino in links:
                            links[info.st_ino] -= 1
                            continue
                        links[info.st_ino] = info.st_nlink - 1
                    total += info.st_blocks * 512 if hasattr(info, "st_blocks") else info.st_size
                else:
                    raise AppError("UNSAFE_RESULT", "结果目录含链接或特殊文件，无法删除", 409)
    if any(links.values()):
        raise AppError("UNSAFE_RESULT", "结果文件与外部目录共享，无法删除", 409)
    return total


def blocker(db, job):
    # Creators of dependencies take a shared lock on the source first.
    # Never lock other jobs here: simultaneous deletions may target the same slide.
    read = db.scalars
    demo = read(select(SiteSetting.value_json).where(SiteSetting.key == portal_demo.KEY)).first()
    if job.id in ((demo or {}).get("jobs") or {}).values():
        return "门户正在展示此结果，请先更换演示结果"
    reports = read(select(AnalysisReport.job_ids_json).where(AnalysisReport.slide_id == job.slide_id))
    if any(job.id in (ids or []) for ids in reports):
        return "报告正在引用此结果，已保护"
    inputs = read(select(Job.input_json).where(Job.slide_id == job.slide_id,
        Job.state.in_(("waiting_resources", "queued", "running", "cancel_requested"))))
    if any((data or {}).get("stain_source_id") == job.id for data in inputs):
        return "其他任务正在使用此结果，请等待任务结束"
    records = list(db.scalars(select(ArtifactSet).where(ArtifactSet.job_id == job.id)))
    if (len(records) != 1 or records[0].attempt != job.attempt
            or records[0].root_dir != job.artifact_dir):
        return "结果登记不完整，已保护"
    return None


def storage_info(db, job):
    if job.kind not in VIEWER_TASKS or job.state != "succeeded":
        raise AppError("RESULT_NOT_AVAILABLE", "仅可管理已完成的阅片结果", 409)
    return {"bytes": inspect_tree(checked_root(job)), "blocked": blocker(db, job)}


def remove(db, job, user_id):
    if job.kind not in VIEWER_TASKS or job.state not in ("succeeded", PENDING, REMOVED):
        raise AppError("RESULT_NOT_AVAILABLE", "仅可删除已完成的阅片结果", 409)
    if job.state == REMOVED:
        return {"deleted": True, "bytes": 0, "already_deleted": True}
    job_id = job.id
    try:
        if job.state == "succeeded":
            reason = blocker(db, job)
            if reason:
                raise AppError("RESULT_IN_USE", reason, 409)
            path = checked_root(job)
            inspect_tree(path)
            # A committed tombstone prevents reads and reuse even after a crash.
            # Only this result is locked during the subsequent physical removal.
            job.state = PENDING
            record_audit(db, actor_id=user_id, action="job.result.remove_requested",
                         project_id=job.project_id, resource_type="job", resource_id=job_id)
            db.commit()
        job = db.scalar(select(Job).where(Job.id == job_id).with_for_update()
                        .execution_options(populate_existing=True))
        if job.state == REMOVED:
            return {"deleted": True, "bytes": 0, "already_deleted": True}
        if job.state != PENDING:
            raise AppError("RESULT_CHANGED", "结果状态已变化，请刷新", 409)
        path = checked_root(job)
        size = inspect_tree(path, pending=True)
        if path.exists():
            shutil.rmtree(path)
        db.execute(delete(ArtifactSet).where(ArtifactSet.job_id == job_id))
        job.state = REMOVED
        job.artifact_dir = None
        job.result_json = None
        record_audit(db, actor_id=user_id, action="job.result.deleted", project_id=job.project_id,
                     resource_type="job", resource_id=job_id, detail={"bytes":size, "kind":job.kind})
        db.commit()
        return {"deleted": True, "bytes": size, "already_deleted": False}
    except OSError as exc:
        db.rollback()
        log.exception("Failed removing result %s", job_id)
        raise AppError("RESULT_IO", "磁盘清理未完成，请到任务中心重试", 503) from exc
