"""Native-resolution stain planning; bounded-memory execution uses a separate queue."""
import math
import shutil
from datetime import timedelta
from sqlalchemy import select
from app.core.errors import AppError
from app.models.entities import Worker, Job, utcnow

KINDS={'virtual_shg','virtual_her2','fine_tissue'}


def worker_available(db,kind,device='cpu'):
    workers=db.scalars(select(Worker).where(Worker.device==device,Worker.state=='ready',Worker.last_heartbeat_at>=utcnow()-timedelta(seconds=90)))
    return any((w.capabilities_json or {}).get('streaming_only') and kind in (w.capabilities_json or {}).get('kinds',[]) for w in workers)


def plan(kind,width,height,patch_size=None):
    if kind=='fine_tissue':
        size=patch_size or 224
        cols,rows=math.ceil(width/size),math.ceil(height/size)
        block=max(1,min(8,4096//size))
        return {'schema_version':1,'kind':kind,'width':width,'height':height,'source_level':0,'downsample':size,
                'patch_size':size,'grid_width':cols,'grid_height':rows,'total_patches':cols*rows,
                'block_cells':block,'chunks':math.ceil(cols/block)*math.ceil(rows/block),
                'estimated_disk_bytes':math.ceil(width*height*3.2)+512*1024**2+cols*rows*20,
                'mode':'native-streaming-v1','skips_background':False,'output_type':'classification_grid'}
    chunk=2032 if kind=='virtual_shg' else 1024
    return {'schema_version':1,'kind':kind,'width':width,'height':height,'source_level':0,'downsample':1,
            'output_pixels':width*height,'chunk_size':chunk,'chunks':math.ceil(width/chunk)*math.ceil(height/chunk),
            # Raw cache + BigTIFF + RGB pyramid + TIFF/PNG overhead; no optimistic compression ratio.
            'estimated_disk_bytes':width*height*(16 if kind=='virtual_shg' else 14)+2*1024**3,
            'mode':'native-streaming-v1','skips_background':False}


def preflight(db,settings,kind,width,height,device='cpu',exclude_job=None,patch_size=None):
    if not settings.wsi_streaming_enabled or kind not in KINDS or not worker_available(db,kind,device):
        raise AppError('WSI_WORKER_UNAVAILABLE','整片分块工作进程尚未就绪，请稍后重试；没有截取局部代替整片。',503)
    if width*height>settings.wsi_streaming_max_pixels:
        raise AppError('WSI_TOO_LARGE','切片超过已配置的整片处理容量',422)
    output=plan(kind,width,height,patch_size)
    if kind=='fine_tissue' and output['total_patches']>settings.fine_tissue_max_grid_cells:
        raise AppError('WSI_GRID_CAPACITY','整片分类图块数量超过当前处理容量',422,{'requested_cells':output['total_patches'],'max_grid_cells':settings.fine_tissue_max_grid_cells})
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
