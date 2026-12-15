"""Route inference by live worker capabilities, independently of API host hardware."""
from datetime import timedelta
from pathlib import Path
from sqlalchemy import select

from app.core.errors import AppError
from app.models.entities import Worker, utcnow

GPU_KINDS = {"tissue_semantic", "tumor_heatmap", "virtual_shg", "virtual_her2",
             "fine_tissue", "lung_segmentation", "tissue_mask", "nuclei_segmentation",
             "patch_index", "similar_patches"}
STREAM_KINDS = {"lung_segmentation", "fine_tissue", "virtual_her2", "virtual_shg", "nuclei_segmentation"}


def probe():
    """Don't advertise a GPU until the worker can run a real device kernel."""
    import torch
    if not torch.cuda.is_available():
        raise RuntimeError("GPU runtime not available")
    with torch.inference_mode():
        x = torch.ones((16,16),device="cuda")
        if (x @ x)[0,0].item() != 16:
            raise RuntimeError("GPU device self-test failed")
    return {"type":"cuda", "backend":"rocm" if torch.version.hip else "cuda",
            "name":torch.cuda.get_device_name(0), "checked":True}


def live_analysis_gpus(db):
    """Use checked worker heartbeats, independent of the API container's hardware."""
    for worker in db.scalars(select(Worker).where(
        Worker.device=="cuda", Worker.kind=="analysis", Worker.state=="ready",
        Worker.last_heartbeat_at>=utcnow()-timedelta(seconds=60))):
        caps = worker.capabilities_json or {}
        if not (caps.get("accelerator") or {}).get("checked") or caps.get("max_region_pixels"):
            continue
        if GPU_KINDS.intersection(caps.get("kinds", [])):
            yield worker


def gpu_routes(db):
    routes = set()
    for worker in live_analysis_gpus(db):
        caps = worker.capabilities_json
        for kind in GPU_KINDS.intersection(caps.get("kinds",[])):
            routes.add((kind,bool(caps.get("streaming_only"))))
            if caps.get("mixed_scopes") and kind in STREAM_KINDS:
                routes.add((kind, True))
    return routes


def choose_device(kind, streaming):
    # Requested devices in older clients are hints only. Worker liveness
    # controls scheduling, never the device persisted on a job.
    if kind not in GPU_KINDS or (streaming and kind not in STREAM_KINDS):
        raise AppError("UNSUPPORTED_GPU_TASK", "任务或识别范围不支持 GPU", 422)
    return "cuda"


def gpu_ready():
    """One serial worker per GPU. Also respect pressure from other processes."""
    import torch
    free, total = torch.cuda.mem_get_info()
    floor = min(4 * 1024**3, total // 2)
    if free < floor:
        torch.cuda.empty_cache()
        free, _ = torch.cuda.mem_get_info()
        if free < floor:
            return False
    nodes = list(Path("/dev/dri").glob("renderD*"))
    if len(nodes) == 1:
        busy = Path("/sys/class/drm") / nodes[0].name / "device/gpu_busy_percent"
        if busy.is_file() and int(busy.read_text().strip()) >= 95:
            return False
    return True
