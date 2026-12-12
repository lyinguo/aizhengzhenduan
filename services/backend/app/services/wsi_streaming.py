"""Native-resolution stain planning; bounded-memory execution uses a separate queue."""
import math
import shutil
from datetime import timedelta
from sqlalchemy import select
from app.core.errors import AppError
from app.models.entities import Worker, Job, utcnow

KINDS={'virtual_shg','virtual_her2'}


def worker_available(db,kind,device='cpu'):
    workers=db.scalars(select(Worker).where(Worker.device==device,Worker.state=='ready',Worker.last_heartbeat_at>=utcnow()-timedelta(seconds=90)))
    return any((w.capabilities_json or {}).get('streaming_only') and kind in (w.capabilities_json or {}).get('kinds',[]) for w in workers)


def plan(kind,width,height):
    chunk=2032 if kind=='virtual_shg' else 1024
    return {'schema_version':1,'kind':kind,'width':width,'height':height,'source_level':0,'downsample':1,
            'output_pixels':width*height,'chunk_size':chunk,'chunks':math.ceil(width/chunk)*math.ceil(height/chunk),
            # Raw cache + BigTIFF + RGB pyramid + TIFF/PNG overhead; no optimistic compression ratio.
            'estimated_disk_bytes':width*height*(16 if kind=='virtual_shg' else 14)+2*1024**3,
            'mode':'native-streaming-v1','skips_background':False}


def preflight(db,settings,kind,width,height,device='cpu',exclude_job=None):
    if not settings.wsi_streaming_enabled or kind not in KINDS or not worker_available(db,kind,device):
        raise AppError('WSI_WORKER_UNAVAILABLE','整片分块工作进程尚未就绪，请稍后重试；没有截取局部代替整片。',503)
    if width*height>settings.wsi_streaming_max_pixels:
        raise AppError('WSI_TOO_LARGE','切片超过已配置的整片处理容量',422)
    output=plan(kind,width,height)
    reserved=0
    for job in db.scalars(select(Job).where(Job.state.in_(['queued','running','cancel_requested']))):
        if job.id==exclude_job:continue
        current=(job.input_json or {}).get('streaming_plan') or {}
        if current:reserved+=int(current['estimated_disk_bytes'])
    free=shutil.disk_usage(settings.results_path).free
    if free-reserved<output['estimated_disk_bytes']+settings.wsi_streaming_disk_reserve_bytes:
        raise AppError('WSI_DISK_CAPACITY','整片输出所需磁盘不足，请释放空间或等待当前整片任务完成。',409,
                       {'estimated_bytes':output['estimated_disk_bytes'],'available_bytes':max(0,free-reserved),'reserved_bytes':reserved})
    return output
