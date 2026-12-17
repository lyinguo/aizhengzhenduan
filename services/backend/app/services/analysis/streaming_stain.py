"""Real native WSI inference, durable chunks, BigTIFF and bounded lossless display pyramid.

No overview inference, synthetic output, tissue skipping or whole-WSI numpy allocation.
SHG reads a globally stride-aligned halo so chunk seams preserve the original blend.
"""
from contextlib import contextmanager
import hashlib
import json
import io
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
from app.services.analysis.base import AnalysisResult,roi_bounds,write_json
from app.services.intensity import intensity_statistics
from app.services.slide_io import get_reader,dzi_max_level
from app.services.wsi_streaming import plan, stain_budget, shg_scale
from app.services.analysis.stain_checkpoint import checkpoint
from app.services.analysis.partition_grid import tile_parts


def check_cancel(ctx):
    if ctx.cancelled():raise RuntimeError('CANCELLED')


class ScaledReader:
    """Expose a smaller whole-slide grid, including the last partial pixel.

    Select an aligned pyramid level or reduce bounded RGB regions. OpenSlide
    accepts level-0 locations even when the SVS vendor rounded level sizes down.
    """
    def __init__(self, reader, scale, ctx):
        self.reader, self.scale, self.ctx = reader, scale, ctx
        self.source_provenance = getattr(reader, "source_provenance", None)
        self.level, self.stride = 0, 1
        self.rounded = False
        for level in range(1, len(getattr(reader, "level_dimensions", ()))):
            ds = reader.level_downsample(level)
            stride = round(ds)
            if stride > scale:
                break
            if stride < 2 or scale % stride:
                continue
            dims = reader.level_dimensions[level]
            exact = ds == stride and dims == (math.ceil(ctx.width0/stride), math.ceil(ctx.height0/stride))
            rounded = (getattr(reader, 'backend', None) == 'openslide'
                       and dims == (ctx.width0//stride, ctx.height0//stride)
                       and abs(ds/stride-1) <= 0.0004)
            if exact or rounded:
                self.level, self.stride, self.rounded = level, stride, not exact

    def read_region(self, x, y, width, height, level):
        if level != 0:
            raise ValueError("scaled input uses a single output grid")
        output = np.empty((height, width, 3), dtype=np.uint8)
        if not self.rounded:
            self._fill(output, x, y, self.level, self.stride)
            return output
        # The last partial row/column may be absent from a rounded SVS level.
        # Read those pixels from level zero, never synthesize an edge by padding.
        w = max(0, min(width, self.ctx.width0//self.scale-x))
        h = max(0, min(height, self.ctx.height0//self.scale-y))
        self._fill(output[:h,:w], x, y, self.level, self.stride)
        if w < width:
            self._fill(output[:h,w:], x+w, y, 0, 1)
        if h < height:
            self._fill(output[h:], x, y+h, 0, 1)
        return output

    def _fill(self, output, x, y, level, stride):
        scale = self.scale
        factor = scale // stride
        edge = 2048 // factor
        height, width = output.shape[:2]
        for top in range(0, height, edge):
            for left in range(0, width, edge):
                check_cancel(self.ctx)
                w, h = min(width-left, edge), min(height-top, edge)
                sx, sy = (x+left)*scale, (y+top)*scale
                sw = min(w*scale, self.ctx.width0-sx)
                sh = min(h*scale, self.ctx.height0-sy)
                rgb = self.reader.read_region(sx, sy, sw, sh, level)[..., :3]
                if rgb.shape != (math.ceil(sh/stride), math.ceil(sw/stride), 3):
                    raise RuntimeError("SHG 下采样时原片读取不完整")
                if factor > 1:
                    rgb = np.asarray(Image.fromarray(rgb).reduce(factor))
                output[top:top+h, left:left+w] = rgb


def source_window(reader, kind, x, y, w, h, width, height, *, scale=1):
    if kind not in {'virtual_shg', 'lung_segmentation'}:
        return reader.read_region(x, y, w, h, 0)[..., :3], 0, 0
    # Align every halo to the global grid, including partial right/bottom tiles.
    window, stride = 128 * scale, 96 * scale
    left = max(0, ((x - window) // stride + 1) * stride)
    top = max(0, ((y - window) // stride + 1) * stride)
    right = min(width, ((x + w - 1) // stride) * stride + window)
    bottom = min(height, ((y + h - 1) // stride) * stride + window)
    return reader.read_region(left, top, right-left, bottom-top, 0)[..., :3], x-left, y-top


def predict_parts(ctx, kind, pieces, rgb, x, y, w, h, dx, dy, infer, scale=1):
    """Crop bounded network inputs from one prefetched storage tile plus its halo."""
    merged = None
    covered = 0
    for i, (left, top, right, bottom) in enumerate(pieces):
        check_cancel(ctx)
        l, t, r, b = left-x+dx, top-y+dy, right-x+dx, bottom-y+dy
        if kind == 'virtual_her2':
            # Give the generator context across new boundaries on its 32-pixel grid.
            x0, y0 = max(0, l-64), max(0, t-64)
            x1, y1 = r+64, b+64
        else:
            # The prefetched origin is already on the slide-wide prediction stride.
            window, stride = 128*scale, 96*scale
            x0 = max(0, ((l-window)//stride + 1)*stride)
            y0 = max(0, ((t-window)//stride + 1)*stride)
            x1 = ((r-1)//stride)*stride + window
            y1 = ((b-1)//stride)*stride + window
        prediction = infer(rgb[y0:y1, x0:x1], (b-y0, r-x0), i)
        core = prediction[t-y0:b-y0, l-x0:r-x0]
        if core.shape[:2] != (b-t, r-l):
            raise RuntimeError('分片预测尺寸与原图不一致')
        if merged is None:
            merged = np.empty((h, w, *core.shape[2:]), dtype=core.dtype)
        merged[top-y:bottom-y, left-x:right-x] = core
        covered += (r-l)*(b-t)
    if covered != w*h:
        raise RuntimeError('分片未完整覆盖输出区域')
    return merged


class TileInference:
    """Use a single reader thread. Keep at most one extra local RGB window."""
    def __init__(self, ctx, plan, reader, model, provider):
        self.ctx, self.plan, self.reader = ctx, plan, reader
        self.model, self.provider = model, provider
        self.step = plan['chunk_size']
        self.ox, self.oy = plan.get('origin', (0, 0))
        self.cols = math.ceil(plan['width'] / self.step)
        count = plan.get('partition_count')
        self.parts = tile_parts(plan['kind'], plan['width'], plan['height'], self.step, count) if count else {}
        self.pending = None
        self.prefetched = None
        self.pool = None
        self.remote = (getattr(reader, 'source_provenance', None) or {}).get('mode') == 'official-native-tile-streaming'

    def __enter__(self):
        if self.ctx.device == 'cuda' and not self.remote and not self.ctx.assisting:
            self.pool = ThreadPoolExecutor(max_workers=1)
        return self

    def __exit__(self, *args):
        if self.pool:
            self.pool.shutdown(wait=True, cancel_futures=True)

    def read(self, index):
        y, x = divmod(index, self.cols)
        x *= self.step
        y *= self.step
        w = min(self.step, self.plan['width']-x)
        h = min(self.step, self.plan['height']-y)
        scaled = self.plan.get('downsample', 1) > 1
        window = source_window(self.reader, self.plan['kind'], x+self.ox, y+self.oy, w, h,
                               self.plan['width'] if scaled else self.ctx.width0,
                               self.plan['height'] if scaled else self.ctx.height0)
        rgb, dx, dy = window
        if rgb.shape[0] < dy+h or rgb.shape[1] < dx+w:
            raise RuntimeError("原片分块读取不完整")
        return (*window, w, h)

    def predict(self, index, progress=None, peers=None):
        check_cancel(self.ctx)
        if self.pool:
            if self.prefetched != index or self.pending is None:
                if self.pending:
                    self.pending.cancel()
                self.pending = self.pool.submit(self.read, index)
            rgb, dx, dy, w, h = self.pending.result()
            self.prefetched = index + 1
            if peers and peers.staged(self.prefetched):
                self.prefetched += 1
            self.pending = (self.pool.submit(self.read, self.prefetched)
                            if self.prefetched < self.plan['chunks'] else None)
        else:
            rgb, dx, dy, w, h = self.read(index)
        check_cancel(self.ctx)
        if self.parts:
            row, col = divmod(index, self.cols)
            x, y = col*self.step, row*self.step
            pieces = self.parts[x, y]
            def infer(image, extent, i):
                if self.plan['kind'] == 'virtual_her2':
                    return self.provider.predict(self.model, image, self.ctx.device)
                def report(phase, n, total):
                    if progress:
                        progress(phase, i*total+n, len(pieces)*total)
                return self.provider.predict(self.model, image, self.ctx.device, report,
                                             self.ctx.cancelled, extent=extent)
            return predict_parts(self.ctx, self.plan['kind'], pieces, rgb, x, y, w, h, dx, dy, infer)
        if self.plan['kind'] == 'virtual_shg':
            output = self.provider.predict(self.model, rgb, self.ctx.device, progress,
                                           self.ctx.cancelled, extent=(dy+h, dx+w))
            return output[dy:, dx:]
        return self.provider.predict(self.model, rgb, self.ctx.device)


def ensure_space(ctx, needed):
    if shutil.disk_usage(ctx.artifact_dir).free < get_settings().wsi_streaming_disk_reserve_bytes + needed:
        raise RuntimeError('WSI_DISK_CAPACITY: 可用磁盘低于保留空间，已停止整片任务；未发布不完整结果')


def encode_chunk(output, step):
    """Encode bounded strips, padding the right and bottom edges losslessly."""
    h, w = output.shape[:2]
    encoder = zlib.compressobj(level=1)
    stream = io.BytesIO()
    for y in range(0, step, 64):
        rows = min(64, step-y)
        strip = output[min(y, h-1):y+rows]
        if strip.shape[0] != rows or w != step:
            pad = ((0, rows-strip.shape[0]), (0, step-w)) + (((0, 0),) if strip.ndim == 3 else ())
            strip = np.pad(strip, pad, mode='edge')
        stream.write(encoder.compress(np.ascontiguousarray(strip)))
    stream.write(encoder.flush())
    return stream.getvalue()


def decode_chunk(block, kind, step, h, w):
    shg = kind == 'virtual_shg'
    labels = kind == 'lung_segmentation'
    nbytes = step * step * (4 if shg else 1 if labels else 3)
    try:
        decoder = zlib.decompressobj()
        raw = decoder.decompress(block, nbytes + 1)
        if len(raw) != nbytes or not decoder.eof or decoder.unused_data:
            return None
        shape = (step, step) if shg or labels else (step, step, 3)
        tile = np.frombuffer(raw, np.float32 if shg else np.uint8).reshape(shape)[:h, :w]
        if labels and (tile.min() < 1 or tile.max() > 4):
            return None
        return None if shg and not np.isfinite(tile).all() else tile
    except (ValueError, zlib.error):
        return None


def legacy_chunk(path, limit, decode):
    # Interrupted v2 jobs can still resume using their original SHA sidecars.
    try:
        if not path.is_file() or path.stat().st_size > limit:
            return None
        block = path.read_bytes()
        if hashlib.sha256(block).hexdigest() == path.with_suffix('.sha256').read_text():
            return decode(block)
    except (OSError, ValueError):
        pass
    return None


def build_pyramid(root,raw_path,width,height,kind,ctx):
    """Read native pixels in bounded groups instead of inflating a TIFF block per PNG."""
    if kind == 'virtual_shg':
        from app.services.analysis.shg import display_image
    zmax=dzi_max_level(width,height);tile_size=254;hist=np.zeros(256,np.int64)
    total=sum(math.ceil(math.ceil(width/2**(zmax-z))/tile_size)*math.ceil(math.ceil(height/2**(zmax-z))/tile_size) for z in range(zmax+1))
    shg = kind == 'virtual_shg'
    labels = kind == 'lung_segmentation'
    mode = 'L' if shg or labels else 'RGB'
    resample = Image.Resampling.NEAREST if labels else Image.Resampling.BOX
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
                            hist += (image if shg or labels else image.convert('L')).histogram()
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
                image=canvas.resize(((cw+1)//2,(ch+1)//2),resample)
                save(image, level, x//(tile_size*2), y//(tile_size*2))
    # A clearly identified overview for reports; all native pixels remain in TIFF + tiles.
    preview_level=min(zmax,10);pw=math.ceil(width/2**(zmax-preview_level));ph=math.ceil(height/2**(zmax-preview_level))
    preview=Image.new('RGB',(pw,ph))
    for y in range(0,ph,tile_size):
        for x in range(0,pw,tile_size):
            with Image.open(root/'overlay'/str(preview_level)/f'{x//tile_size}_{y//tile_size}.png') as im:preview.paste(im,(x,y))
    if labels:
        from app.services.analysis.lung import COLORS, overlay_metadata
        from PIL import ImageColor
        lut = np.array([(0, 0, 0)] + [ImageColor.getrgb(color) for color in COLORS], dtype=np.uint8)
        Image.fromarray(lut[np.asarray(preview)[:, :, 0]]).save(root/'preview.png')
        overlay = dict(width=width, height=height, max_level=zmax, tile_size=tile_size,
                       tile_url_template='/overlay/{z}/{x}_{y}.png', **overlay_metadata((0, 0)))
        return overlay, hist
    preview.save(root/'preview.png')
    return {'type':'rgb','width':width,'height':height,'origin_x':0,'origin_y':0,'max_level':zmax,'tile_size':tile_size,'downsample':1,'legend':[],'default_opacity':1,'tile_url_template':'/overlay/{z}/{x}_{y}.png'},intensity_statistics(hist)


@contextmanager
def cached_pixels(source, kind):
    if not source:
        yield None
        return
    _, path, region, _ = source
    with tifffile.TiffFile(path) as tiff:
        store = tiff.series[0].aszarr()
        try:
            data = zarr.open(store, mode='r')
            shg = kind == 'virtual_shg'
            shape = (region['height'], region['width']) + (() if shg else (3,))
            if data.shape != shape or data.dtype != (np.float32 if shg else np.uint8):
                raise RuntimeError("历史预测文件与登记尺寸不一致，请重新识别")
            yield data
        finally:
            store.close()


def run(ctx,kind):
    from app.services.analysis import shg,virtual_stain
    if ctx.roi and ctx.roi.get('type') != 'rectangle':
        raise RuntimeError('仅支持矩形选区')
    source = ctx.stain_source if ctx.roi else None
    settings=get_settings();provider=shg if kind=='virtual_shg' else virtual_stain
    if not provider.available():raise RuntimeError('缺少已启用并校验的真实虚拟染色权重')
    resource=settings.shg_weights_path if kind=='virtual_shg' else settings.her2_weights_path
    model = None if source else provider.load_generator(getattr(ctx, "local_weights", None) or resource,ctx.device)
    reader = None if source else get_reader(str(ctx.slide_path))
    ox, oy, right, bottom = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    width,height=right-ox,bottom-oy
    direct = (kind == 'virtual_shg' and bool(ctx.params.get('shg_direct'))
              or kind == 'virtual_her2' and ctx.params.get('partition_mode') == 'direct-input-v1')
    if direct and ctx.roi:
        raise ValueError("分片推理仅适用于整片")
    if direct and ctx.assisting:
        return
    scale = shg_scale(kind, not ctx.roi, ctx.params)
    if direct:
        from app.services.wsi_streaming import direct_stain_plan
        p = direct_stain_plan(kind,width,height,ctx.params['partition_count'],scale if kind == 'virtual_shg' else None)
        scale = p['downsample']
    else:
        p = plan(kind,width,height,shg_downsample=scale) if scale>1 else plan(kind,width,height)
    if scale > 1:
        reader = ScaledReader(reader, scale, ctx)
        p['source_level'] = reader.level
        width, height = p['width'], p['height']
    step=p['chunk_size']
    if ctx.roi:
        p['origin'] = [ox, oy]
    if source:
        p.update(source_job_id=source[0], source_sha256=source[3])
    count = ctx.params.get('partition_count')
    if count:
        p['partition_count'] = count
    identity={'plan':p,'weights_sha256':provider.WEIGHTS_SHA256,'slide':ctx.slide_id,'source':str(ctx.slide_path),'source_size':ctx.slide_path.stat().st_size,'source_mtime_ns':ctx.slide_path.stat().st_mtime_ns,'algorithm':'native-deflate-v2'}
    # Budget is an admission detail, not part of the prediction identity.
    legacy_plan = {**p, 'estimated_disk_bytes': stain_budget(kind, width, height, step, legacy=True)}
    legacy_key = hashlib.sha256(json.dumps({**identity, 'plan': legacy_plan}, sort_keys=True).encode()).hexdigest()
    identity.update(algorithm='native-inline-v3', plan={k:v for k,v in p.items() if k!='estimated_disk_bytes'})
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    from app.services.analysis.shg_direct import DirectInputs
    tiles = DirectInputs(ctx,p,reader,model) if direct else TileInference(ctx, p, reader, model, provider)
    from app.services.analysis.stain_peers import Exchange
    peers = Exchange(ctx, key, p['chunks'], kind)
    # Do not multiply requests to the remote slide service.
    peers.disabled = direct or bool(source) or tiles.remote or not (settings.wsi_shg_gpu_assist if kind == 'virtual_shg'
                                          else settings.wsi_her2_gpu_assist)
    if ctx.assisting:
        if peers.disabled:
            return
        if ctx.device != 'cuda':
            raise RuntimeError('GPU_REQUIRED_FOR_ANALYSIS')
        limit = int(step * step * (4 if kind == 'virtual_shg' else 3) * 1.01) + 16384
        with tiles:
            peers.help(lambda i: encode_chunk(tiles.predict(i), step), limit,
                       settings.wsi_streaming_disk_reserve_bytes)
        return
    gpu_blocks = {}
    base = ctx.artifact_dir.parent/'stream-cache'
    cache = base/key
    cache.mkdir(parents=True, exist_ok=True)
    write_json(cache/'plan.json',identity)
    start=time.monotonic();done=0;reused=0;raw_sum=0.;raw_min=float('inf');raw_max=float('-inf')
    raw_name='virtual-shg-raw.tiff' if kind=='virtual_shg' else 'virtual-her2.tiff'
    raw_path=ctx.artifact_dir/raw_name
    with checkpoint(cache, p) as store, cached_pixels(source, kind) as pixels:
        with ThreadPoolExecutor(max_workers=1) as encoder, tiles, peers:
            pending = None
            for y in range(0,height,step):
                for x in range(0,width,step):
                    check_cancel(ctx)
                    ensure_space(ctx, 2*store.limit + 1024**2)
                    w,h=min(step,width-x),min(step,height-y)
                    decode = lambda block: decode_chunk(block, kind, step, h, w)
                    output = store.restore(decode)
                    if output is not None:
                        reused += 1
                        if direct:
                            tiles.restored(done)
                    else:
                        ready = None
                        output = legacy_chunk(base/legacy_key/f'{x}_{y}.deflate', store.limit, decode)
                        if pixels is not None and output is None:
                            left = ox+x-source[2]['x']
                            top = oy+y-source[2]['y']
                            output = np.asarray(pixels[top:top+h, left:left+w])
                            if output.shape[:2] != (h,w) or not np.isfinite(output).all():
                                raise RuntimeError('历史结果未完整覆盖选区')
                        if output is not None:
                            reused += 1
                        else:
                            peers.advance(done)
                            ready = peers.take(done, store.limit, decode)
                            if ready is not None:
                                worker, encoded, output = ready
                            else:
                                worker = ctx.worker_name
                                progress=lambda phase,n,total:ctx.report('compute',done*1000+int(n/total*1000),p['chunks']*1000)
                                output = tiles.predict(done, progress, peers)
                            if ctx.device == 'cuda':
                                gpu_blocks[worker] = gpu_blocks.get(worker, 0) + 1
                        # Finish the previous write only after overlapping it with inference.
                        if pending is not None:
                            store.append(pending.result())
                        if ready is not None:
                            store.append(encoded)
                            pending = None
                            del ready, encoded
                        else:
                            pending = encoder.submit(encode_chunk, output, step)
                    if kind=='virtual_shg':
                        raw_sum+=float(output.sum(dtype=np.float64))
                        raw_min=min(raw_min,float(output.min()))
                        raw_max=max(raw_max,float(output.max()))
                    done+=1
                    if not direct:
                        ctx.report('compute',done*1000,p['chunks']*1000)
                    del output
            if pending is not None:
                store.append(pending.result())
            check_cancel(ctx)
        if direct and len(tiles.trace) != count:
            raise RuntimeError("SHG 分片处理数量不一致")
        raw_sha = store.seal(ctx)
        # The cache and the published TIFF reference the same inode. Retry
        # interrupted pyramids in place rather than accumulating partial PNGs.
        raw = cache/'prediction.part'
        overlay,statistics=build_pyramid(cache,raw,width,height,kind,ctx)
        check_cancel(ctx)
        overlay.update(origin_x=ox, origin_y=oy, downsample=scale)
        raw_path.hardlink_to(raw)
        (cache/'overlay').rename(ctx.artifact_dir/'overlay')
        (cache/'preview.png').replace(ctx.artifact_dir/'preview.png')
    summary={'partition_count':count or p['chunks'],'kind':kind,'result_name':'H&E→SHG 虚拟染色（研究预测）' if kind=='virtual_shg' else 'H&E→HER2 虚拟染色（研究预测）',
             'algorithm_version':'uw-loci-shg@native128-linear96-v1' if kind=='virtual_shg' else 'bci-attention-unet32@1.0.0',
             'scope':ctx.roi or {'type':'whole_slide'},'region':{'x':ox,'y':oy,'width':width,'height':height},'output_pixels':width*height,
             'streaming':{**p,'completed_chunks':done,'reused_chunks':reused,'coverage':1.0,'raw_file':raw_name,'raw_sha256':raw_sha,'storage':'inline-bigtiff-v3','preview_file':'preview.png','preview_only':True},
             'note':provider.NOTE,'warnings':[provider.NOTE],'elapsed_seconds':round(time.monotonic()-start,3),'device':{'type':ctx.device},
             'model':{'name':'UW-LOCI residual SHG generator' if kind=='virtual_shg' else 'BCI released attention_unet_32','source':provider.SOURCE,'weights_sha256':provider.WEIGHTS_SHA256,'patch_size':128 if kind=='virtual_shg' else 1024},
             'display':{'raw_file':raw_name,'display_file':'preview.png','preview_only':True},**statistics}
    if scale > 1:
        summary['region'].update(width=ctx.width0, height=ctx.height0)
        summary['algorithm_version'] = f'uw-loci-shg@input{scale}x-linear96-v1'
        summary['warnings'].append(f'整片输入和输出均按 {scale} 倍下采样，细微结构可能丢失。')
    if direct:
        name = 'uw-loci-shg' if kind == 'virtual_shg' else 'bci-attention-unet32'
        summary['algorithm_version'] = f'{name}@direct-{scale}x-v1'
        if ctx.device == 'cuda':
            gpu_blocks = {ctx.worker_name: tiles.calls}
        summary['model'].pop('patch_size')
        summary['model'].update(model_inputs=count, forward_calls=tiles.calls, restored_inputs=count-tiles.calls)
        summary['warnings'].append("每片独立推理，分片边缘可能不连续。")
        write_json(ctx.artifact_dir/'partitions.json',[tiles.trace[i] for i in range(count)])
    if gpu_blocks:
        summary['gpu_blocks'] = gpu_blocks
    if kind=='virtual_shg':summary['predicted_intensity']={'min':raw_min,'max':raw_max,'mean':raw_sum/(width*height),'unit':'unitless model output in [0,1]; not collagen fraction'}
    write_json(ctx.artifact_dir/'summary.json',summary)
    write_json(ctx.artifact_dir/'manifest.json',{'schema_version':1,'summary':'summary.json','overlay':overlay,'image':'preview.png','raw_prediction':raw_name,'coordinate_space':'level0_px','preview_only':True})
    return AnalysisResult(summary=summary,overlay=overlay,device_info={'type':ctx.device})
