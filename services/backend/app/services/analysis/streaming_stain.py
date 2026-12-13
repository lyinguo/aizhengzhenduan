"""Real native WSI inference, durable chunks, BigTIFF and bounded RGB tile pyramid.

No overview inference, synthetic output, tissue skipping or whole-WSI numpy allocation.
SHG reads a globally stride-aligned halo so chunk seams preserve the original blend.
"""
import hashlib
import json
import math
import time
import shutil
from pathlib import Path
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
    # Every global patch touching the core, including overlap from the previous stride.
    left=max(0,(x//96-1)*96);top=max(0,(y//96-1)*96)
    right=min(width,math.ceil((x+w)/96)*96+128)
    bottom=min(height,math.ceil((y+h)/96)*96+128)
    rgb=reader.read_region(left,top,right-left,bottom-top,0)[...,:3]
    output=predict(model,rgb,device,progress,cancelled)
    return output[y-top:y-top+h,x-left:x-left+w].copy()


def write_tiff(path,cache,width,height,step,kind,ctx):
    """Iterator writes one compressed TIFF tile at a time, including cropped edges."""
    shape=(height,width) if kind=='virtual_shg' else (height,width,3)
    dtype=np.float32 if kind=='virtual_shg' else np.uint8
    def tiles():
        done=0;total=math.ceil(width/step)*math.ceil(height/step)
        for y in range(0,height,step):
            for x in range(0,width,step):
                check_cancel(ctx)
                tile=np.load(cache/f'{x}_{y}.npy',allow_pickle=False)
                pad=((0,step-tile.shape[0]),(0,step-tile.shape[1]))+(((0,0),) if tile.ndim==3 else ())
                done+=1;ctx.report('assemble',done,total)
                yield np.pad(tile,pad,mode='edge')
    with tifffile.TiffWriter(path,bigtiff=True) as writer:
        writer.write(tiles(),shape=shape,dtype=dtype,tile=(step,step),photometric='minisblack' if kind=='virtual_shg' else 'rgb',compression='deflate',metadata={'axes':'YX' if kind=='virtual_shg' else 'YXS'})


def build_pyramid(root,raw_path,width,height,kind,ctx):
    """Read TIFF via zarr slices; lower levels merge at most four child tiles."""
    from app.services.analysis.shg import display_image
    zmax=dzi_max_level(width,height);tile_size=254;hist=np.zeros(256,np.int64)
    total=sum(math.ceil(math.ceil(width/2**(zmax-z))/tile_size)*math.ceil(math.ceil(height/2**(zmax-z))/tile_size) for z in range(zmax+1));done=0
    with tifffile.TiffFile(raw_path) as tiff:
        store=tiff.series[0].aszarr()
        try:
            data=zarr.open(store,mode='r')
            for level in range(zmax,-1,-1):
                w=math.ceil(width/2**(zmax-level));h=math.ceil(height/2**(zmax-level))
                directory=root/'overlay'/str(level);directory.mkdir(parents=True,exist_ok=True)
                for y in range(0,h,tile_size):
                    for x in range(0,w,tile_size):
                        check_cancel(ctx)
                        tw,th=min(tile_size,w-x),min(tile_size,h-y)
                        if level==zmax:
                            arr=np.asarray(data[y:y+th,x:x+tw])
                            image=display_image(arr) if kind=='virtual_shg' else Image.fromarray(arr)
                            hist+=np.bincount(np.asarray(image.convert('L')).ravel(),minlength=256)
                        else:
                            child_w=math.ceil(width/2**(zmax-level-1));child_h=math.ceil(height/2**(zmax-level-1))
                            cw,ch=min(tile_size*2,child_w-x*2),min(tile_size*2,child_h-y*2)
                            canvas=Image.new('RGB',(cw,ch))
                            for dy in range(2):
                                for dx in range(2):
                                    child=root/'overlay'/str(level+1)/f'{x//tile_size*2+dx}_{y//tile_size*2+dy}.png'
                                    if child.is_file():
                                        with Image.open(child) as im:canvas.paste(im,(dx*tile_size,dy*tile_size))
                            image=canvas.resize((tw,th),Image.Resampling.BOX)
                        image.save(directory/f'{x//tile_size}_{y//tile_size}.png')
                        done+=1;ctx.report('pyramid',done,total)
        finally:store.close()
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
    identity={'plan':p,'weights_sha256':provider.WEIGHTS_SHA256,'slide':ctx.slide_id,'source':str(ctx.slide_path),'source_size':ctx.slide_path.stat().st_size,'source_mtime_ns':ctx.slide_path.stat().st_mtime_ns,'algorithm':'native-streaming-v1'}
    key=hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()
    cache=ctx.artifact_dir.parent/'stream-cache'/key;cache.mkdir(parents=True,exist_ok=True)
    write_json(cache/'plan.json',identity)
    start=time.monotonic();done=0;reused=0;raw_sum=0.;raw_min=float('inf');raw_max=float('-inf')
    for y in range(0,height,step):
        for x in range(0,width,step):
            check_cancel(ctx)
            if shutil.disk_usage(ctx.artifact_dir).free<settings.wsi_streaming_disk_reserve_bytes+step*step*16:
                raise RuntimeError('WSI_DISK_CAPACITY: 可用磁盘低于保留空间，已停止整片任务；未发布不完整结果')
            w,h=min(step,width-x),min(step,height-y);path=cache/f'{x}_{y}.npy';check=path.with_suffix('.sha256')
            valid=path.is_file() and check.is_file() and digest(path)==check.read_text()
            if valid:
                try:
                    output=np.load(path,allow_pickle=False)
                    valid=output.shape==((h,w) if kind=='virtual_shg' else (h,w,3)) and output.dtype==(np.float32 if kind=='virtual_shg' else np.uint8) and np.isfinite(output).all()
                except (ValueError,OSError):valid=False
            if valid:reused+=1
            else:
                # Progress covers all patches, while the completed chunk itself is durable.
                progress=lambda phase,n,total:ctx.report('compute',done*1000+int(n/total*1000),p['chunks']*1000)
                output=shg_core(reader,model,x,y,w,h,width,height,ctx.device,ctx.cancelled,progress) if kind=='virtual_shg' else provider.predict(model,reader.read_region(x,y,w,h,0)[...,:3],ctx.device)
                temporary=path.with_suffix('.tmp')
                with temporary.open('wb') as stream:np.save(stream,output,allow_pickle=False)
                temporary.replace(path);check.write_text(digest(path))
            if kind=='virtual_shg':raw_sum+=float(output.sum(dtype=np.float64));raw_min=min(raw_min,float(output.min()));raw_max=max(raw_max,float(output.max()))
            done+=1;ctx.report('compute',done*1000,p['chunks']*1000)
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
