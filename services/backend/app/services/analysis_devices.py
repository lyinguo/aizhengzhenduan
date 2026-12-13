"""Route inference by live worker capabilities, independently of API host hardware."""
from datetime import timedelta
from sqlalchemy import select

from app.core.errors import AppError
from app.models.entities import Worker, utcnow

GPU_KINDS = {"tissue_semantic", "tumor_heatmap", "virtual_shg", "virtual_her2",
             "fine_tissue", "lung_segmentation"}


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


def gpu_routes(db):
    routes = set()
    for worker in db.scalars(select(Worker).where(
        Worker.device=="cuda", Worker.kind=="analysis", Worker.state=="ready",
        Worker.last_heartbeat_at>=utcnow()-timedelta(seconds=60))):
        caps = worker.capabilities_json or {}
        if not (caps.get("accelerator") or {}).get("checked") or caps.get("max_region_pixels"):
            continue
        for kind in GPU_KINDS.intersection(caps.get("kinds",[])):
            routes.add((kind,bool(caps.get("streaming_only"))))
    return routes


def choose_device(requested, kind, streaming, routes):
    if requested=="cpu":
        return "cpu"
    if (kind,streaming) in routes:
        return "cuda"
    if requested=="cuda":
        raise AppError("GPU_UNAVAILABLE","当前模型和识别范围没有在线 GPU 进程，请改用自动选择或 CPU",503)
    return "cpu"
