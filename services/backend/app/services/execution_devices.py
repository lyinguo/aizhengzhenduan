"""Device capability is checked against both runtime and current worker heartbeat."""
from datetime import timedelta
from sqlalchemy import select
from app.models.entities import Worker, utcnow


def runtime_supports(device):
    if device == "cpu":
        return True
    if device != "cuda":
        return False
    try:
        import torch
        return bool(torch.cuda.is_available())
    except ImportError:
        return False


def device_status(db, device):
    cutoff=utcnow()-timedelta(seconds=60)
    workers=list(db.scalars(select(Worker).where(Worker.device==device, Worker.state=="ready", Worker.last_heartbeat_at>=cutoff)))
    supported=runtime_supports(device)
    available=supported and (device=="cpu" or bool(workers))
    reason=None if available else ("当前运行环境不支持CUDA/ROCm" if not supported else "没有在线CUDA工作进程")
    return {"device":device,"available":available,"runtime_supported":supported,"workers":len(workers),"reason":reason}
