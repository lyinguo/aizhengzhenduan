"""细胞核实例分割与分型。

主模型：SAM ViT-B（Apache-2.0，开源），以苏木素通道的局部极大值作为点提示，
批量预测实例掩膜，再提取轮廓并按形态学特征分型。
兜底：权重缺失时使用经典分水岭（会在结果中如实标注）。
"""
from __future__ import annotations

import math
import time

import numpy as np
from PIL import Image
from skimage.feature import peak_local_max
from skimage.measure import approximate_polygon, find_contours, regionprops
from skimage.segmentation import watershed

from app.services.analysis.base import AnalysisContext, AnalysisResult, roi_bounds, write_json
from app.services.model_zoo import ModelNotAvailable, get_sam_predictor
from app.services.slide_io import get_reader

ALGORITHM_VERSION = "1.0.0"
MAX_REGION_PIXELS = 4_000_000
MAX_INSTANCES = 3000
WINDOW = 1024
WINDOW_OVERLAP = 96

NUCLEI_TYPES = [
    {"key": "tumor", "label": "肿瘤细胞核", "color": "#D64550"},
    {"key": "lymphocyte", "label": "淋巴细胞核", "color": "#F2A03D"},
    {"key": "stromal", "label": "基质细胞核", "color": "#3E8EDE"},
    {"key": "other", "label": "其他细胞核", "color": "#9CCC65"},
]

# Ruifrok-Johnston H&E 染色矩阵
STAIN_MATRIX = np.array(
    [
        [0.650, 0.704, 0.286],
        [0.072, 0.990, 0.105],
        [0.268, 0.570, 0.776],
    ],
    dtype=np.float32,
)


def hematoxylin_channel(rgb: np.ndarray) -> np.ndarray:
    od = -np.log((rgb.astype(np.float32) + 1.0) / 256.0)
    od = od.reshape(-1, 3)
    conc = np.linalg.lstsq(STAIN_MATRIX.T, od.T, rcond=None)[0]
    h = conc[0].reshape(rgb.shape[:2])
    return np.clip(h, 0, None)


def detect_seeds(h_channel: np.ndarray, min_distance: int = 9, threshold: float = 0.12) -> np.ndarray:
    from scipy.ndimage import gaussian_filter

    smooth = gaussian_filter(h_channel, sigma=2.0)
    coords = peak_local_max(
        smooth,
        min_distance=min_distance,
        threshold_abs=threshold,
        exclude_border=False,
    )
    return coords  # (N, 2) -> (row, col)


def _iou(a: np.ndarray, b: np.ndarray) -> float:
    inter = np.logical_and(a, b).sum()
    union = np.logical_or(a, b).sum()
    return float(inter / union) if union else 0.0


def _sam_instances(window: np.ndarray, seeds: np.ndarray, predictor) -> list[tuple[np.ndarray, float]]:
    import torch

    if len(seeds) == 0:
        return []
    predictor.set_image(window)
    results: list[tuple[np.ndarray, float]] = []
    batch = 16
    for i in range(0, len(seeds), batch):
        chunk = seeds[i : i + batch]
        coords = np.stack([chunk[:, 1], chunk[:, 0]], axis=1).astype(np.float32)
        transformed = predictor.transform.apply_coords(coords, window.shape[:2])
        torch_coords = torch.as_tensor(transformed, dtype=torch.float32, device=predictor.device)[:, None, :]
        torch_labels = torch.ones((len(coords), 1), dtype=torch.int, device=predictor.device)
        with torch.inference_mode():
            masks, scores, _ = predictor.predict_torch(
                point_coords=torch_coords,
                point_labels=torch_labels,
                multimask_output=True,
            )
        best = scores.argmax(dim=1)
        masks_np = masks[torch.arange(len(best)), best].cpu().numpy().astype(bool)
        scores_np = scores[torch.arange(len(best)), best].cpu().numpy()
        for mask, score in zip(masks_np, scores_np):
            results.append((mask, float(score)))
    return results


def _watershed_instances(window: np.ndarray, seeds: np.ndarray, h_channel: np.ndarray) -> list[tuple[np.ndarray, float]]:
    from scipy.ndimage import gaussian_filter

    mask = h_channel > 0.08
    markers = np.zeros(window.shape[:2], dtype=np.int32)
    for idx, (r, c) in enumerate(seeds, start=1):
        markers[r, c] = idx
    labels = watershed(-gaussian_filter(h_channel, 1.0), markers, mask=mask)
    out: list[tuple[np.ndarray, float]] = []
    for prop in regionprops(labels):
        if prop.area < 12:
            continue
        out.append((labels == prop.label, 0.5))
    return out


def _classify(area_px: float, circularity: float, eccentricity: float, h_mean: float, mpp: float | None) -> str:
    area_um2 = area_px * (mpp**2) if mpp else None
    if area_um2 is not None:
        if area_um2 < 28 and h_mean > 0.25:
            return "lymphocyte"
        if area_um2 > 60 and circularity < 0.78:
            return "tumor"
    else:
        if area_px < 180 and h_mean > 0.25:
            return "lymphocyte"
        if area_px > 420 and circularity < 0.78:
            return "tumor"
    if eccentricity > 0.88:
        return "stromal"
    return "other"


def run(ctx: AnalysisContext) -> AnalysisResult:
    from app.core.config import get_settings
    if get_settings().hovernext_base_url:
        from app.services.analysis import hovernext
        return hovernext.run(ctx)
    reader = get_reader(str(ctx.slide_path))
    bounds = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    x0, y0, x1, y1 = bounds
    region_w, region_h = x1 - x0, y1 - y0
    if region_w <= 0 or region_h <= 0:
        raise RuntimeError("NO_VALID_CELLS")
    if region_w * region_h > MAX_REGION_PIXELS:
        raise RuntimeError("SCOPE_TOO_LARGE")

    scale = 1.0
    if region_w * region_h > 1_200_000:
        scale = math.sqrt(1_200_000 / (region_w * region_h))
        scale = max(0.25, round(scale, 2))

    region = reader.read_region(x0, y0, region_w, region_h, 0)
    if scale != 1.0:
        region = np.asarray(
            Image.fromarray(region).resize(
                (max(1, int(region_w * scale)), max(1, int(region_h * scale))), Image.LANCZOS
            )
        )
    t0 = time.monotonic()

    use_sam = True
    predictor = None
    try:
        predictor = get_sam_predictor(ctx.device)
    except ModelNotAvailable:
        if ctx.device == "cuda":
            raise
        use_sam = False
    ctx.write_log(f"细胞核分割模型：{'SAM ViT-B' if use_sam else '经典分水岭（未下载 SAM 权重）'}")

    instances: list[dict] = []
    nuclei_mask = np.zeros(region.shape[:2], dtype=bool)
    step = WINDOW - WINDOW_OVERLAP
    total_windows = int(math.ceil(region.shape[0] / step) * math.ceil(region.shape[1] / step))
    done = 0

    for wy in range(0, region.shape[0], step):
        for wx in range(0, region.shape[1], step):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            win = region[wy : wy + WINDOW, wx : wx + WINDOW]
            if win.shape[0] < 32 or win.shape[1] < 32:
                done += 1
                continue
            h_channel = hematoxylin_channel(win)
            seeds = detect_seeds(h_channel)
            max_seeds = int(ctx.params.get("max_seeds_per_window", 600))
            if len(seeds) > max_seeds:
                # 按苏木素强度保留最显著的前 N 个种子，控制单窗口推理时间
                strength = h_channel[seeds[:, 0], seeds[:, 1]]
                keep = np.argsort(-strength)[:max_seeds]
                seeds = seeds[keep]
            if use_sam and predictor is not None:
                raw = _sam_instances(win, seeds, predictor)
            else:
                raw = _watershed_instances(win, seeds, h_channel)

            kept: list[tuple[np.ndarray, float, tuple[int, int, int, int]]] = []
            for mask, score in sorted(raw, key=lambda item: item[1], reverse=True):
                if score < (0.62 if use_sam else 0.0):
                    continue
                ys, xs = np.nonzero(mask)
                if len(xs) < 10:
                    continue
                bbox = (int(ys.min()), int(xs.min()), int(ys.max()), int(xs.max()))
                area = len(xs)
                if area < 12 or area > 9000:
                    continue
                conflict = False
                for kmask, _, kbbox in kept:
                    if (
                        bbox[1] > kbbox[3]
                        or bbox[3] < kbbox[1]
                        or bbox[0] > kbbox[2]
                        or bbox[2] < kbbox[0]
                    ):
                        continue
                    if _iou(mask, kmask) > 0.35:
                        conflict = True
                        break
                if conflict:
                    continue
                kept.append((mask, score, bbox))

            for mask, score, (by0, bx0, by1, bx1) in kept:
                crop = mask[by0 : by1 + 1, bx0 : bx1 + 1]
                contours = find_contours(crop.astype(np.float32), 0.5)
                if not contours:
                    continue
                contour = max(contours, key=len)
                contour = approximate_polygon(contour, tolerance=1.2)
                if len(contour) < 4:
                    continue
                props = regionprops(crop.astype(np.uint8))[0]
                area_px = float(props.area) / (scale**2)
                perimeter = float(props.perimeter) or 1.0
                circularity = float(4 * math.pi * props.area / (perimeter**2))
                eccentricity = float(props.eccentricity)
                h_mean = float(h_channel[by0 : by1 + 1, bx0 : bx1 + 1][crop].mean()) if crop.any() else 0.0
                pts = [
                    [
                        round(x0 + (wx + bx0 + pt[1]) / scale, 2),
                        round(y0 + (wy + by0 + pt[0]) / scale, 2),
                    ]
                    for pt in contour
                ]
                type_key = _classify(area_px, circularity, eccentricity, h_mean, ctx.mpp_x)
                instances.append(
                    {
                        "points": pts,
                        "area_px": round(area_px, 2),
                        "area_um2": round(area_px * (ctx.mpp_x**2), 2) if ctx.mpp_x else None,
                        "circularity": round(circularity, 3),
                        "eccentricity": round(eccentricity, 3),
                        "hematoxylin": round(h_mean, 3),
                        "score": round(score, 3),
                        "type": type_key,
                        "centroid": [
                            round(x0 + (wx + bx0 + props.centroid[1]) / scale, 2),
                            round(y0 + (wy + by0 + props.centroid[0]) / scale, 2),
                        ],
                    }
                )
                nuclei_mask[wy + by0 : wy + by1 + 1, wx + bx0 : wx + bx1 + 1] |= crop
            done += 1
            ctx.report("compute", done, total_windows)

    truncated = False
    if len(instances) > MAX_INSTANCES:
        instances.sort(key=lambda item: item["score"], reverse=True)
        instances = instances[:MAX_INSTANCES]
        truncated = True

    counts = {t["key"]: 0 for t in NUCLEI_TYPES}
    for inst in instances:
        counts[inst["type"]] = counts.get(inst["type"], 0) + 1
    total = len(instances)
    region_area_px = region_w * region_h
    area_mm2 = region_area_px * (ctx.mpp_x**2) / 1e6 if ctx.mpp_x else None

    summary = {
        "kind": "nuclei_segmentation",
        "algorithm_version": f"nuclei_sam@{ALGORITHM_VERSION}" if use_sam else f"nuclei_watershed@{ALGORITHM_VERSION}",
        "result_name": "细胞核分割与分型",
        "model": "SAM ViT-B" if use_sam else "经典分水岭",
        "slide_id": ctx.slide_id,
        "scope": ctx.roi or {"type": "whole_slide"},
        "region": {"x": x0, "y": y0, "width": region_w, "height": region_h},
        "scale": scale,
        "total_nuclei": total,
        "counts": [
            {
                "key": t["key"],
                "label": t["label"],
                "color": t["color"],
                "count": counts.get(t["key"], 0),
                "percent": round(counts.get(t["key"], 0) / total * 100, 2) if total else 0.0,
            }
            for t in NUCLEI_TYPES
        ],
        "density_per_mm2": round(total / area_mm2, 1) if area_mm2 else None,
        "region_area_mm2": round(area_mm2, 3) if area_mm2 else None,
        "truncated": truncated,
        "device": {"type": ctx.device},
        "elapsed_seconds": round(time.monotonic() - t0, 3),
        "note": "实例轮廓以像素中心投影回 level 0；分型依据形态学规则，仅供科研参考。",
    }

    from app.services.nuclear_area import nuclear_area_statistics
    summary.update(nuclear_area_statistics(instances, NUCLEI_TYPES))
    write_json(
        ctx.artifact_dir / "nuclei.json",
        {
            "coordinate_space": "level0_px",
            "slide_id": ctx.slide_id,
            "types": NUCLEI_TYPES,
            "instances": instances,
        },
    )
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(
        ctx.artifact_dir / "manifest.json",
        {
            "schema_version": 1,
            "summary": "summary.json",
            "vector": "nuclei.json",
            "overlay": None,
            "coordinate_space": "level0_px",
            "slide": {"id": ctx.slide_id, "width": ctx.width0, "height": ctx.height0},
        },
    )
    return AnalysisResult(summary=summary, overlay=None, device_info={"type": ctx.device})
