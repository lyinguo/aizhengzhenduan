"""HTTP client for the separately licensed private HoVer-NeXt research program."""
from copy import deepcopy
from io import BytesIO
import math
import time

import httpx
from PIL import Image

from app.core.config import get_settings
from app.services.analysis.base import AnalysisResult, roi_bounds, write_json
from app.services.slide_io import get_reader
from app.services.nuclear_area import nuclear_area_statistics

CHECKPOINT = "0c75821cfc2a0a49f7f75ebb57a4e4842f9ddd67798841180a6e3d8091261ed0"
TYPE_KEYS = ["neoplastic", "inflammatory", "connective", "dead", "epithelial"]
LIZARD_CHECKPOINT = "606f3f99c29d247c3c23ede4ca6751d9d413bf790fbf61f7c92fb6ec8d56d9fa"
LIZARD_KEYS = ["neutrophil", "epithelial-cell", "lymphocyte", "plasma-cell", "eosinophil", "connective-tissue-cell", "mitosis"]
PROFILES = {CHECKPOINT: ("pannuke-tiny-fold1", TYPE_KEYS), LIZARD_CHECKPOINT: ("lizard-mitosis-tiny", LIZARD_KEYS)}
CONTRACTS = {"pannuke": (CHECKPOINT, .25, 4_000_000, 4_000_000),
             "lizard-mitosis": (LIZARD_CHECKPOINT, .5, 32_000_000, 8_000_000)}


def validate_region(width, height, mpp_x, mpp_y, profile_name, max_pixels):
    if profile_name not in CONTRACTS:
        raise ValueError("未核准的细胞模型配置")
    _, target, source_max, inference_max = CONTRACTS[profile_name]
    if min(width, height) <= 0 or width * height > min(source_max, max_pixels):
        raise ValueError("细胞分析范围超过模型输入上限，请选择较小ROI")
    scaled = (max(1, round(width*mpp_x/target)), max(1, round(height*mpp_y/target))) if mpp_x and mpp_y else (width, height)
    if scaled[0] * scaled[1] > inference_max:
        raise ValueError("细胞分析按像素尺度转换后超过推理上限，请选择较小ROI")
    return scaled


def validate_prediction(data, width, height):
    digest = data.get("model", {}).get("weights_sha256")
    if digest not in PROFILES:
        raise RuntimeError("细胞模型返回的检查点摘要不匹配")
    type_keys = PROFILES[digest][1]
    if [row.get("key") for row in data.get("types", [])] != type_keys:
        raise RuntimeError("细胞模型类别映射不匹配")
    instances = deepcopy(data.get("instances", []))
    if len(instances) > 20000:
        raise RuntimeError("细胞实例数量超出范围")
    for row in instances:
        if row.get("type") not in type_keys or not (0 <= row.get("score", -1) <= 1):
            raise RuntimeError("细胞分类结果无效")
        if not (math.isfinite(float(row.get("area_px", 0))) and row["area_px"] > 0):
            raise RuntimeError("细胞面积无效")
        for point in [row.get("centroid", []), *row.get("points", [])]:
            if len(point) != 2 or not all(math.isfinite(float(v)) for v in point):
                raise RuntimeError("细胞坐标无效")
            if not (-1 <= point[0] <= width + 1 and -1 <= point[1] <= height + 1):
                raise RuntimeError("细胞坐标超出分析区域")
            point[0], point[1] = max(0, min(width, point[0])), max(0, min(height, point[1]))
        if len(row.get("points", [])) < 4:
            raise RuntimeError("细胞轮廓不完整")
    return instances


def run(ctx):
    settings = get_settings()
    if not settings.research_models_enabled or not settings.hovernext_base_url:
        raise RuntimeError("未启用真实研究细胞模型，不使用规则替代其分型结果")
    if ctx.params.get("_whole_slide_streaming") and (not ctx.roi or ctx.roi.get("type") == "rectangle"):
        from . import tiled_nuclei
        return tiled_nuclei.run(ctx)
    if ctx.roi and ctx.roi.get("type") == "polygon":
        raise RuntimeError("细胞模型目前支持矩形 ROI")
    x0, y0, x1, y1 = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    width, height = x1-x0, y1-y0
    validate_region(width, height, ctx.mpp_x, ctx.mpp_y, settings.hovernext_profile, settings.hovernext_max_pixels)
    if ctx.cancelled():
        raise RuntimeError("CANCELLED")
    rgb = get_reader(str(ctx.slide_path)).read_region(x0, y0, width, height, 0)[:, :, :3]
    image = BytesIO(); Image.fromarray(rgb).save(image, "PNG")
    params = {key: value for key, value in (("mpp_x", ctx.mpp_x), ("mpp_y", ctx.mpp_y)) if value}
    if getattr(ctx, "local_weights", None):
        from pathlib import Path
        params["preset"] = Path(ctx.local_weights).parent.parent.name
    start = time.monotonic()
    if ctx.device == "cuda":
        data = gpu_predict(settings, image.getvalue(), params)
    else:
        data = service_predict(settings, image.getvalue(), params)
    if ctx.cancelled():
        raise RuntimeError("CANCELLED")
    return save_prediction(ctx, data, params, width, height, x0, y0, settings, start)


def gpu_predict(settings, png, params):
    # Keep the private research engine in a separate process under this GPU's lease.
    import subprocess
    import sys
    import json
    folder = params.get("preset", "nuclei_segmentation")
    weights = settings.models_path / "presets" / folder / "pretrained/model.pth"
    if not weights.is_file():
        raise RuntimeError("未找到本地 GPU 细胞核权重，请检查预置模型目录")
    args = [sys.executable, "/opt/hovernext/gpu_predict.py", str(weights),
            settings.hovernext_profile, json.dumps(params)]
    proc = subprocess.run(args, input=png, capture_output=True, timeout=300)
    if proc.returncode:
        error = proc.stderr.decode(errors="replace").strip().splitlines()
        raise RuntimeError("GPU 细胞核推理失败 " + (error[-1][:250] if error else str(proc.returncode)))
    return json.loads(proc.stdout)


def service_predict(settings, png, params):
    try:
        response = httpx.post(settings.hovernext_base_url.rstrip("/") + "/infer", content=png,
                              params=params, headers={"Content-Type": "application/octet-stream"}, timeout=180)
        response.raise_for_status()
        return response.json()
    except httpx.HTTPStatusError as exc:
        raise RuntimeError("真实细胞模型请求失败：" + exc.response.text[:300]) from exc
    except (httpx.HTTPError, ValueError) as exc:
        raise RuntimeError("真实细胞模型服务不可用；不会回退为规则分型") from exc


def save_prediction(ctx, data, params, width, height, x0, y0, settings, start):
    if "preset" in params and data.get("preset") != params["preset"]:
        raise RuntimeError("本地细胞服务未确认选定的模型目录")
    instances = validate_prediction(data, width, height)
    if data["model"]["weights_sha256"] != CONTRACTS[settings.hovernext_profile][0]:
        raise RuntimeError("细胞服务返回的模型与当前任务配置不符")
    for row in instances:
        for point in [row["centroid"], *row["points"]]:
            point[0] = round(point[0] + x0, 3); point[1] = round(point[1] + y0, 3)
        row["area_um2"] = round(row["area_px"] * ctx.mpp_x * ctx.mpp_y, 3) if ctx.mpp_x and ctx.mpp_y else None
    profile_name, type_keys = PROFILES[data["model"]["weights_sha256"]]
    counts = {key: sum(row["type"] == key for row in instances) for key in type_keys}
    total = len(instances)
    area_mm2 = width * height * ctx.mpp_x * ctx.mpp_y / 1e6 if ctx.mpp_x and ctx.mpp_y else None
    summary = {"kind": "nuclei_segmentation", "algorithm_version": f"hovernext-{profile_name}@{ctx.device}256-center224-v1",
        "result_name": "七类细胞核分割与分型" if len(type_keys) == 7 else "五类细胞核分割与分型", "model": data["model"], "scope": ctx.roi or {"type": "whole_slide"},
        "region": {"x": x0, "y": y0, "width": width, "height": height}, "total_nuclei": total,
        "counts": [{**row, "count": counts[row["key"]], "percent": round(counts[row["key"]]*100/total, 4) if total else 0}
                   for row in data["types"]], "density_per_mm2": round(total/area_mm2, 3) if area_mm2 else None,
        "region_area_mm2": area_mm2, "warnings": data.get("warnings", []), "truncated": False,
        "note": ("真实HoVer-NeXt Lizard-Mitosis分类头判断七类；结直肠训练域之外的效果未验收。" if len(type_keys) == 7 else "真实HoVer-NeXt分类头判断五类细胞；炎性细胞不等于淋巴细胞。") + "分型准确率未验收。",
        "device": {"type": ctx.device}, "elapsed_seconds": round(time.monotonic()-start, 3)}
    summary.update(nuclear_area_statistics(instances, data["types"]))
    write_json(ctx.artifact_dir / "nuclei.json", {"coordinate_space": "level0_px", "slide_id": ctx.slide_id,
        "types": data["types"], "instances": instances})
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(ctx.artifact_dir / "manifest.json", {"schema_version": 1, "summary": "summary.json", "vector": "nuclei.json",
        "overlay": None, "coordinate_space": "level0_px", "slide": {"id": ctx.slide_id, "width": ctx.width0, "height": ctx.height0}})
    ctx.report("compute", 1, 1)
    return AnalysisResult(summary=summary, device_info={"type": ctx.device})
