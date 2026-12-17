"""Bounded HoVer-NeXt WSI inference. Each core owns its centroids in level-0 pixels."""
from collections import Counter
from contextlib import ExitStack, contextmanager
import logging
import json
import math
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time

from app.core.config import get_settings
from app.core.errors import AppError
from app.services.slide_io import get_reader
from app.services.nuclear_area import nuclear_area_statistics
from . import cooperative, hovernext
from .base import AnalysisResult, write_json


logger = logging.getLogger(__name__)


def windows(width, height, mx, my, profile, limit, count=None):
    from .partition_grid import nucleus_geometry, regions, unit
    step, halo = nucleus_geometry(mx, my, profile, limit)
    bounds = regions(width, height, unit("nuclei_segmentation", step), count) if count else [(0, 0, width, height)]
    for left, top, end_x, end_y in bounds:
        for y in range(top, end_y, step):
            for x in range(left, end_x, step):
                right, bottom = min(x+step, end_x), min(y+step, end_y)
                yield ((x,y,right,bottom), (max(0,x-halo),max(0,y-halo),
                                            min(width,right+halo),min(height,bottom+halo)))


BLOCK_TIMEOUT = 300
_WAIT_SLICE = 2.0


def _exchange(sock, rgb, cancelled, timeout):
    """One bounded request. Never reuse a partial frame after a timeout."""
    deadline = time.monotonic() + timeout

    def transfer(stage, operation):
        while True:
            if cancelled():
                raise RuntimeError("CANCELLED")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(stage)
            sock.settimeout(min(_WAIT_SLICE, remaining))
            try:
                value = operation()
            except TimeoutError:
                continue
            if not value:
                raise EOFError(stage)
            return value

    def receive(n, stage):
        output = bytearray()
        while len(output) < n:
            output.extend(transfer(stage, lambda: sock.recv(min(n-len(output), 1024*1024))))
        return output

    h, w = rgb.shape[:2]
    pending = memoryview(struct.pack(">II", w, h) + rgb.tobytes())
    while pending:
        pending = pending[transfer("send", lambda: sock.send(pending)):]
    size, = struct.unpack(">I", receive(4, "header"))
    if not 0 < size <= 128*1024**2:
        raise RuntimeError("细胞核分块结果长度异常")
    return json.loads(receive(size, "payload"))


@contextmanager
def _stream(args):
    with tempfile.TemporaryFile() as errors:
        parent, child = socket.socketpair()
        with parent, child:
            proc = subprocess.Popen(args, stdin=child, stdout=child, stderr=errors)
            child.close()
            try:
                yield parent, errors
            finally:
                parent.close()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


@contextmanager
def predictor(settings, params, ctx):
    """Start lazily. Retry only the interrupted block on a fresh GPU stream."""
    weights = settings.models_path / "presets" / params["preset"] / "pretrained/model.pth"
    if not weights.is_file():
        raise RuntimeError("未找到本地 GPU 细胞核权重")
    args = [sys.executable, "/opt/hovernext/gpu_predict.py", str(weights),
            settings.hovernext_profile, json.dumps(dict(params, stream=True))]
    with ExitStack() as stack:
        sock = errors = None

        def predict(rgb, index):
            nonlocal sock, errors
            for attempt in (1, 2):
                if ctx.cancelled():
                    raise RuntimeError("CANCELLED")
                cold = sock is None
                if cold:
                    sock, errors = stack.enter_context(_stream(args))
                try:
                    return _exchange(sock, rgb, ctx.cancelled, BLOCK_TIMEOUT)
                except TimeoutError as exc:
                    logger.warning("HoVer-NeXt timeout job=%s worker=%s block=%d stage=%s "
                                   "cold=%s attempt=%d seconds=%s", ctx.job_id, ctx.worker_name,
                                   index, exc, cold, attempt, BLOCK_TIMEOUT)
                    stack.close()
                    sock = None
                    if ctx.cancelled():
                        raise RuntimeError("CANCELLED") from exc
                    if attempt == 2:
                        raise AppError("NUCLEI_GPU_TIMEOUT",
                                       "细胞核识别分块连续两次等待 GPU 超时，已停止本次任务。请稍后重试。", 503) from exc
                    ctx.write_log(f"细胞核分块 {index+1} 等待 GPU 超时，正在重新加载并重试该块")
                except (EOFError, OSError) as exc:
                    errors.seek(0)
                    error = errors.read().decode(errors="replace").strip().splitlines()
                    logger.error("HoVer-NeXt job=%s worker=%s block=%d exited: %s", ctx.job_id,
                                 ctx.worker_name, index, error[-1][:250] if error else type(exc).__name__)
                    raise AppError("NUCLEI_GPU_IO", "细胞核识别进程连接中断，请稍后重试。", 503) from exc
        yield predict


def project(data, core, rect, mx, my, profile, preset):
    x,y,r,b = rect
    if data.get("preset") != preset or data["model"]["weights_sha256"] != hovernext.CONTRACTS[profile][0]:
        raise RuntimeError("细胞核分块模型与任务不一致")
    cells = []
    for row in hovernext.validate_prediction(data,r-x,b-y):
        for point in [row["centroid"], *row["points"]]:
            point[0],point[1] = round(point[0]+x,3),round(point[1]+y,3)
        cx,cy = row["centroid"]
        if core[0] <= cx < core[2] and core[1] <= cy < core[3]:
            row["area_um2"] = round(row["area_px"]*mx*my,3) if mx and my else None
            cells.append(row)
    return cells


def stats(cells, types):
    counts = Counter()
    areas = Counter()
    physical = Counter()
    calibrated = True
    for row in cells:
        key = row["type"]
        counts[key] += 1
        areas[key] += row["area_px"]
        if row.get("area_um2") is None:
            calibrated = False
        else:
            physical[key] += row["area_um2"]
    total = sum(counts.values())
    totals = [{"type":k, "area_px":v, "area_um2":physical[k] if calibrated else None} for k,v in areas.items()]
    result = nuclear_area_statistics(totals, types)
    result["nuclear_area_sampling"]["valid_instances"] = total
    result.update(total_nuclei=total,counts=[dict(t,count=counts[t["key"]],
        percent=round(counts[t["key"]]*100/total,4) if total else 0) for t in types])
    return result


def run(ctx):
    if ctx.device != "cuda" or (ctx.roi and ctx.roi.get("type") != "rectangle"):
        raise RuntimeError("分块细胞分析仅支持 GPU 整片或矩形选区")
    from .base import roi_bounds
    ox, oy, right, bottom = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    width, height = right - ox, bottom - oy
    settings = get_settings()
    profile = settings.hovernext_profile
    mx,my = ctx.mpp_x,ctx.mpp_y
    count = ctx.params.get('partition_count')
    scale = 2 if ctx.params.get('nuclei_adaptive') else 1
    from . import overview
    direct = ctx.params.get("partition_mode") == overview.DIRECT
    quick = direct or ctx.params.get("partition_mode") == overview.MODE
    if quick:
        plan = overview.layout(ctx.width0, ctx.height0, count, "nuclei_segmentation")
        if direct:
            plan["mode"] = overview.DIRECT
        work = [(box, box) for box, _ in overview.boxes(plan)]
    else:
        def absolute(box):
            x, y, r, b = box
            return x+ox, y+oy, r+ox, b+oy
        work = [(absolute(core), absolute(rect)) for core,rect in
                windows(width,height,mx,my,profile,settings.hovernext_max_pixels,count)]
    params = {"mpp_x":mx,"mpp_y":my,"preset":Path(ctx.local_weights).parent.parent.name
              if ctx.local_weights else "nuclei_segmentation"}
    if quick:
        # Pixels have already been sampled into a single retained input window.
        # Disable automatic mpp resizing inside the private inference process.
        params["mpp_x"] = params["mpp_y"] = hovernext.CONTRACTS[profile][1]
    if scale > 1:
        params["feature_downsample"] = scale
    start = time.monotonic()
    reader = get_reader(str(ctx.slide_path))
    if not ctx.assisting:
        ctx.report("compute", 0, len(work))
    with predictor(settings,params,ctx) as infer:
        def compute(i):
            core, rect = work[i]
            x,y,r,b = rect
            if quick:
                rgb, _ = overview.read_input(reader, rect, plan["input_edge"], ctx.cancelled)
            else:
                hovernext.validate_region(r-x,b-y,mx,my,profile,settings.hovernext_max_pixels)
                rgb = reader.read_region(x,y,r-x,b-y,0)[:,:,:3]
                if rgb.shape != (b-y,r-x,3):
                    raise RuntimeError("细胞核分块读取不完整")
            data = infer(rgb, i)
            if data["model"].get("feature_downsample", 1) != scale:
                raise RuntimeError("细胞核推理进程未按任务要求执行特征下采样")
            if quick:
                h, w = rgb.shape[:2]
                if direct and (data["model"].get("forward_calls") != 1 or data["model"].get("model_inputs") != 1
                               or data["model"].get("inference_size") != [w, h] or max(w,h) > 224
                               or data["model"].get("retained_center") != 224):
                    raise RuntimeError("细胞核分片未按单次模型窗口处理")
                window = (0, 0, w, h)
                cells = project(data, window, window, None, None, profile, params["preset"])
                sx, sy = (r-x)/w, (b-y)/h
                for row in cells:
                    for point in [row["centroid"], *row["points"]]:
                        point[:] = [x+point[0]*sx, y+point[1]*sy]
                    row["area_px"] *= sx*sy
                    row["area_um2"] = row["area_px"]*mx*my if mx and my else None
            else:
                cells = project(data,core,rect,mx,my,profile,params["preset"])
            for j,row in enumerate(cells):
                row["id"] = i*20000+j+1
            return dict(core=core,instances=cells,types=data["types"],model=data["model"],
                        warnings=data.get("warnings",[]))
        identity = [params,profile,ctx.width0,ctx.height0,work[0]]
        if ctx.roi:
            identity.append((ox,oy,right,bottom))
        if quick:
            identity.append(plan)
        if count:
            identity.append(count)
        cooperative.process(ctx,len(work),compute,identity)
    if ctx.assisting:
        return
    return merge(ctx,work,start)


def merge(ctx, work, start):
    from .base import roi_bounds
    ox, oy, right, bottom = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    width, height = right - ox, bottom - oy
    root = ctx.artifact_dir / "blocks"
    head = cooperative.read_block(root,0)["data"]
    workers = Counter()
    tiles = []
    scale = 2 if ctx.params.get('nuclei_adaptive') else 1
    def stream():
        for i,(core,_) in enumerate(work):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            chunk = cooperative.read_block(root,i)
            data = chunk["data"]
            if data["model"].get("feature_downsample", 1) != scale:
                raise RuntimeError("细胞核分块特征尺度不一致")
            if chunk["index"] != i or data["core"] != list(core) or data["types"] != head["types"] or (
                    data["model"]["weights_sha256"] != head["model"]["weights_sha256"]):
                raise RuntimeError("细胞核分块结果不完整或权重不一致")
            workers[chunk["worker"]] += 1
            rows = data["instances"]
            tiles.append(dict(index=i,core=core,count=len(rows),
                              sample=rows[::max(1,math.ceil(len(rows)/8))]))
            yield from rows
    summary = stats(stream(),head["types"])
    model = dict(head["model"])
    for key in ("inference_size","actual_scale","model_inputs","forward_calls"):
        model.pop(key,None)
    name = hovernext.PROFILES[model["weights_sha256"]][0]
    area = width*height*ctx.mpp_x*ctx.mpp_y/1e6 if ctx.mpp_x and ctx.mpp_y else None
    summary.update(partition_count=ctx.params.get("partition_count") or len(work), kind="nuclei_segmentation",algorithm_version=f"hovernext-{name}@cuda256-center224-v1",
        result_name="选区细胞核分割与分型" if ctx.roi else "整片细胞核分割与分型",model=model,scope=ctx.roi or {"type":"whole_slide"},
        region=dict(x=ox,y=oy,width=width,height=height),region_area_mm2=area,
        density_per_mm2=round(summary["total_nuclei"]/area,3) if area else None,
        warnings=head["warnings"],truncated=False,elapsed_seconds=round(time.monotonic()-start,3),
        gpu_blocks=dict(workers),tiling=dict(chunks=len(work),completed_chunks=sum(workers.values()),
        ownership="centroid_half_open",coverage=1,source_pixels=width*height),
        note="按中心点归属分块统计。轮廓按视野加载，跨块边缘可能有误差。跨器官效果尚未验收。")
    from . import overview
    if ctx.params.get("partition_mode") == overview.MODE:
        summary["overview"] = dict(overview.layout(ctx.width0, ctx.height0, len(work), "nuclei_segmentation"),
                                   model_inputs=len(work))
        summary["warnings"].append(overview.WARNING)
        summary.update(note=overview.WARNING, density_per_mm2=None)
    if ctx.params.get("partition_mode") == overview.DIRECT:
        layout = overview.layout(ctx.width0,ctx.height0,len(work),"nuclei_segmentation")
        layout.update(mode=overview.DIRECT, model_inputs=len(work))
        note = overview.DIRECT_NOTE + "缩小后可能漏检小细胞，不计算物理密度。"
        summary.update(direct_inputs=layout, note=note, density_per_mm2=None,
                       algorithm_version=f"hovernext-{name}@direct224-v1")
        summary["warnings"].append(note)
        model.update(model_inputs=len(work), forward_calls=len(work), calibrated=False, input_mpp=None)
    summary["tiling"]["feature_downsample"] = scale
    if scale > 1:
        summary["algorithm_version"] = f"hovernext-{name}@cuda512-deep2-center448-v1"
        summary["warnings"] = [*summary["warnings"], "特征下采样可能遗漏小细胞，建议用原尺度复核。"]
    write_json(ctx.artifact_dir/"nuclei.json",dict(types=head["types"],tiles=tiles,
               coordinate_space="level0_px",slide_id=ctx.slide_id))
    write_json(ctx.artifact_dir/"summary.json",summary)
    write_json(ctx.artifact_dir/"manifest.json",dict(schema_version=1,summary="summary.json",
               vector="nuclei.json",overlay=None,coordinate_space="level0_px",
               slide=dict(id=ctx.slide_id,width=ctx.width0,height=ctx.height0)))
    return AnalysisResult(summary=summary,device_info={"type":"cuda"})


def intersecting(vector, rect):
    for tile in vector["tiles"]:
        x,y,r,b = tile["core"]
        if not rect or (x<rect[2] and y<rect[3] and r>rect[0] and b>rect[1]):
            yield tile


def instances(job, vector, rect=None, preview=False):
    if "tiles" not in vector:
        yield from vector.get("instances",[])
        return
    root = Path(job.artifact_dir)/"blocks"
    for tile in intersecting(vector,rect):
        rows = tile["sample"] if preview else cooperative.read_block(root,tile["index"])["data"]["instances"]
        for row in rows:
            x,y = row["centroid"]
            if not rect or rect[0]<=x<rect[2] and rect[1]<=y<rect[3]:
                yield row


def viewport(job, vector, box=None):
    if not vector or "tiles" not in vector:
        return vector
    rect = None
    if box:
        try:
            x,y,w,h = map(float, box.split(","))
            if not all(map(math.isfinite, [x,y,w,h,x+w,y+h])) or w<=0 or h<=0:
                raise ValueError
            rect = (x,y,x+w,y+h)
        except ValueError:
            raise AppError("INVALID_SCOPE","视野坐标无效",422)
    tiles = list(intersecting(vector,rect))
    preview = len(tiles)>16
    # The full saved geometry remains on disk. Bound browser and API memory.
    selected = []
    stride = 1
    for i, row in enumerate(instances(job, vector, rect, preview)):
        if i % stride == 0:
            selected.append(row)
        if len(selected) > 6000:
            selected = selected[::2]
            stride *= 2
    return dict(types=vector["types"],slide_id=vector["slide_id"],coordinate_space="level0_px",
                instances=selected,tiled=True,sampled=preview or stride>1)
