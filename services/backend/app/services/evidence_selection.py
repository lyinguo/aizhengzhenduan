"""Select review windows from saved predictions; never substitute an arbitrary center."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

from app.services.jobview import read_vector
from app.services.scoped_results import bounds, _histogram
from app.services.tiles import load_manifest

MAX_SCORE_CELLS = 500_000
TUMOR_LABELS = {"tumor", "tumour", "cancer", "malignant", "adenocarcinoma", "tumor epithelium",
                "colorectal adenocarcinoma epithelium", "肿瘤", "癌组织", "肿瘤上皮"}


def _window_sums(array: np.ndarray, height: int, width: int) -> np.ndarray:
    integral = np.pad(array.astype(np.float64), ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    return integral[height:, width:] - integral[:-height, width:] - integral[height:, :-width] + integral[:-height, :-width]


def _geometry(x: float, y: float, size: tuple[int, int], area: tuple) -> dict:
    x0, y0, x1, y1 = area
    width, height = size
    x = min(max(int(round(x)), math.ceil(x0)), math.floor(x1) - width)
    y = min(max(int(round(y)), math.ceil(y0)), math.floor(y1) - height)
    return {"min_x": x, "min_y": y, "max_x": x + width, "max_y": y + height}


def _target(job, overlay: dict, summary: dict) -> tuple[set[int] | None, str, str]:
    if overlay.get("type") == "heatmap":
        return None, "positive_area_fraction", "按已保存概率图选择阳性预测像素占比最高的复核窗口，阈值为0.5。"
    if job.kind == "tissue_mask":
        return set(), "foreground_area_fraction", "按已保存组织掩码选择前景覆盖最高的窗口；该图只代表组织复核区域。"
    legend = overlay.get("legend", [])
    positive = str((job.result_json or {}).get("positive_label") or "").casefold()
    targets = {int(row["key"]) for row in legend if str(row.get("key", "")).isdigit() and
               (str(row.get("label", "")).casefold() == positive or str(row.get("label", "")).casefold() in TUMOR_LABELS)}
    if targets:
        if job.kind == "fine_tissue":
            return targets, "predicted_tumor_patch_fraction", "按原生分类图块选择肿瘤预测图块数量占比最高的窗口，不代表逐像素分割或病理真值。"
        return targets, "predicted_tumor_area_fraction", "按原生分类标签选择肿瘤预测像素面积占比最高的窗口，不代表病理真值。"
    distribution = summary.get("distribution", [])
    dominant = next((row for row in distribution if (row.get("pixels") or row.get("cells") or 0) > 0), None)
    if dominant:
        targets = {int(row["key"]) for row in legend if row.get("label") == dominant.get("label") and str(row.get("key", "")).isdigit()}
    return targets, "dominant_predicted_tissue_fraction", "未提供肿瘤类别，按当前范围占比最高的已分类组织选择复核窗口，不作病灶定位。"


def _raster(job, slide, scope: dict, summary: dict, overlay: dict, area: tuple, size: tuple[int, int]) -> dict | None:
    ds = float(overlay.get("downsample") or max(slide.width0 / overlay["width"], slide.height0 / overlay["height"]))
    x0, y0, x1, y1 = area
    ox, oy = float(overlay.get("origin_x", 0)), float(overlay.get("origin_y", 0))
    gx0, gy0 = max(0, int((x0 - ox) // ds)), max(0, int((y0 - oy) // ds))
    gx1, gy1 = min(int(overlay["width"]), math.ceil((x1 - ox) / ds)), min(int(overlay["height"]), math.ceil((y1 - oy) / ds))
    if gx1 <= gx0 or gy1 <= gy0:
        return None
    native_w, native_h = gx1 - gx0, gy1 - gy0
    stride = max(1, math.ceil(math.sqrt(native_w * native_h / MAX_SCORE_CELLS)))
    width, height = math.ceil(native_w / stride), math.ceil(native_h / stride)
    positive = np.zeros(width * height, dtype=np.float64)
    count = np.zeros_like(positive)
    probability = np.zeros_like(positive)
    targets, metric, description = _target(job, overlay, summary)
    if targets is not None and not targets and job.kind != "tissue_mask":
        return None
    ts = int(overlay.get("tile_size", 254))
    for ty in range(gy0 // ts, math.ceil(gy1 / ts)):
        for tx in range(gx0 // ts, math.ceil(gx1 / ts)):
            path = Path(job.artifact_dir) / "overlay" / str(overlay["max_level"]) / f"{tx}_{ty}.png"
            if not path.is_file():
                continue
            with Image.open(path) as image:
                raw = np.asarray(image.convert("L"))
                left, top = max(gx0, tx * ts), max(gy0, ty * ts)
                right, bottom = min(gx1, tx * ts + raw.shape[1]), min(gy1, ty * ts + raw.shape[0])
                if right <= left or bottom <= top:
                    continue
                crop = raw[top - ty * ts:bottom - ty * ts, left - tx * ts:right - tx * ts]
                indices = (((np.arange(top, bottom) - gy0) // stride)[:, None] * width +
                           ((np.arange(left, right) - gx0) // stride)[None, :]).ravel()
                values = crop >= 128 if targets is None else crop > 0 if job.kind == "tissue_mask" else np.isin(crop, list(targets))
                positive += np.bincount(indices, weights=values.ravel(), minlength=width * height)
                count += np.bincount(indices, minlength=width * height)
                if targets is None:
                    probability += np.bincount(indices, weights=crop.ravel() / 255.0, minlength=width * height)
    if not positive.any():
        return None
    ww = min(width, max(1, math.ceil(size[0] / ds / stride)))
    wh = min(height, max(1, math.ceil(size[1] / ds / stride)))
    measured = _window_sums(count.reshape(height, width), wh, ww)
    hits = _window_sums(positive.reshape(height, width), wh, ww)
    expected = np.minimum(stride, native_h - np.arange(height) * stride)[:, None] * np.minimum(stride, native_w - np.arange(width) * stride)[None, :]
    complete = measured >= _window_sums(expected, wh, ww) - 0.001
    fractions = np.divide(hits, measured, out=np.zeros_like(hits), where=measured > 0)
    objective = fractions.copy()
    if targets is None:
        prob = _window_sums(probability.reshape(height, width), wh, ww)
        objective += np.divide(prob, measured, out=np.zeros_like(prob), where=measured > 0) * 1e-7
    objective[~complete] = -1
    if not np.any(complete & (hits > 0)):
        return None
    row, column = np.unravel_index(int(objective.argmax()), objective.shape)
    base_x, base_y = ox + (gx0 + column * stride) * ds, oy + (gy0 + row * stride) * ds
    offsets = (0, -stride * ds / 2, stride * ds / 2) if stride > 1 else (0,)
    best = None
    seen = set()
    for dx in offsets:
        for dy in offsets:
            geometry = _geometry(base_x + dx, base_y + dy, size, area)
            key = tuple(geometry.values())
            if key in seen:
                continue
            seen.add(key)
            hist, sampling = _histogram(job, overlay, {"type": "roi", "geometry": geometry}, slide)
            if sampling["missing_pixels"] or not hist.sum():
                continue
            selected = hist[128:].sum() if targets is None else hist[1:].sum() if job.kind == "tissue_mask" else sum(hist[i] for i in targets)
            score = float(selected / hist.sum())
            if selected and (best is None or score > best[0]):
                best = (score, geometry)
    if best is None:
        return None
    score, geometry = best
    return {"geometry": geometry, "method": "native_prediction_window_max_v1", "description": description,
            "metric": metric, "score": round(score, 6), "score_unit": "fraction",
            "source_job_id": job.id, "source_scope": scope, "analysis_downsample": ds,
            "selection_grid_stride": stride, "target_label_ids": sorted(targets) if targets is not None else None,
            "probability_threshold": 0.5 if targets is None else None,
            "limitation": "基于既有模型预测选取，不保证临床病灶代表性；排序在注明的分析分辨率上完成。"}


def _nuclei(job, scope: dict, area: tuple, size: tuple[int, int]) -> dict | None:
    vector = read_vector(job) or {}
    x0, y0, x1, y1 = area
    from app.services.analysis.tiled_nuclei import instances
    def points(rect):
        for row in instances(job,vector,rect):
            p = row.get("centroid", [])
            if len(p)>=2 and rect[0]<=p[0]<rect[2] and rect[1]<=p[1]<rect[3]:
                yield p
    # A bounded density grid avoids a quadratic scan over detected nuclei.
    step = max(1, min(size) / 8)
    width, height = math.ceil((x1 - x0) / step), math.ceil((y1 - y0) / step)
    stride = max(1, math.ceil(math.sqrt(width * height / MAX_SCORE_CELLS)))
    step *= stride
    width, height = math.ceil((x1 - x0) / step), math.ceil((y1 - y0) / step)
    hist = np.zeros((height, width), dtype=np.int32)
    for p in points(area):
        hist[min(height - 1, int((p[1] - y0) / step)), min(width - 1, int((p[0] - x0) / step))] += 1
    ww, wh = min(width, max(1, math.ceil(size[0] / step))), min(height, max(1, math.ceil(size[1] / step)))
    if not hist.any():
        return None
    counts = _window_sums(hist, wh, ww)
    row, column = np.unravel_index(int(counts.argmax()), counts.shape)
    geometry = _geometry(x0 + column * step, y0 + row * step, size, area)
    exact_count = sum(1 for _ in points((geometry["min_x"],geometry["min_y"],geometry["max_x"],geometry["max_y"])))
    if not exact_count:
        return None
    return {"geometry": geometry,
            "method": "nuclear_centroid_density_max_v1", "metric": "nuclei_in_window", "score": exact_count,
            "score_unit": "count", "source_job_id": job.id, "source_scope": scope, "selection_grid_stride": step,
            "description": "按已保存实例质心选择细胞核密集的复核窗口；不据此断言肿瘤。",
            "limitation": "细胞类型和分割质量取决于来源模型，密集窗口不等于代表性病灶。"}


def select_evidence(job, slide, scope: dict, summary: dict) -> dict | None:
    if summary.get("statistics_unavailable"):
        return None
    area = bounds(scope, slide.width0, slide.height0)
    size = (min(1024, math.floor(area[2]) - math.ceil(area[0])), min(1024, math.floor(area[3]) - math.ceil(area[1])))
    if min(size) <= 0:
        return None
    if job.kind == "nuclei_segmentation":
        return _nuclei(job, scope, area, size)
    overlay = load_manifest(job.artifact_dir or "").get("overlay")
    return _raster(job, slide, scope, summary, overlay, area, size) if overlay and overlay.get("type") != "rgb" else None
