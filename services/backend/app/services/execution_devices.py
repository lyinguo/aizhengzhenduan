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


def training_device_status(db, device):
    """Only a dedicated consumer with a current heartbeat can drain a GPU training queue."""
    from app.services import training_queue
    cutoff = utcnow() - timedelta(seconds=60)
    rows = db.scalars(select(Worker).where(
        Worker.device == device, Worker.kind == 'training', Worker.state == 'ready',
        Worker.last_heartbeat_at >= cutoff))
    count = 0
    for worker in rows:
        caps = worker.capabilities_json or {}
        if not caps.get('training'):
            continue
        accelerator = caps.get('accelerator') or {}
        if device == 'cuda' and not (accelerator.get('checked') and accelerator.get('type') == 'cuda'):
            continue
        count += 1
    # Without Redis the original CPU worker can also claim training directly.
    available = count > 0 or (device == 'cpu' and not training_queue.enabled())
    reason = 'GPU 训练进程未就绪' if device == 'cuda' else 'CPU 训练进程未就绪'
    return {'device': device, 'available': available, 'workers': count,
            'runtime_supported': available, 'reason': None if available else reason}


def device_status(db, device):
    cutoff=utcnow()-timedelta(seconds=60)
    workers=list(db.scalars(select(Worker).where(Worker.device==device, Worker.state=="ready", Worker.last_heartbeat_at>=cutoff)))
    supported=runtime_supports(device)
    available=supported and (device=="cpu" or bool(workers))
    reason=None if available else ("当前运行环境不支持CUDA/ROCm" if not supported else "没有在线CUDA工作进程")
    return {"device":device,"available":available,"runtime_supported":supported,"workers":len(workers),"reason":reason}
