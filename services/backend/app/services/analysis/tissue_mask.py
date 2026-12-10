"""P0 算法 tissue_mask@1.0.0：H&E 组织前景估计。

规则（分析分辨率上逐像素）：
  hi = max(R,G,B)，lo = min(R,G,B)
  候选 = (hi - lo >= 20) and (hi <= 250) and (lo <= 220)
  前景 = 候选在 3×3 邻域内至少 5 个
输出二值掩膜与采样覆盖率，掩膜以分析层 a 的 254 核心瓦片存储。
"""
from __future__ import annotations

import math
import time

import numpy as np
import torch

from app.core.config import get_settings
from app.services.analysis.base import (
    AnalysisContext,
    AnalysisResult,
    OverlayWriter,
    roi_bounds,
    roi_mask_grid,
    write_json,
)
from app.services.slide_io import get_reader

settings = get_settings()
ALGORITHM_VERSION = "1.0.0"
ANALYSIS_LEVEL_DROP = 4  # a = max(0, zmax - 4)


def resolve_device(requested: str) -> tuple[str, dict]:
    if requested == "cuda":
        if not torch.cuda.is_available():
            raise RuntimeError("GPU_UNAVAILABLE")
        return "cuda", {
            "type": "cuda",
            "name": torch.cuda.get_device_name(0),
            "torch": torch.__version__,
            "cuda": torch.version.cuda,
        }
    return "cpu", {"type": "cpu", "torch": torch.__version__, "threads": torch.get_num_threads()}


def _foreground(candidate: torch.Tensor) -> torch.Tensor:
    """3×3 邻域候选计数 >= 5 判为前景。"""
    kernel = torch.ones((1, 1, 3, 3), dtype=torch.float32, device=candidate.device)
    counts = torch.nn.functional.conv2d(candidate, kernel, padding=1)
    return (counts >= 5).squeeze(0).squeeze(0)


def run(ctx: AnalysisContext) -> AnalysisResult:
    device, device_info = resolve_device(ctx.device)
    reader = get_reader(str(ctx.slide_path))
    a = max(0, ctx.zmax - ANALYSIS_LEVEL_DROP)
    ds = float(2 ** (ctx.zmax - a))
    grid_w = int(math.ceil(ctx.width0 / ds))
    grid_h = int(math.ceil(ctx.height0 / ds))
    if grid_w * grid_h > settings.max_analysis_cells:
        raise RuntimeError("SCOPE_TOO_LARGE")

    bounds = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    valid = roi_mask_grid(ctx.roi, grid_w, grid_h, ds, bounds)
    valid_cells = int(valid.sum())
    if valid_cells == 0:
        raise RuntimeError("NO_VALID_CELLS")

    mask = np.zeros((grid_h, grid_w), dtype=np.uint8)
    tile = 1024
    total_tiles = int(math.ceil(grid_w / tile) * math.ceil(grid_h / tile))
    done = 0
    tissue_pixels = 0
    valid_pixels = 0
    t0 = time.monotonic()

    for gy in range(0, grid_h, tile):
        for gx in range(0, grid_w, tile):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            w = min(tile, grid_w - gx)
            h = min(tile, grid_h - gy)
            # 读取带 1 像素 halo 的分析层区域
            halo = 1
            src_x = int((gx - halo) * ds)
            src_y = int((gy - halo) * ds)
            src_w = int((w + 2 * halo) * ds)
            src_h = int((h + 2 * halo) * ds)
            region = reader.read_region(src_x, src_y, src_w, src_h, 0)
            img = torch.from_numpy(region).to(device)
            if img.shape[0] != h + 2 * halo or img.shape[1] != w + 2 * halo:
                img = torch.nn.functional.interpolate(
                    img.permute(2, 0, 1).unsqueeze(0).float(),
                    size=(h + 2 * halo, w + 2 * halo),
                    mode="bilinear",
                    align_corners=False,
                ).squeeze(0).permute(1, 2, 0).clamp(0, 255)
            hi = img.max(dim=2).values
            lo = img.min(dim=2).values
            candidate = ((hi - lo >= 20) & (hi <= 250) & (lo <= 220)).float().unsqueeze(0).unsqueeze(0)
            fg = _foreground(candidate).cpu().numpy().astype(np.uint8)
            fg = fg[halo : halo + h, halo : halo + w]
            cell_valid = valid[gy : gy + h, gx : gx + w]
            fg = (fg > 0) & cell_valid
            mask[gy : gy + h, gx : gx + w] = fg.astype(np.uint8)
            tissue_pixels += int(fg.sum())
            valid_pixels += int(cell_valid.sum())
            done += 1
            ctx.report("compute", done, total_tiles)

    coverage = tissue_pixels / valid_pixels if valid_pixels else None
    elapsed = time.monotonic() - t0

    writer = OverlayWriter(ctx.artifact_dir, grid_w, grid_h, a)
    writer.build_from_top(mask, mode="max")
    overlay = writer.manifest(
        {
            "type": "mask",
            "analysis_level": a,
            "downsample": ds,
            "palette": {"1": "#20B8AE"},
            "legend": [{"key": "1", "label": "组织前景估计", "color": "#20B8AE"}],
            "default_opacity": 0.55,
        }
    )

    summary = {
        "kind": "tissue_mask",
        "algorithm_version": f"tissue_mask@{ALGORITHM_VERSION}",
        "result_name": "组织前景估计",
        "slide_id": ctx.slide_id,
        "scope": ctx.roi or {"type": "whole_slide"},
        "analysis_level": a,
        "downsample": ds,
        "grid": {"width": grid_w, "height": grid_h},
        "tissue_pixels": tissue_pixels,
        "valid_pixels": valid_pixels,
        "coverage": coverage,
        "coverage_percent": round(coverage * 100, 2) if coverage is not None else None,
        "device": device_info,
        "elapsed_seconds": round(elapsed, 3),
        "note": "由图像颜色与局部邻域生成的科研辅助掩膜，统计为采样网格估计。",
    }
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
    return AnalysisResult(summary=summary, overlay=overlay, device_info=device_info)
