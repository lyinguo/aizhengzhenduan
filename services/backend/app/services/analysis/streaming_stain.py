"""Real native WSI inference, durable chunks, BigTIFF and bounded lossless display pyramid.

No overview inference, synthetic output, tissue skipping or whole-WSI numpy allocation.
SHG reads a globally stride-aligned halo so chunk seams preserve the original blend.
"""
import hashlib
import json
import math
import time
import shutil
import zlib
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image
import tifffile
import zarr
from app.core.config import get_settings
from app.services.analysis.base import AnalysisResult,write_json
from app.services.intensity import intensity_statistics
from app.services.slide_io import get_reader,dzi_max_level
from app.services.wsi_streaming import plan


def digest(path):
    value=hashlib.sha256()
    with path.open('rb') as stream:
        for data in iter(lambda:stream.read(1024*1024),b''):value.update(data)
    return value.hexdigest()


def check_cancel(ctx):
    if ctx.cancelled():raise RuntimeError('CANCELLED')


def shg_core(reader,model,x,y,w,h,width,height,device,cancelled,progress=None):
    from app.services.analysis.shg import predict
    # Global window origins are multiples of 96. A 128px window intersects
    # [x, x+w) iff its origin is strictly greater than x-128 and below x+w.
    left = max(0, ((x - 128) // 96 + 1) * 96)
    top = max(0, ((y - 128) // 96 + 1) * 96)
    right = min(width, ((x + w - 1) // 96) * 96 + 128)
    bottom = min(height, ((y + h - 1) // 96) * 96 + 128)
    rgb = reader.read_region(left, top, right-left, bottom-top, 0)[..., :3]
    output = predict(model, rgb, device, progress, cancelled, extent=(y+h-top, x+w-left))
    return output[y-top:, x-left:]


def ensure_space(ctx, needed):
    if shutil.disk_usage(ctx.artifact_dir).free < get_settings().wsi_streaming_disk_reserve_bytes + needed:
        raise RuntimeError('WSI_DISK_CAPACITY: 可用磁盘低于保留空间，已停止整片任务；未发布不完整结果')


def save_chunk(path, output, step):
    """Stream edge-padded strips to disk without a padded tile or compressed copy in RAM."""
    h, w = output.shape[:2]
    temporary = path.with_suffix('.tmp')
    checksum = hashlib.sha256()
    encoder = zlib.compressobj(level=1)
    with temporary.open('wb') as stream:
        for y in range(0, step, 64):
            rows = min(64, step-y)
            strip = output[min(y, h-1):y+rows]
            if strip.shape[0] != rows or w != step:
                pad = ((0, rows-strip.shape[0]), (0, step-w)) + (((0, 0),) if strip.ndim == 3 else ())
                strip = np.pad(strip, pad, mode='edge')
            data = encoder.compress(np.ascontiguousarray(strip))
            checksum.update(data)
            stream.write(data)
        data = encoder.flush()
        checksum.update(data)
        stream.write(data)
    temporary.replace(path)
    path.with_suffix('.sha256').write_text(checksum.hexdigest())


def checked_block(path):
    block = path.read_bytes()
    if hashlib.sha256(block).hexdigest() != path.with_suffix('.sha256').read_text():
        raise ValueError('整片分块校验失败')
    return block


def restore_chunk(path, kind, step, h, w):
    if not path.is_file():
        return None
    shg = kind == 'virtual_shg'
    nbytes = step * step * (4 if shg else 3)
    try:
        if path.stat().st_size > nbytes * 1.01 + 16384:
            return None
        decoder = zlib.decompressobj()
        raw = decoder.decompress(checked_block(path), nbytes + 1)
        if len(raw) != nbytes or not decoder.eof or decoder.unused_data:
            return None
        shape = (step, step) if shg else (step, step, 3)
        tile = np.frombuffer(raw, np.float32 if shg else np.uint8).reshape(shape)[:h, :w]
        if shg and not np.isfinite(tile).all():
            return None
        return tile
    except (ValueError, OSError, zlib.error):
        return None


def write_tiff(path,cache,width,height,step,kind,ctx):
    """Forward verified, already deflated checkpoints to BigTIFF without a second encoder."""
    shape=(height,width) if kind=='virtual_shg' else (height,width,3)
    dtype=np.float32 if kind=='virtual_shg' else np.uint8
    def tiles():
        done=0;total=math.ceil(width/step)*math.ceil(height/step)
        for y in range(0,height,step):
            for x in range(0,width,step):
                check_cancel(ctx)
                block = checked_block(cache/f'{x}_{y}.deflate')
                ensure_space(ctx, len(block) + 1024**2)
                yield block
                done+=1;ctx.report('assemble',done,total)
    with tifffile.TiffWriter(path,bigtiff=True) as writer:
        writer.write(tiles(),shape=shape,dtype=dtype,tile=(step,step),photometric='minisblack' if kind=='virtual_shg' else 'rgb',compression='deflate',metadata={'axes':'YX' if kind=='virtual_shg' else 'YXS'})


def build_pyramid(root,raw_path,width,height,kind,ctx):
    """Read native pixels in bounded groups instead of inflating a TIFF block per PNG."""
    from app.services.analysis.shg import display_image
    zmax=dzi_max_level(width,height);tile_size=254;hist=np.zeros(256,np.int64)
    total=sum(math.ceil(math.ceil(width/2**(zmax-z))/tile_size)*math.ceil(math.ceil(height/2**(zmax-z))/tile_size) for z in range(zmax+1))
    shg = kind == 'virtual_shg'
    mode = 'L' if shg else 'RGB'
    done = 0

    def save(image, level, tx, ty):
        nonlocal done
        check_cancel(ctx)
        if done % 64 == 0:
            ensure_space(ctx, 16 * 1024**2)
        image.save(root/'overlay'/str(level)/f'{tx}_{ty}.png', compress_level=1)
        done += 1
        ctx.report('pyramid', done, total)

    (root/'overlay'/str(zmax)).mkdir(parents=True,exist_ok=True)
    with tifffile.TiffFile(raw_path) as tiff:
        store=tiff.series[0].aszarr()
        try:
            data=zarr.open(store,mode='r')
            # The SHG block is exactly 8 x 8 viewer tiles. Bound even unusual
            # TIFF geometries, and slice individual PNGs from the in-memory group.
            group = tile_size * max(1, min(8, tiff.pages[0].tilewidth // tile_size))
            for by in range(0, height, group):
                for bx in range(0, width, group):
                    check_cancel(ctx)
                    block = np.asarray(data[by:by+group, bx:bx+group])
                    for dy in range(0, block.shape[0], tile_size):
                        for dx in range(0, block.shape[1], tile_size):
                            arr = block[dy:dy+tile_size, dx:dx+tile_size]
                            image = display_image(arr, grayscale=True) if shg else Image.fromarray(arr)
                            hist += (image if shg else image.convert('L')).histogram()
                            save(image, zmax, (bx+dx)//tile_size, (by+dy)//tile_size)
                    del block, arr
        finally:
            store.close()

    for level in range(zmax-1, -1, -1):
        child_dir = root/'overlay'/str(level+1)
        (root/'overlay'/str(level)).mkdir(parents=True,exist_ok=True)
        child_w=math.ceil(width/2**(zmax-level-1));child_h=math.ceil(height/2**(zmax-level-1))
        for y in range(0,child_h,tile_size*2):
            for x in range(0,child_w,tile_size*2):
                cw,ch=min(tile_size*2,child_w-x),min(tile_size*2,child_h-y)
                canvas=Image.new(mode,(cw,ch))
                for dy in range(0,ch,tile_size):
                    for dx in range(0,cw,tile_size):
                        with Image.open(child_dir/f'{(x+dx)//tile_size}_{(y+dy)//tile_size}.png') as im:
                            canvas.paste(im,(dx,dy))
                image=canvas.resize(((cw+1)//2,(ch+1)//2),Image.Resampling.BOX)
                save(image, level, x//(tile_size*2), y//(tile_size*2))
    # A clearly identified overview for reports; all native pixels remain in TIFF + tiles.
    preview_level=min(zmax,10);pw=math.ceil(width/2**(zmax-preview_level));ph=math.ceil(height/2**(zmax-preview_level))
    preview=Image.new('RGB',(pw,ph))
    for y in range(0,ph,tile_size):
        for x in range(0,pw,tile_size):
            with Image.open(root/'overlay'/str(preview_level)/f'{x//tile_size}_{y//tile_size}.png') as im:preview.paste(im,(x,y))
    preview.save(root/'preview.png')
    return {'type':'rgb','width':width,'height':height,'origin_x':0,'origin_y':0,'max_level':zmax,'tile_size':tile_size,'downsample':1,'legend':[],'default_opacity':1,'tile_url_template':'/overlay/{z}/{x}_{y}.png'},intensity_statistics(hist)


def run(ctx,kind):
    from app.services.analysis import shg,virtual_stain
    if ctx.roi:raise RuntimeError('WSI streaming requires whole_slide scope')
    settings=get_settings();provider=shg if kind=='virtual_shg' else virtual_stain
    if not provider.available():raise RuntimeError('缺少已启用并校验的真实虚拟染色权重')
    resource=settings.shg_weights_path if kind=='virtual_shg' else settings.her2_weights_path
    model=provider.load_generator(getattr(ctx, "local_weights", None) or resource,ctx.device);reader=get_reader(str(ctx.slide_path))
    width,height=ctx.width0,ctx.height0;p=plan(kind,width,height);step=p['chunk_size']
    identity={'plan':p,'weights_sha256':provider.WEIGHTS_SHA256,'slide':ctx.slide_id,'source':str(ctx.slide_path),'source_size':ctx.slide_path.stat().st_size,'source_mtime_ns':ctx.slide_path.stat().st_mtime_ns,'algorithm':'native-deflate-v2'}
    key=hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()
    cache=ctx.artifact_dir.parent/'stream-cache'/key;cache.mkdir(parents=True,exist_ok=True)
    write_json(cache/'plan.json',identity)
    start=time.monotonic();done=0;reused=0;raw_sum=0.;raw_min=float('inf');raw_max=float('-inf')
    # One outstanding compression at most. Never accumulate slide-sized futures.
    with ThreadPoolExecutor(max_workers=1) as encoder:
        pending = None
        for y in range(0,height,step):
            for x in range(0,width,step):
                check_cancel(ctx)
                ensure_space(ctx, step*step*16)
                w,h=min(step,width-x),min(step,height-y)
                path=cache/f'{x}_{y}.deflate'
                output=restore_chunk(path,kind,step,h,w)
                if output is not None:
                    reused+=1
                else:
                    progress=lambda phase,n,total:ctx.report('compute',done*1000+int(n/total*1000),p['chunks']*1000)
                    output=shg_core(reader,model,x,y,w,h,width,height,ctx.device,ctx.cancelled,progress) if kind=='virtual_shg' else provider.predict(model,reader.read_region(x,y,w,h,0)[...,:3],ctx.device)
                    if pending is not None:
                        pending.result()
                    pending = encoder.submit(save_chunk,path,output,step)
                if kind=='virtual_shg':
                    raw_sum+=float(output.sum(dtype=np.float64))
                    raw_min=min(raw_min,float(output.min()))
                    raw_max=max(raw_max,float(output.max()))
                done+=1;ctx.report('compute',done*1000,p['chunks']*1000)
                del output
        if pending is not None:
            pending.result()
    check_cancel(ctx)
    raw_name='virtual-shg-raw.tiff' if kind=='virtual_shg' else 'virtual-her2.tiff'
    raw_path=ctx.artifact_dir/raw_name
    write_tiff(raw_path,cache,width,height,step,kind,ctx)
    overlay,statistics=build_pyramid(ctx.artifact_dir,raw_path,width,height,kind,ctx)
    summary={'kind':kind,'result_name':'H&E→SHG 虚拟染色（研究预测）' if kind=='virtual_shg' else 'H&E→HER2 虚拟染色（研究预测）',
             'algorithm_version':'uw-loci-shg@native128-linear96-v1' if kind=='virtual_shg' else 'bci-attention-unet32@1.0.0',
             'scope':{'type':'whole_slide'},'region':{'x':0,'y':0,'width':width,'height':height},'output_pixels':width*height,
             'streaming':{**p,'completed_chunks':done,'reused_chunks':reused,'coverage':1.0,'raw_file':raw_name,'raw_sha256':digest(raw_path),'preview_file':'preview.png','preview_only':True},
             'note':provider.NOTE,'warnings':[provider.NOTE],'elapsed_seconds':round(time.monotonic()-start,3),'device':{'type':ctx.device},
             'model':{'name':'UW-LOCI residual SHG generator' if kind=='virtual_shg' else 'BCI released attention_unet_32','source':provider.SOURCE,'weights_sha256':provider.WEIGHTS_SHA256,'patch_size':128 if kind=='virtual_shg' else 1024},
             'display':{'raw_file':raw_name,'display_file':'preview.png','preview_only':True},**statistics}
    if kind=='virtual_shg':summary['predicted_intensity']={'min':raw_min,'max':raw_max,'mean':raw_sum/(width*height),'unit':'unitless model output in [0,1]; not collagen fraction'}
    write_json(ctx.artifact_dir/'summary.json',summary)
    write_json(ctx.artifact_dir/'manifest.json',{'schema_version':1,'summary':'summary.json','overlay':overlay,'image':'preview.png','raw_prediction':raw_name,'coordinate_space':'level0_px','preview_only':True})
    return AnalysisResult(summary=summary,overlay=overlay,device_info={'type':ctx.device})
