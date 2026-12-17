"""任务结果的统一视图：摘要 + 叠加层清单 + 矢量产物。"""
from __future__ import annotations

import json
from bisect import bisect_right
from functools import lru_cache
from copy import deepcopy
from app.services.job_cancellation import LEASE_GRACE
from app.services.gpu_admission import queue_details
from app.services.classifier_provenance import annotate_summary
from pathlib import Path

from app.models.entities import Job, utcnow
from app.services.nuclear_area import nuclear_area_statistics


def algorithm_version(job: Job) -> str | None:
    actual=(job.result_json or {}).get("algorithm_version")
    if isinstance(actual,str) and actual.strip():
        return actual
    stored=job.algorithm_version
    app=(job.input_json or {}).get("app_version")
    return stored if stored and stored != app and stored != "1.0.0" else None


def analysis_error_message(job: Job) -> str | None:
    """Explain known failures without rewriting the job or its attempt history."""
    message = job.error_message
    if job.state != "failed" or not message:
        return message
    if job.kind == "nuclei_segmentation" and message == "GPU 细胞核分块失败 timed out":
        return "细胞核识别等待 GPU 分块响应超时。请先查看该切片是否已有后续成功结果。"
    if message.startswith("INTERNAL_ERROR:GDC公开切片服务暂不可用"):
        return "当时无法从 GDC 读取公开切片，分析中断。请查看后续结果或重新识别。"
    if job.error_code in {"NUCLEI_GPU_TIMEOUT", "NUCLEI_GPU_IO", "GDC_UNAVAILABLE"}:
        return message.removeprefix(job.error_code + ":")
    return message


@lru_cache(maxsize=16)
def _partition_ends(kind, width, height, step, count):
    """Last required row-major storage block for each user-drawn grid cell."""
    from app.services.analysis.partition_grid import regions, unit

    cols = (width + step - 1) // step
    boxes = regions(width, height, unit(kind, step), count)
    return tuple(sorted((bottom - 1) // step * cols + (right - 1) // step + 1
                        for _, _, right, bottom in boxes))


def progress_fields(job: Job) -> dict:
    """Keep inference counts stable. Only the percentage follows the current stage."""
    done, total = job.done_units or 0, job.total_units or 0
    raw = {"done_units": done, "total_units": total}
    params = (getattr(job, "input_json", None) or {}).get("params") or {}
    if params.get("partition_mode") == "direct-input-v1" or params.get("shg_direct"):
        n = params.get("partition_count")
        if type(n) is int and n > 0:
            finished = job.state == "succeeded" or job.phase in ("assemble", "pyramid")
            completed = n if finished else min(n,done) if job.phase == "compute" and total == n else 0
            return {"done_units": completed, "total_units": n, "progress_unit": "partition"}
    if job.state == "succeeded" and job.kind in {"tissue_semantic", "tumor_heatmap"}:
        parts = (job.result_json or {}).get("partition_count")
        if type(parts) is int and parts > 0:
            return {"done_units": parts, "total_units": parts}
    if job.kind not in {"virtual_shg", "virtual_her2", "lung_segmentation"}:
        return raw

    inputs = getattr(job, "input_json", None) or {}
    plan = inputs.get("streaming_plan") or {}
    chunks = plan.get("chunks")
    if type(chunks) is not int or chunks <= 0:
        return raw
    requested = (inputs.get("params") or {}).get("partition_count")
    parts = requested if type(requested) is int and requested > 0 else chunks
    unit = "partition"
    # seal() verifies all blocks before any assembly or pyramid work starts.
    if job.state == "succeeded" or job.phase in {"assemble", "pyramid"}:
        completed = parts
    elif job.phase == "compute" and plan.get("inference_mode") == "shg-direct-v1":
        completed = min(done, parts)
    elif job.phase == "compute" and total in (chunks, chunks * 1000):
        completed = done // (total // chunks)
        if parts != chunks:
            width, height, step = (plan.get(k) for k in ("width", "height", "chunk_size"))
            if all(type(n) is int and n > 0 for n in (width, height, step)):
                ends = _partition_ends(job.kind, width, height, step, parts)
                completed = bisect_right(ends, completed)
            else:
                # Legacy jobs without geometry can only report storage batches.
                parts, unit = chunks, "batch"
    else:
        # A failed or canceled attempt may have lost its phase. Do not guess
        # how many partitions its last PNG or sub-block counter represents.
        return {"done_units": 0, "total_units": 0}
    fields = {"done_units": completed, "total_units": parts, "progress_unit": unit}
    if job.state != "succeeded" and total:
        fields["progress_percent"] = min(100, 100 * done // total)
    return fields


def progress_units(job: Job) -> tuple[int, int]:
    fields = progress_fields(job)
    return fields["done_units"], fields["total_units"]


def job_brief(job: Job) -> dict:
    return {
        "id": job.id,
        "project_id": job.project_id,
        "slide_id": job.slide_id,
        "kind": job.kind,
        "state": job.state,
        # Keep the persisted state intact. Allow for brief heartbeat delays
        # before offering a separate retry of a stranded worker's job.
        "lease_expired": bool(job.state in {"running", "cancel_requested"}
                              and job.lease_until and job.lease_until + LEASE_GRACE <= utcnow()),
        "phase": job.phase,
        "attempt": job.attempt,
        **queue_details(job),
        **progress_fields(job),
        "requested_device": job.requested_device,
        "actual_device": job.actual_device_json,
        "algorithm_version": algorithm_version(job),
        "application_version": (job.input_json or {}).get("app_version"),
        "model_version_id": job.model_version_id,
        "input": job.input_json,
        "error_code": job.error_code,
        "error_message": analysis_error_message(job),
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
    }


def job_result(job: Job, db=None) -> dict:
    manifest: dict = {}
    if job.artifact_dir:
        path = Path(job.artifact_dir) / "manifest.json"
        if path.exists():
            manifest = json.loads(path.read_text(encoding="utf-8"))
    summary = deepcopy(job.result_json or {})
    if job.kind == "nuclei_segmentation" and not summary.get("tiling"):
        vector = read_vector(job)
        if vector is not None:
            summary.update(nuclear_area_statistics(vector.get("instances", []), vector.get("types", [])))
    return {
        "job_id": job.id,
        "model_version_id": job.model_version_id,
        "kind": job.kind,
        "state": job.state,
        "algorithm_version": algorithm_version(job),
        "application_version": (job.input_json or {}).get("app_version"),
        "device": job.actual_device_json,
        "summary": annotate_summary(db,job,summary) if db is not None else summary,
        "overlay": manifest.get("overlay"),
        "vector": manifest.get("vector"),
        "coordinate_space": manifest.get("coordinate_space", "level0_px"),
        "artifact_dir": job.artifact_dir,
    }


def read_vector(job: Job) -> dict | None:
    if not job.artifact_dir:
        return None
    manifest_path = Path(job.artifact_dir) / "manifest.json"
    if not manifest_path.exists():
        return None
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    vector_name = manifest.get("vector")
    if not vector_name:
        return None
    vector_path = Path(job.artifact_dir) / vector_name
    if not vector_path.exists():
        return None
    return json.loads(vector_path.read_text(encoding="utf-8"))
