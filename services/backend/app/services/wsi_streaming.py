"""Native-resolution stain planning; bounded-memory execution uses a separate queue."""
import math
import shutil
from datetime import timedelta
from sqlalchemy import select
from app.core.errors import AppError
from app.models.entities import Worker, Job, utcnow

KINDS={'lung_segmentation','virtual_shg','virtual_her2','fine_tissue','nuclei_segmentation'}


def worker_available(db,kind,device='cpu'):
    workers=db.scalars(select(Worker).where(Worker.device==device,Worker.state=='ready',Worker.last_heartbeat_at>=utcnow()-timedelta(seconds=90)))
    return any(((w.capabilities_json or {}).get('streaming_only') or (w.capabilities_json or {}).get('mixed_scopes')) and kind in (w.capabilities_json or {}).get('kinds',[]) for w in workers)


def stain_budget(kind, width, height, chunk, *, legacy=False):
    """One padded DEFLATE payload shared by checkpoints and the final BigTIFF.

    The bound assumes no compressibility. Keep per-block index overhead, PNG
    allocation, scratch space and the independent configured free-space floor.
    legacy is used only to identify plans and checkpoints from the two-copy writer.
    """
    shg = kind == 'virtual_shg'
    blocks = math.ceil(width / chunk) * math.ceil(height / chunk)
    channels = 1 if shg or kind == 'lung_segmentation' else 3
    block_bytes = chunk * chunk * (4 if shg else channels)
    # Conservative zlib bound including padding for edge tiles.
    encoded = blocks * (math.ceil(block_bytes * 1.01) + 16384)
    pyramid = 0
    w, h = width, height
    while True:
        cols, rows = math.ceil(w / 254), math.ceil(h / 254)
        pixels = (w * channels + cols) * h
        pyramid += math.ceil(pixels * 1.01) + cols * rows * 8192
        if w == h == 1:
            break
        w, h = (w + 1) // 2, (h + 1) // 2
    return (2 if legacy else 1) * encoded + pyramid + 512 * 1024**2


def lung_options(kind, whole_slide, params):
    """The browser sends only tiling preferences. Geometry and scale are server-owned."""
    keys = {"lung_tile_size", "lung_adaptive"}
    if not keys.intersection(params):
        return {}
    if kind != "lung_segmentation" or not whole_slide:
        raise AppError("INVALID_PARAMETER", "分片参数仅适用于肺腺癌整片分割", 422)
    step = params.get("lung_tile_size", 2032)
    adaptive = params.get("lung_adaptive", False)
    if type(step) is not int or not 512 <= step <= 3072 or step % 16:
        raise AppError("INVALID_PARAMETER", "分片边长须在 512 到 3072 像素之间，且为 16 的倍数", 422)
    if type(adaptive) is not bool:
        raise AppError("INVALID_PARAMETER", "动态特征下采样开关必须为布尔值", 422)
    # Preserve old native request signatures and existing completed results.
    return {**({"lung_tile_size": step} if step != 2032 else {}),
            **({"lung_adaptive": True} if adaptive else {})}


SHG_SCALES = (1, 2, 4, 8, 16, 32, 64, 128)


def shg_scale(kind, whole_slide, params):
    if "shg_downsample" not in params:
        return 1
    scale = params["shg_downsample"]
    if (kind != "virtual_shg" or not whole_slide or type(scale) is not int
            or scale not in SHG_SCALES):
        raise AppError("INVALID_PARAMETER", "SHG 下采样仅适用于整片，倍率须为 1 至 128 的 2 的整数次幂", 422)
    return scale


def direct_shg_plan(width, height, count, scale=None):
    return direct_stain_plan("virtual_shg", width, height, count, scale)


def direct_stain_plan(kind, width, height, count, scale=None):
    """One full forward per rectangle. TIFF tile count only determines storage."""
    from app.services.analysis.partition_grid import limits
    from app.services.analysis.semantic_grid import partitions
    if kind not in ("virtual_shg", "virtual_her2"):
        raise AppError("INVALID_PARAMETER", "不支持此染色模型", 422)
    shg = kind == "virtual_shg"
    step, unit = (2032, 254) if shg else (1024, 256)
    if type(count) is not int or not 1 <= count <= limits(width, height, step, unit)[1]:
        raise AppError("INVALID_PARAMETER", "染色分片数量超出切片范围", 422)
    for factor in SHG_SCALES:
        w,h = math.ceil(width/factor),math.ceil(height/factor)
        recommended, maximum = limits(w,h,step,unit)
        if count > maximum:
            break
        if scale and factor != scale:
            continue
        if count < recommended:
            continue
        if count != recommended and any(max(bw,bh)>step for _,_,bw,bh in partitions(w,h,count)):
            continue
        p = plan(kind,w,h)
        if factor > 1:
            p.update(downsample=factor, source_width=width, source_height=height,
                     mode="scaled-shg-v1" if shg else "scaled-her2-v1", source_level=None)
        p.update(inference_mode="shg-direct-v1" if shg else "her2-direct-v1", partition_count=count)
        # Only predictions crossing a TIFF boundary need temporary storage.
        # Tiles are written in row order, so at most three tile rows are live.
        if recommended > 1 and recommended != count:
            p['estimated_disk_bytes'] += (4 if shg else 3)*w*min(h,3*step) + count*8192
        return p
    raise AppError("INVALID_PARAMETER", "当前分片无法整块送入模型，请增加片数或选择更大的下采样倍率", 422)


def plan(kind,width,height,patch_size=None,*,lung_params=None,shg_downsample=1,shg_count=None):
    if shg_count is not None:
        if kind != 'virtual_shg':
            raise AppError('INVALID_PARAMETER','分片整块推理仅适用于 SHG',422)
        return direct_shg_plan(width,height,shg_count,shg_downsample)
    if shg_downsample != 1:
        scale = shg_scale(kind, True, {"shg_downsample": shg_downsample})
        # All storage and inference coordinates below this point are output pixels.
        output = plan(kind, math.ceil(width / scale), math.ceil(height / scale))
        output.update(downsample=scale, source_width=width, source_height=height,
                      mode="scaled-shg-v1", source_level=None)
        return output
    if kind == 'nuclei_segmentation':
        # Gzipped vector blocks and a sparse viewport index, no dense WSI output.
        return dict(schema_version=1,kind=kind,width=width,height=height,source_level=0,
                    mode='native-streaming-v1',output_type='nucleus_vectors',
                    estimated_disk_bytes=width*height*2+1024**3,skips_background=False)
    if kind=='fine_tissue':
        size=patch_size or 224
        cols,rows=math.ceil(width/size),math.ceil(height/size)
        block=max(1,min(8,4096//size))
        return {'schema_version':1,'kind':kind,'width':width,'height':height,'source_level':0,'downsample':size,
                'patch_size':size,'grid_width':cols,'grid_height':rows,'total_patches':cols*rows,
                'block_cells':block,'chunks':math.ceil(cols/block)*math.ceil(rows/block),
                'estimated_disk_bytes':math.ceil(width*height*3.2)+512*1024**2+cols*rows*20,
                'mode':'native-streaming-v1','skips_background':False,'output_type':'classification_grid'}
    chunk=2032 if kind in {'virtual_shg','lung_segmentation'} else 1024
    extra = {}
    if lung_params:
        options = lung_options(kind, True, lung_params)
        chunk = options.get("lung_tile_size", chunk)
        if options.get("lung_adaptive"):
            # One global stride per slide, including partial edge chunks.
            span = min(width, height, chunk)
            scale = 4 if span >= 1536 else 2 if span >= 512 else 1
            extra = dict(feature_downsample=scale, feature_mode="adaptive-stem-v1",
                         inference_window=128 * scale, inference_stride=96 * scale)
    return {'schema_version':1,'kind':kind,'width':width,'height':height,'source_level':0,'downsample':1,
            'output_pixels':width*height,'chunk_size':chunk,'chunks':math.ceil(width/chunk)*math.ceil(height/chunk),
            'estimated_disk_bytes':stain_budget(kind,width,height,chunk), **extra,
            'mode':'native-streaming-v1','skips_background':False}


def preflight(db,settings,kind,width,height,device='cpu',exclude_job=None,patch_size=None,allow_wait=False,lung_params=None,overview=None,shg_downsample=1,shg_count=None):
    if not settings.wsi_streaming_enabled or kind not in KINDS or (not (allow_wait and device == "cuda") and not worker_available(db,kind,device)):
        raise AppError('WSI_WORKER_UNAVAILABLE','整片分块工作进程尚未就绪，请稍后重试；没有截取局部代替整片。',503)
    if width*height>settings.wsi_streaming_max_pixels:
        raise AppError('WSI_TOO_LARGE','切片超过已配置的整片处理容量',422)
    output=dict(overview) if overview else plan(kind,width,height,patch_size,lung_params=lung_params,shg_downsample=shg_downsample,shg_count=shg_count)
    if not overview and kind=='fine_tissue' and output['total_patches']>settings.fine_tissue_max_grid_cells:
        raise AppError('WSI_GRID_CAPACITY','整片分类图块数量超过当前处理容量',422,{'requested_cells':output['total_patches'],'max_grid_cells':settings.fine_tissue_max_grid_cells})
    from app.services.wsi_storage import capacity,WAITING
    snapshot=capacity(db,settings,output,exclude_job=exclude_job,lock=True)
    waiting=allow_wait and snapshot['fits_without_other_jobs'] and bool(snapshot['blockers'])
    if not snapshot['can_start'] and not waiting:
        gib=lambda value:f'{value/1024**3:.1f}'
        missing = math.ceil(snapshot['shortfall_bytes'] * 10 / 1024**3) / 10
        message=(f"整片磁盘空间不足：当前空闲 {gib(snapshot['free_bytes'])} GiB，本任务预计需要 {gib(snapshot['requested_bytes'])} GiB，"
                 f"其他任务尚需预留 {gib(snapshot['reserved_remaining_bytes'])} GiB，安全保留 {gib(snapshot['safety_reserve_bytes'])} GiB。"
                 f"扣除保留和预留后还差约 {missing:.1f} GiB，未启动新任务。")
        raise AppError('WSI_DISK_CAPACITY',message,409,{k:v for k,v in snapshot.items() if k!='blockers'})
    if allow_wait:
        # Ephemeral admission data must not enter the immutable input/hash.
        output['_admission_state']='queued' if snapshot['can_start'] else WAITING
        output['_capacity']=snapshot
    return output
