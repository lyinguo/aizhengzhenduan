"""Reuse immutable, published viewer results before allocating a GPU or disk space."""
import hashlib
import json
from pathlib import Path

from sqlalchemy import select

from app.models.entities import ArtifactSet, Job
from app.services.model_releases import installed_options


VIEWER_TASKS = {"virtual_her2", "virtual_shg", "nuclei_segmentation", "tumor_heatmap", "tissue_semantic",
                "fine_tissue", "lung_segmentation"}


def _signature(inputs):
    params = dict(inputs.get("params") or {})
    params.setdefault("model_environment", "production")
    # The resolved plan determines execution, not whether an optional flag was omitted.
    params.pop("whole_slide_streaming", None)
    plan = dict(inputs.get("streaming_plan") or {})
    plan.pop("estimated_disk_bytes", None)
    return (inputs.get("slide"), inputs.get("scope"), inputs.get("roi"), params,
            inputs.get("app_version"), plan)


def _available(job, artifacts):
    """Check the publication record and entry files without scanning the whole pyramid."""
    if not job.artifact_dir or job.artifact_dir != artifacts.root_dir or not artifacts.manifest_sha256:
        return False
    root = Path(job.artifact_dir)
    try:
        raw = (root / "manifest.json").read_bytes()
        if hashlib.sha256(raw).hexdigest() != artifacts.manifest_sha256:
            return False
        manifest = json.loads(raw)
        if not isinstance(manifest, dict) or not (root / "summary.json").is_file():
            return False
        if job.kind == "nuclei_segmentation":
            if not manifest.get("vector"):
                return False
            if job.result_json.get("tiling") and not (root / "blocks").is_dir():
                return False
        elif not manifest.get("overlay") or not (root / "overlay/0/0_0.png").is_file():
            return False
        for key in ("vector", "image", "raw_prediction"):
            name = manifest.get(key)
            if name and (not isinstance(name, str) or Path(name).name != name
                         or not (root / name).is_file() or not (root / name).stat().st_size):
                return False
        return True
    except (OSError, ValueError):
        return False


def reusable_job(db, project_id, slide_id, kind, version_id, inputs):
    if kind not in VIEWER_TASKS:
        return None
    digest = (inputs.get("model_release") or {}).get("weights_sha256")
    if not digest:
        # Default presets may only receive their registry ID at publication.
        choices = [item for item in installed_options(db, kind)
                   if not version_id or item["model_version_id"] == version_id]
        if len(choices) != 1:
            return None
        version_id, digest = choices[0]["model_version_id"], choices[0]["weights_sha256"]
    if not version_id or not digest:
        return None
    signature = _signature(inputs)
    stmt = (select(Job, ArtifactSet)
            .join(ArtifactSet, (ArtifactSet.job_id == Job.id) & (ArtifactSet.attempt == Job.attempt))
            .where(Job.project_id == project_id, Job.slide_id == slide_id, Job.kind == kind,
                   Job.model_version_id == version_id, Job.state == "succeeded",
                   Job.requested_device == "cuda")
            .order_by(Job.finished_at.desc(), Job.id.desc()))
    for job, artifacts in db.execute(stmt.execution_options(yield_per=32)):
        model = (job.result_json or {}).get("model")
        if not isinstance(model, dict) or model.get("weights_sha256") != digest:
            continue
        if _signature(job.input_json or {}) == signature and _available(job, artifacts):
            return job
    return None
