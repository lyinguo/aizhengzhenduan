"""任务结果的统一视图：摘要 + 叠加层清单 + 矢量产物。"""
from __future__ import annotations

import json
from copy import deepcopy
from app.services.job_cancellation import LEASE_GRACE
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


def progress_units(job: Job) -> tuple[int, int]:
    # Historical classifiers recorded scheduler batches; the published result
    # knows the exact number of partitions even for a partial last batch.
    if job.state == "succeeded" and job.kind in {"tissue_semantic", "tumor_heatmap"}:
        parts = (job.result_json or {}).get("partition_count")
        if type(parts) is int and parts > 0:
            return parts, parts
    if job.kind in {"virtual_shg", "virtual_her2", "lung_segmentation"}:
        inputs = getattr(job, "input_json", None) or {}
        plan = inputs.get("streaming_plan") or {}
        parts = plan.get("chunks")
        if type(parts) is int and parts > 0:
            # Whole slides and ROIs both end on a PNG counter, not the inference grid.
            if job.state == "succeeded":
                return parts, parts
            if job.phase == "compute" and job.total_units == parts * 1000:
                return (job.done_units or 0) // 1000, parts
    return job.done_units, job.total_units


def progress_fields(job: Job) -> dict:
    """Expose completed blocks but preserve smooth percentage updates within a block."""
    done, total = progress_units(job)
    fields = {"done_units": done, "total_units": total}
    if job.kind in {"virtual_shg", "virtual_her2", "lung_segmentation"}:
        inputs = job.input_json or {}
        parts = (inputs.get("streaming_plan") or {}).get("chunks")
        if parts and parts == total and (job.phase == "compute" or job.state == "succeeded"):
            requested = (inputs.get("params") or {}).get("partition_count")
            fields["progress_unit"] = "batch" if requested and requested != parts else "partition"
            if job.phase == "compute" and job.total_units != total:
                fields["progress_percent"] = min(100, 100 * (job.done_units or 0) // job.total_units)
    return fields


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
