"""组织语义分割 / 肿瘤分布热图。

使用训练台产出的图块分类模型（或其预训练基线）在分析网格上逐格推理：
- mode="classes"：输出类别索引图，用于「组织语义分割」
- mode="heatmap"：输出阳性类别概率图，用于「肿瘤分布热图」
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from collections import Counter
import math
import time

import numpy as np
from PIL import Image

from app.services.classifier_provenance import DEMO_WARNING
from app.services.analysis.base import (
    AnalysisContext,
    AnalysisResult,
    OverlayWriter,
    roi_bounds,
    roi_mask_grid,
    write_json,
)
from app.services.analysis.semantic_grid import SAMPLED, choose_downsample, dimensions, limits, sampled_layout, window_plan
from app.services.model_zoo import ClassifierBundle
from app.services.synthetic import CLASS_COLORS
from app.services.slide_io import get_reader

ALGORITHM_VERSION = "1.0.0"
FALLBACK_COLORS = [
    "#D64550",
    "#3E8EDE",
    "#F2A03D",
    "#8D6E63",
    "#9CCC65",
    "#26A69A",
    "#7E57C2",
    "#EC407A",
    "#5C6BC0",
    "#FFA726",
]


def _color_for(label: str, idx: int) -> str:
    return CLASS_COLORS.get(label) or FALLBACK_COLORS[idx % len(FALLBACK_COLORS)]


def _is_background(patch: np.ndarray) -> bool:
    arr = patch.astype(np.float32)
    return bool(arr.mean() > 238 and arr.std() < 12)


def run(ctx: AnalysisContext, mode: str = "classes") -> AnalysisResult:
    bundle: ClassifierBundle = ctx.params["_classifier"]
    labels: list[str] = ctx.params["_labels"]
    positive_label: str = ctx.params.get("positive_label", "tumor")
    model_info: dict = ctx.params.get("_model_info", {})

    reader = get_reader(str(ctx.slide_path))
    # 优先使用显式参数；其次沿用模型训练时的图块尺寸，保证训练/推理尺度一致
    patch_size = ctx.params.get("patch_size") or model_info.get("patch_size_level0")
    ds = choose_downsample(
        ctx.width0,
        ctx.height0,
        int(ctx.params.get("max_cells", 40_000)),
        patch_size=patch_size,
    )
    grid_w, grid_h, block = dimensions(ctx.width0, ctx.height0, ds)
    recommended, maximum = limits(grid_w, grid_h, block)
    count = ctx.params.get("partition_count")
    if count is not None and (ctx.roi or type(count) is not int or not 1 <= count <= maximum):
        raise ValueError("无效的整片分片数量")
    sampled = ctx.params.get("partition_mode") == SAMPLED
    native = int(ds)
    if sampled:
        if not count or count >= recommended:
            raise ValueError("多点采样需要小于推荐值的整片分片数量")
        ds, edge = sampled_layout(ctx.width0, ctx.height0, native, count, bundle.input_size)
        edge = min(edge, ds)
        grid_w, grid_h, block = math.ceil(ctx.width0 / ds), math.ceil(ctx.height0 / ds), 8
    parents, windows = zip(*window_plan(grid_w, grid_h, block, count))
    outstanding = Counter(parents)
    total_parts = len(outstanding)

    def finish_window(index):
        # GPU peers can finish out of order. Only count a fully committed partition.
        parent = parents[index]
        outstanding[parent] -= 1
        if not outstanding[parent]:
            del outstanding[parent]
            ctx.report("compute", total_parts - len(outstanding), total_parts)
    bounds = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    valid = roi_mask_grid(ctx.roi, grid_w, grid_h, ds, bounds)
    if not valid.any():
        raise RuntimeError("NO_VALID_CELLS")

    # Bound native reads and omit blocks outside the requested ROI. A small ROI
    # must not stream every level-0 pixel of a multi-gigapixel slide.
    class_grid = np.zeros((grid_h, grid_w), dtype=np.uint8)
    prob_grid = np.zeros((grid_h, grid_w), dtype=np.uint8)
    t0 = time.monotonic()
    total_blocks = len(windows)
    positive_idx = labels.index(positive_label) + 1 if positive_label in labels else 1

    def prepare(gx: int, gy: int, w: int, h: int):
        if ctx.cancelled():
            raise RuntimeError("CANCELLED")
        if sampled:
            # Read one additional cell at each edge, also across partition boundaries.
            # Each local score owns its center cell only. Empty cores stay transparent.
            from .overview import read_input
            box = ((gx-1)*ds, (gy-1)*ds, (gx+w+1)*ds, (gy+h+1)*ds)
            rgb, _ = read_input(reader, box, (max(w, h) + 2) * edge, ctx.cancelled)
            if rgb.shape[:2] != ((h+2)*edge, (w+2)*edge):
                raise RuntimeError("局部采样尺寸不匹配")
            margin = edge // 8
            # Exclude reader padding on partial outer cells. An off-slide white
            # center must never decide the label of a narrow strip of tissue.
            left, top = (edge if gx == 0 else 0), (edge if gy == 0 else 0)
            right = math.ceil(ctx.width0 * edge / ds) - (gx-1)*edge
            bottom = math.ceil(ctx.height0 * edge / ds) - (gy-1)*edge
            images, positions = [], []
            for y in range(h):
                for x in range(w):
                    ox, oy = (x+1)*edge, (y+1)*edge
                    if not _is_background(rgb[oy:min(oy+edge,bottom), ox:min(ox+edge,right)]):
                        images.append(rgb[max(top,oy-margin):min(bottom,oy+edge+margin),
                                          max(left,ox-margin):min(right,ox+edge+margin)])
                        positions.append((gy+y, gx+x))
            return images, positions
        ys, xs = np.nonzero(valid[gy : gy + h, gx : gx + w])
        if not len(xs):
            return [], []
        left, top = int(xs.min()), int(ys.min())
        right, bottom = int(xs.max()) + 1, int(ys.max()) + 1
        native_w, native_h = int((right - left) * ds), int((bottom - top) * ds)
        region = reader.read_region(int((gx + left) * ds), int((gy + top) * ds), native_w, native_h, 0)
        if region.shape[0] != native_h or region.shape[1] != native_w:
            region = np.asarray(
                Image.fromarray(region).resize((native_w, native_h), Image.BILINEAR)
            )
        patches: list[np.ndarray] = []
        coords: list[tuple[int, int]] = []
        for cy in range(h):
            for cx in range(w):
                if not valid[gy + cy, gx + cx]:
                    continue
                patch = region[int((cy - top) * ds) : int((cy - top + 1) * ds), int((cx - left) * ds) : int((cx - left + 1) * ds)]
                if patch.size == 0:
                    continue
                if _is_background(patch):
                    continue
                patches.append(patch)
                coords.append((gy + cy, gx + cx))
        return patches, coords

    # Four adjacent blocks amortize synchronization while preserving prefetch.
    gpu_blocks = {}
    if bundle.device == "cuda" and not ctx.roi and total_blocks >= 8 and ctx.worker_name != "local":
        import shutil
        from . import cooperative
        def prepare_index(index):
            return prepare(*windows[index])

        def predict_group(group):
            start, end = group * 4, min(group * 4 + 4, total_blocks)
            output = []
            future = io.submit(prepare_index, start)
            for idx in range(start, end):
                patches, coords = future.result()
                if idx + 1 < end:
                    future = io.submit(prepare_index, idx + 1)
                if patches:
                    probs = bundle.predict_proba(patches, batch_size=64)
                    output.extend([y, x, int(k), int(round(float(p) * 255))]
                                  for (y,x), k, p in zip(coords, probs.argmax(axis=1)+1, probs[:,positive_idx-1]))
            return output

        def finish_group(index):
            for window in range(index * 4, min(index * 4 + 4, total_blocks)):
                finish_window(window)

        groups = math.ceil(total_blocks / 4)
        with ThreadPoolExecutor(max_workers=1) as io:
            cooperative.process(ctx, groups, predict_group,
                                [mode, labels, model_info.get("weights_sha256"), grid_w, grid_h, ds, positive_idx, count,
                                 SAMPLED if sampled else None], completed=finish_group)
        if ctx.assisting:
            return
        root = ctx.artifact_dir / "blocks"
        for idx in range(groups):
            chunk = cooperative.read_block(root, idx)
            if chunk["index"] != idx:
                raise RuntimeError("BLOCK_INDEX_MISMATCH")
            worker = chunk["worker"]
            gpu_blocks[worker] = gpu_blocks.get(worker, 0) + min(4,total_blocks-4*idx)
            for y, x, cls, probability in chunk["data"]:
                class_grid[y,x] = cls
                prob_grid[y,x] = probability
        shutil.rmtree(root)

    blocks = iter(windows)
    prefetch = bundle.device == "cuda" and total_blocks > 1 and not gpu_blocks
    with (ThreadPoolExecutor(max_workers=1) if prefetch else nullcontext()) as pool:
        pending = None
        for done_blocks in range(0 if gpu_blocks else total_blocks):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            patches, coords = pending.result() if pending is not None else prepare(*next(blocks))
            if pool is not None and done_blocks + 1 < total_blocks:
                pending = pool.submit(prepare, *next(blocks))
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            if patches:
                probs = bundle.predict_proba(patches, batch_size=64)
                pred = probs.argmax(axis=1) + 1
                for (py, px), cls_idx, prob in zip(coords, pred, probs):
                    class_grid[py, px] = int(cls_idx)
                    prob_grid[py, px] = int(round(float(prob[positive_idx - 1]) * 255))
            finish_window(done_blocks)

    if outstanding:
        raise RuntimeError("分片未完整处理")
    level = math.ceil(math.log2(max(grid_w, grid_h))) if sampled else int(round(math.log2(ds)))
    writer = OverlayWriter(ctx.artifact_dir, grid_w, grid_h, level)
    legend = [
        {"key": str(i + 1), "label": label, "color": _color_for(label, i)}
        for i, label in enumerate(labels)
    ]
    if mode == "heatmap":
        writer.build_from_top(prob_grid, mode="max")
        overlay = writer.manifest(
            {
                "type": "heatmap",
                "analysis_level": level,
                "downsample": ds,
                "ramp": [[0, "#00FFFFFF"], [64, "#1E88E5"], [160, "#FDD835"], [255, "#D64550"]],
                "legend": legend,
                "positive_label": positive_label,
                "default_opacity": 0.6,
            }
        )
    else:
        writer.build_from_top(class_grid, mode="mode")
        overlay = writer.manifest(
            {
                "type": "classes",
                "analysis_level": level,
                "downsample": ds,
                "palette": {str(i + 1): _color_for(label, i) for i, label in enumerate(labels)},
                "legend": legend,
                "default_opacity": 0.6,
            }
        )

    # 统计
    counts = {label: int((class_grid == i + 1).sum()) for i, label in enumerate(labels)}
    tissue_cells = int((class_grid > 0).sum())
    valid_cells = int(valid.sum())
    distribution = [
        {
            "label": label,
            "cells": counts[label],
            "fraction": round(counts[label] / tissue_cells, 4) if tissue_cells else 0.0,
            "percent": round(counts[label] / tissue_cells * 100, 2) if tissue_cells else 0.0,
            "color": _color_for(label, i),
        }
        for i, label in enumerate(labels)
    ]
    distribution.sort(key=lambda item: item["cells"], reverse=True)
    positive_cells = int((class_grid == positive_idx).sum())

    summary = {
        "kind": "tumor_heatmap" if mode == "heatmap" else "tissue_semantic",
        "algorithm_version": f"patch_classifier@{SAMPLED if sampled else ALGORITHM_VERSION}",
        "result_name": "肿瘤分布热图" if mode == "heatmap" else "组织语义分割",
        "slide_id": ctx.slide_id,
        "scope": ctx.roi or {"type": "whole_slide"},
        "downsample": ds,
        "grid": {"width": grid_w, "height": grid_h},
        "patch_size_level0": int(ds),
        "labels": labels,
        "distribution": distribution,
        "tissue_cells": tissue_cells,
        "valid_cells": valid_cells,
        "positive_label": positive_label,
        "positive_cells": positive_cells,
        "positive_fraction": round(positive_cells / tissue_cells, 4) if tissue_cells else 0.0,
        "model": model_info,
        "device": {"type": bundle.device},
        "elapsed_seconds": round(time.monotonic() - t0, 3),
        "note": "分类结果由图块模型在分析网格上推理得到，网格越粗估计越粗略。",
    }
    if not ctx.roi:
        summary["partition_count"] = count or recommended
        summary["read_windows"] = total_blocks
    if sampled:
        summary["sampling"] = dict(mode=SAMPLED, native_step=native, step=ds, core_pixels=edge,
                                   margin_pixels=edge // 8, model_inputs=tissue_cells)
        summary["note"] = "按整片网格多点降采样，邻域重叠，每格只计一次。细节请用原尺度或 ROI 复核。"
    if gpu_blocks:
        summary["gpu_blocks"] = gpu_blocks
    if (model_info.get("training_data") or {}).get("demo_only"):
        summary["warnings"]=[DEMO_WARNING]
        summary["note"] += " " + DEMO_WARNING
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(
        ctx.artifact_dir / "manifest.json",
        {
            "schema_version": 1,
            "summary": "summary.json",
            "overlay": overlay,
            "coordinate_space": "level0_px",
            "slide": {"id": ctx.slide_id, "width": ctx.width0, "height": ctx.height0},
        },
    )
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type": bundle.device})
