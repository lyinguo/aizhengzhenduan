"""Bounded HoVer-NeXt WSI inference. Each core owns its centroids in level-0 pixels."""
from collections import Counter
from contextlib import contextmanager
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
from app.services.slide_io import get_reader
from app.services.nuclear_area import nuclear_area_statistics
from . import cooperative, hovernext
from .base import AnalysisResult, write_json


def windows(width, height, mx, my, profile, limit):
    _, target, source_max, inference_max = hovernext.CONTRACTS[profile]
    scale = max(mx, my)/target if mx and my else 1.
    # Leave room for adjacent tissue on all four sides before watershed.
    edge = min(math.isqrt(min(limit, source_max)), int(math.isqrt(inference_max)/scale), 4096)
    halo = min(max(1, round(224/scale)), edge//8)
    step = min(round(1344/scale), edge-2*halo)
    if step < 64:
        raise ValueError("细胞模型像素尺度或分块配置超出支持范围")
    for y in range(0, height, step):
        for x in range(0, width, step):
            right, bottom = min(x+step,width), min(y+step,height)
            yield ((x,y,right,bottom), (max(0,x-halo),max(0,y-halo),
                                        min(width,right+halo),min(height,bottom+halo)))


def receive(sock, n):
    output = bytearray()
    while len(output) < n:
        chunk = sock.recv(min(n-len(output), 1024*1024))
        if not chunk:
            raise EOFError
        output.extend(chunk)
    return output


@contextmanager
def predictor(settings, params):
    """Start lazily (helpers may find no work); zero CPU inference fallback."""
    weights = settings.models_path / "presets" / params["preset"] / "pretrained/model.pth"
    if not weights.is_file():
        raise RuntimeError("未找到本地 GPU 细胞核权重")
    args = [sys.executable, "/opt/hovernext/gpu_predict.py", str(weights),
            settings.hovernext_profile, json.dumps(dict(params, stream=True))]
    with tempfile.TemporaryFile() as errors:
        parent, child = socket.socketpair()
        parent.settimeout(300)
        proc = None
        def predict(rgb):
            nonlocal proc
            if proc is None:
                proc = subprocess.Popen(args, stdin=child, stdout=child, stderr=errors)
                child.close()
            h,w = rgb.shape[:2]
            try:
                parent.sendall(struct.pack(">II",w,h)+rgb.tobytes())
                size, = struct.unpack(">I",receive(parent,4))
                if not 0 < size <= 128*1024**2:
                    raise RuntimeError("细胞核分块结果长度异常")
                return json.loads(receive(parent,size))
            except (EOFError, OSError) as exc:
                errors.seek(0)
                error = errors.read().decode(errors="replace").strip().splitlines()
                raise RuntimeError("GPU 细胞核分块失败 " + (error[-1][:250] if error else str(exc))) from exc
        try:
            yield predict
        finally:
            parent.close()
            child.close()
            if proc:
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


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
    if ctx.device != "cuda" or ctx.roi:
        raise RuntimeError("整片细胞分析仅支持 GPU 全片任务")
    settings = get_settings()
    profile = settings.hovernext_profile
    mx,my = ctx.mpp_x,ctx.mpp_y
    work = list(windows(ctx.width0,ctx.height0,mx,my,profile,settings.hovernext_max_pixels))
    params = {"mpp_x":mx,"mpp_y":my,"preset":Path(ctx.local_weights).parent.parent.name
              if ctx.local_weights else "nuclei_segmentation"}
    start = time.monotonic()
    reader = get_reader(str(ctx.slide_path))
    with predictor(settings,params) as infer:
        def compute(i):
            core, rect = work[i]
            x,y,r,b = rect
            hovernext.validate_region(r-x,b-y,mx,my,profile,settings.hovernext_max_pixels)
            rgb = reader.read_region(x,y,r-x,b-y,0)[:,:,:3]
            if rgb.shape != (b-y,r-x,3):
                raise RuntimeError("细胞核分块读取不完整")
            data = infer(rgb)
            cells = project(data,core,rect,mx,my,profile,params["preset"])
            for j,row in enumerate(cells):
                row["id"] = i*20000+j+1
            return dict(core=core,instances=cells,types=data["types"],model=data["model"],
                        warnings=data.get("warnings",[]))
        cooperative.process(ctx,len(work),compute,[params,profile,ctx.width0,ctx.height0,work[0]])
    if ctx.assisting:
        return
    return merge(ctx,work,start)


def merge(ctx, work, start):
    root = ctx.artifact_dir / "blocks"
    head = cooperative.read_block(root,0)["data"]
    workers = Counter()
    tiles = []
    def stream():
        for i,(core,_) in enumerate(work):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            chunk = cooperative.read_block(root,i)
            data = chunk["data"]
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
    for key in ("inference_size","actual_scale"):
        model.pop(key,None)
    name = hovernext.PROFILES[model["weights_sha256"]][0]
    area = ctx.width0*ctx.height0*ctx.mpp_x*ctx.mpp_y/1e6 if ctx.mpp_x and ctx.mpp_y else None
    summary.update(kind="nuclei_segmentation",algorithm_version=f"hovernext-{name}@cuda256-center224-v1",
        result_name="整片细胞核分割与分型",model=model,scope={"type":"whole_slide"},
        region=dict(x=0,y=0,width=ctx.width0,height=ctx.height0),region_area_mm2=area,
        density_per_mm2=round(summary["total_nuclei"]/area,3) if area else None,
        warnings=head["warnings"],truncated=False,elapsed_seconds=round(time.monotonic()-start,3),
        gpu_blocks=dict(workers),tiling=dict(chunks=len(work),completed_chunks=sum(workers.values()),
        ownership="centroid_half_open",coverage=1,source_pixels=ctx.width0*ctx.height0),
        note="全片按中心点归属分块统计。轮廓按视野加载，跨块边缘可能有误差。跨器官效果尚未验收。")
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
        from app.core.errors import AppError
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
