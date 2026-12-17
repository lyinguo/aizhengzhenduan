"""Recompute published result statistics within the requested level-0 rectangle.

Counts are native *analysis-label* pixels, never advertised as original WSI pixels.
Tiles are streamed; an ROI never reuses a whole-slide distribution.
"""
from __future__ import annotations

from copy import deepcopy
import math
from pathlib import Path

import numpy as np
from PIL import Image

from app.core.errors import AppError
from app.services.jobview import read_vector
from app.services.tiles import load_manifest
from app.services.intensity import intensity_statistics
from app.services.nuclear_area import nuclear_area_statistics


def normalize_scope(scope: dict | None, width: int, height: int) -> dict:
    if not scope or scope.get("type", "whole_slide") == "whole_slide":
        return {"type": "whole_slide"}
    if scope.get("type") not in {"roi", "rect", "rectangle"}:
        raise AppError("INVALID_SCOPE", "仅支持整片或矩形 ROI", 422)
    geometry = scope.get("geometry") or {}
    try:
        values = [float(geometry[k]) for k in ("min_x", "min_y", "max_x", "max_y")]
    except (KeyError, TypeError, ValueError):
        raise AppError("INVALID_SCOPE", "ROI 需要四个有效坐标", 422) from None
    x0, y0, x1, y1 = values
    if not all(math.isfinite(v) for v in values) or not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height):
        raise AppError("INVALID_SCOPE", "ROI 坐标必须位于切片范围内", 422)
    return {"type": "roi", "geometry": dict(zip(("min_x", "min_y", "max_x", "max_y"), values))}


def bounds(scope: dict, width: int, height: int) -> tuple[float, float, float, float]:
    if scope["type"] == "whole_slide":
        return 0, 0, width, height
    g = scope["geometry"]
    return g["min_x"], g["min_y"], g["max_x"], g["max_y"]


def latest_jobs(jobs: list) -> list:
    """One published attempt per kind, in chronological order, without duplicate findings."""
    latest = {}
    for job in sorted(jobs, key=lambda j: (str(j.created_at or ""), j.id)):
        latest[job.kind] = job
    return list(latest.values())


def _histogram(job, overlay: dict, scope: dict, slide, luminance: bool = False) -> tuple[np.ndarray, dict]:
    width, height = int(overlay["width"]), int(overlay["height"])
    ds = float(overlay.get("downsample") or max(slide.width0 / width, slide.height0 / height))
    x0, y0, x1, y1 = bounds(scope, slide.width0, slide.height0)
    if luminance:
        region = overlay.get("source_bounds") or (job.result_json or {}).get("region")
        if region:
            x0, y0 = max(x0, region["x"]), max(y0, region["y"])
            x1, y1 = min(x1, region["x"] + region["width"]), min(y1, region["y"] + region["height"])
    ox, oy = float(overlay.get("origin_x", 0)), float(overlay.get("origin_y", 0))
    gx0, gy0 = min(width, max(0, int((x0 - ox) // ds))), min(height, max(0, int((y0 - oy) // ds)))
    gx1, gy1 = max(0, min(width, math.ceil((x1 - ox) / ds))), max(0, min(height, math.ceil((y1 - oy) / ds)))
    if gx1 <= gx0 or gy1 <= gy0 or x1 <= x0 or y1 <= y0:
        gx1, gy1 = gx0, gy0
    ts = int(overlay.get("tile_size", 254))
    level = int(overlay["max_level"])
    hist = np.zeros(256, dtype=np.int64)
    missing = transparent = 0
    for ty in range(gy0 // ts, math.ceil(gy1 / ts)):
        for tx in range(gx0 // ts, math.ceil(gx1 / ts)):
            left, top = max(gx0, tx * ts), max(gy0, ty * ts)
            right, bottom = min(gx1, (tx + 1) * ts), min(gy1, (ty + 1) * ts)
            path = Path(job.artifact_dir) / "overlay" / str(level) / f"{tx}_{ty}.png"
            if not path.is_file():
                missing += max(0, right - left) * max(0, bottom - top)
                continue
            with Image.open(path) as image:
                arr = np.asarray(image.convert("L"))
                crop = arr[top - ty * ts:bottom - ty * ts, left - tx * ts:right - tx * ts]
                if luminance:
                    alpha = np.asarray(image.convert("RGBA"))[top - ty * ts:bottom - ty * ts, left - tx * ts:right - tx * ts, 3]
                    transparent += int((alpha == 0).sum())
                    crop = crop[alpha > 0]
                hist += np.bincount(crop.ravel(), minlength=256)
    return hist, {"basis": "saved_prediction_luminance_pixels" if luminance else "native_analysis_label_pixels", "downsample": ds,
                  "resolution_note": "统计保存预测图的8位亮度；透明或未分析区域不计入，亮度不代表阳性率或临床概率。" if luminance else "统计分析标签像素；不是原始 WSI 像素或细胞数量。",
                  "transparent_pixels_excluded": transparent,
                  "grid_bounds": [gx0, gy0, gx1, gy1], "missing_pixels": missing}


def _saved_stain_histogram(summary: dict, overlay: dict, slide) -> tuple[np.ndarray, dict] | None:
    """Reuse a verified histogram only at the saved output resolution."""
    width, height = slide.width0, slide.height0
    region = {"x": 0, "y": 0, "width": width, "height": height}
    streaming = summary.get("streaming")
    ds = overlay.get("downsample")
    if ds != 1:
        from app.services.wsi_streaming import SHG_SCALES
        if (type(ds) is not int or ds not in SHG_SCALES or not isinstance(streaming, dict)
                or streaming.get("mode") not in ("scaled-shg-v1", "scaled-her2-v1") or streaming.get("downsample") != ds
                or streaming.get("source_width") != width or streaming.get("source_height") != height):
            return None
        width, height = math.ceil(width/ds), math.ceil(height/ds)
    pixels = width * height
    histogram = summary.get("intensity_histogram")
    if (not isinstance(streaming, dict) or streaming.get("coverage") != 1
            or summary.get("intensity_statistics_version") != "saved-rgb-luminance-v1"
            or summary.get("region") != region or (overlay.get("source_bounds") or region) != region
            or overlay.get("width") != width or overlay.get("height") != height
            or overlay.get("origin_x", 0) or overlay.get("origin_y", 0)
            or pixels <= 0 or summary.get("output_pixels") != pixels
            or summary.get("intensity_sampled_pixels") != pixels
            or not isinstance(histogram, dict) or histogram.get("pixels") != pixels):
        return None
    counts = histogram.get("counts")
    if (not isinstance(counts, list) or len(counts) != 256
            or any(type(n) is not int or n < 0 for n in counts) or sum(counts) != pixels):
        return None
    return np.asarray(counts, dtype=np.int64), {
        "basis": "saved_prediction_luminance_pixels", "source": "saved_streaming_histogram",
        "downsample": ds, "transparent_pixels_excluded": 0, "grid_bounds": [0, 0, width, height],
        "resolution_note": "使用整片生成时保存的 8 位亮度统计，亮度不代表阳性率或临床概率。",
    }


def summarize_job(job, slide, scope: dict | None = None) -> dict:
    scope = normalize_scope(scope, slide.width0, slide.height0)
    summary = deepcopy(job.result_json or {})
    summary["scope"] = scope
    summary["job_id"] = job.id
    warnings = list(summary.get("warnings") or [])
    manifest = load_manifest(job.artifact_dir or "") if job.artifact_dir else {}
    overlay = manifest.get("overlay")
    is_stain = job.kind in {"virtual_shg", "virtual_her2"} and overlay and overlay.get("type") in {"rgb", "image"}
    if scope["type"] != "whole_slide":
        # These values are whole-job measurements and must not leak into an ROI report.
        for key in ("distribution", "coverage", "positive_fraction", "total_nuclei", "density_per_mm2", "counts", "matches",
                    "intensity_histogram", "intensity_distribution", "intensity_sampled_pixels", "intensity_mean",
                    "nuclei_area_distribution", "total_nuclear_area_px", "total_nuclear_area_um2", "nuclear_area_sampling"):
            summary.pop(key, None)
    original_roi = (job.input_json or {}).get("roi") or (job.result_json or {}).get("scope") or (job.input_json or {}).get("scope")
    if not original_roi or original_roi.get("type") == "whole_slide":
        original_roi = None
    if job.kind == "similar_patches":
        # Retrieval scope describes the query, not the locations of its matches.
        # Never filter away matches merely because they are outside the query box.
        query = (job.result_json or {}).get("query") or {}
        if not original_roi and {"x", "y", "size"} <= query.keys():
            original_roi = {"type": "roi", "geometry": {"min_x": query["x"], "min_y": query["y"],
                            "max_x": query["x"] + query["size"], "max_y": query["y"] + query["size"]}}
        summary["query_scope"] = original_roi
        if scope["type"] == "roi":
            try:
                same_query = normalize_scope({"type": "roi", "geometry": original_roi["geometry"]}, slide.width0, slide.height0) == scope
            except (AppError, TypeError, KeyError):
                same_query = False
            if not same_query:
                summary["statistics_unavailable"] = True
                warnings.append("当前 ROI 与原检索查询不同，需要重新提交检索任务。")
        if not summary.get("statistics_unavailable"):
            summary["matches"] = deepcopy((job.result_json or {}).get("matches", []))
        warnings.append("检索结果来自已记录的查询区域；匹配位置可以位于查询区域之外。")
        summary["warnings"] = warnings
        return summary
    region = (job.result_json or {}).get("region")
    if is_stain:
        region = overlay.get("source_bounds") or region
    if is_stain and region:
        original_roi = {"geometry": {"min_x": region["x"], "min_y": region["y"],
                        "max_x": region["x"] + region["width"], "max_y": region["y"] + region["height"]}}
    if job.kind == "nuclei_segmentation" and region:
        original_roi = {"geometry": {"min_x": region["x"], "min_y": region["y"],
                        "max_x": region["x"] + region["width"], "max_y": region["y"] + region["height"]}}
    if original_roi:
        try:
            observed = normalize_scope({"type": "roi", "geometry": original_roi["geometry"]}, slide.width0, slide.height0)
            a, b, c, d = bounds(observed, slide.width0, slide.height0)
            x0, y0, x1, y1 = bounds(scope, slide.width0, slide.height0)
            if x0 < a or y0 < b or x1 > c or y1 > d:
                warnings.append("所选范围超出该任务原始分析区域；未覆盖区域没有模型证据。")
                summary["partial_coverage"] = True
                if not is_stain:
                    summary["statistics_unavailable"] = True
        except (AppError, KeyError):
            warnings.append("该历史任务缺少可验证的分析范围。")
            summary["statistics_unavailable"] = True
    if summary.get("statistics_unavailable"):
        for key in ("distribution", "coverage", "positive_fraction", "total_nuclei", "counts", "matches", "density_per_mm2",
                    "intensity_histogram", "intensity_distribution", "intensity_sampled_pixels", "intensity_mean",
                    "nuclei_area_distribution", "total_nuclear_area_px", "total_nuclear_area_um2", "nuclear_area_sampling"):
            summary.pop(key, None)
        summary["warnings"] = warnings
        return summary
    if is_stain and job.artifact_dir:
        saved = None
        if scope["type"] == "whole_slide" and not summary.get("partial_coverage"):
            saved = _saved_stain_histogram(summary, overlay, slide)
        hist, sampling = saved or _histogram(job, overlay, scope, slide, luminance=True)
        summary.update(intensity_statistics(hist))
        summary["sampling"] = sampling
        summary["sampled_pixels"] = int(hist.sum())
        if sampling.get("missing_pixels"):
            warnings.append("结果瓦片不完整，缺失像素未参与统计。")
        if not hist.sum():
            warnings.append("所选范围内没有有效预测像素。")
        summary["warnings"] = list(dict.fromkeys(warnings))
        return summary  # Luminance is not a class label or measured IHC score.
    if overlay and overlay.get("type") in {"rgb", "image"}:
        summary["warnings"] = list(dict.fromkeys(warnings))
        return summary
    if overlay and job.artifact_dir:
        # Full lung masks can contain billions of pixels. The writer counts
        # the exact level-zero tiles once. ROI statistics still read their tiles.
        stream = summary.get("streaming") or {}
        counts = stream.get("label_counts") if isinstance(stream, dict) else None
        if (job.kind == "lung_segmentation" and scope["type"] == "whole_slide"
                and not original_roi and isinstance(stream, dict) and stream.get("coverage") == 1
                and overlay.get("type") == "classes" and overlay.get("downsample") == 1
                and (overlay["width"], overlay["height"]) == (slide.width0, slide.height0)
                and isinstance(counts, list) and len(counts) == 4
                and all(type(n) is int and n >= 0 for n in counts)
                and sum(counts) == slide.width0 * slide.height0):
            hist = np.zeros(256, dtype=np.int64)
            hist[1:5] = counts
            sampling = {"basis": "native_analysis_label_pixels", "source": "saved_label_counts",
                        "downsample": 1, "grid_bounds": [0, 0, slide.width0, slide.height0],
                        "missing_pixels": 0, "transparent_pixels_excluded": 0}
        else:
            hist, sampling = _histogram(job, overlay, scope, slide)
        total = int(hist.sum())
        labeled = total - int(hist[0])
        summary["sampling"] = sampling
        summary["downsample"] = sampling["downsample"]
        summary["grid"] = {"width": sampling["grid_bounds"][2] - sampling["grid_bounds"][0],
                           "height": sampling["grid_bounds"][3] - sampling["grid_bounds"][1]}
        summary["sampled_pixels"] = total
        summary["annotated_pixels"] = labeled
        summary["unannotated_pixels"] = int(hist[0])
        summary["valid_pixels"] = total
        summary["valid_cells"] = total
        if sampling["missing_pixels"]:
            warnings.append("结果瓦片不完整，缺失像素未参与统计。")
        if overlay.get("type") == "heatmap":
            sampling["basis"] = "native_saved_scalar_heatmap_grid"
            sampling["resolution_note"] = "统计保存的原始热图网格；不是原始WSI像素、组织标签或细胞数量。"
            summary["intensity_histogram"] = {"counts": hist.astype(int).tolist(), "unit": "saved_heatmap_grid"}
            summary["intensity_sampled_pixels"] = total
            summary["intensity_mean"] = round(float(np.dot(hist, np.arange(256))) / total, 6) if total else None
            version = str(summary.get("algorithm_version", ""))
            classifier = version.startswith("patch_classifier@") or version == "tumor_heatmap@direct-input-v1"
            summary["value_contract"] = {
                "source": "patch_classifier_softmax_uint8" if classifier else "unverified_saved_scalar_uint8",
                "encoding": "round(positive_class_softmax * 255)" if classifier else "uint8; upstream score definition unverified",
                "positive_label": summary.get("positive_label"),
                "denominator": "available_saved_heatmap_grid_including_zero",
                "high_score_threshold_uint8": 128,
                "clinically_calibrated": False,
                "zero_semantics": "Background, skipped tissue and quantized zero scores cannot be separated in legacy scalar tiles",
            }
            summary["zero_intensity_pixels"] = int(hist[0])
            summary["annotated_pixels"] = None
            summary["unannotated_pixels"] = None
            summary["intensity_distribution"] = [
                {"label": f"{lo}–{hi}", "low": lo, "high": hi, "pixels": int(hist[lo:hi + 1].sum()),
                 "percent": round(float(hist[lo:hi + 1].sum()) * 100 / total, 4) if total else 0}
                for lo, hi in ((0, 50), (51, 101), (102, 152), (153, 203), (204, 255))]
            summary["positive_fraction"] = float(hist[128:].sum()) / total if total else None
            summary["high_score_fraction"] = summary["positive_fraction"]
            warnings.append("热图统计单位为保存的分析网格；零值可能包含空白或未分类网格，不是病理确诊阳性率。")
            # Legacy heatmap artifacts contain probabilities, not class labels.
            if scope["type"] != "whole_slide":
                summary.pop("tissue_cells", None)
                summary["distribution"] = []
                warnings.append("ROI 热图统计来自概率像素；不沿用整片的组织类别占比。")
        else:
            legend = {int(row["key"]): row for row in overlay.get("legend", []) if str(row["key"]).isdigit()}
            palette = overlay.get("palette") or {}
            summary["distribution"] = [
                {"key": str(i), "label": legend.get(i, {}).get("label", str(i)),
                 "color": legend.get(i, {}).get("color", palette.get(str(i), "#64748b")),
                 "pixels": int(hist[i]), "cells": int(hist[i]),
                 "percent": round(int(hist[i]) * 100 / labeled, 4) if labeled else 0}
                for i in sorted(set(legend) | set(np.flatnonzero(hist).tolist()) - {0}) if i > 0]
            summary["distribution"].sort(key=lambda row: -row["pixels"])
            summary["tissue_cells"] = labeled
            summary["valid_cells"] = total
            if job.kind == "tissue_mask":
                summary["tissue_pixels"] = labeled
                summary["coverage"] = labeled / total if total else None
        if total == 0:
            warnings.append("所选范围内没有有效分析像素。")
    elif job.kind in {"tissue_mask", "tissue_semantic", "tumor_heatmap", "lung_segmentation", "fine_tissue"}:
        if scope["type"] != "whole_slide":
            summary["statistics_unavailable"] = True
            warnings.append("缺少原生结果瓦片，无法计算该 ROI；没有使用整片统计替代。")
    if job.kind == "nuclei_segmentation":
        vector = read_vector(job) or {}
        if "tiles" in vector:
            from app.services.analysis.tiled_nuclei import instances as stream, stats
            rect = bounds(scope,slide.width0,slide.height0)
            if scope["type"] != "whole_slide":
                summary.update(stats(stream(job,vector,rect),vector["types"]))
                area = (rect[2]-rect[0])*(rect[3]-rect[1])*(slide.mpp_x or 0)*(slide.mpp_y or 0)/1e6
                summary["region_area_mm2"] = area or None
                summary["density_per_mm2"] = round(summary["total_nuclei"]/area,1) if area else None
            summary["warnings"] = list(dict.fromkeys(warnings))
            return summary
        instances = vector.get("instances", [])
        x0, y0, x1, y1 = bounds(scope, slide.width0, slide.height0)
        selected = [item for item in instances if len(item.get("centroid", [])) >= 2
                    and x0 <= item["centroid"][0] < x1 and y0 <= item["centroid"][1] < y1]
        count = len(selected)
        types = vector.get("types", [])
        summary["total_nuclei"] = count
        summary.update(nuclear_area_statistics(selected, types))
        summary["counts"] = [dict(row, count=sum(item.get("type") == row["key"] for item in selected),
                                  percent=round(sum(item.get("type") == row["key"] for item in selected) * 100 / count, 2) if count else 0)
                             for row in types]
        area = (x1 - x0) * (y1 - y0) * (slide.mpp_x or 0) * (slide.mpp_y or 0) / 1e6
        summary["region_area_mm2"] = area or None
        summary["density_per_mm2"] = round(count / area, 1) if area and not summary.get("partial_coverage") else None
    summary["warnings"] = list(dict.fromkeys(warnings))
    return summary


def scoped_summaries(jobs: list, slide, scope: dict | None, db=None) -> list[dict]:
    scope = normalize_scope(scope, slide.width0, slide.height0)
    from app.services.classifier_provenance import annotate_summary
    return [annotate_summary(db,job,summarize_job(job,slide,scope)) if db is not None else summarize_job(job,slide,scope) for job in latest_jobs(jobs)]
