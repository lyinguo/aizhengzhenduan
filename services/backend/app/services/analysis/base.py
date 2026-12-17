"""分析任务公共设施：上下文、结果、叠加层金字塔读写。"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image

OVERLAY_TILE = 254


@dataclass
class AnalysisContext:
    job_id: str
    slide_id: str
    slide_path: Path
    width0: int
    height0: int
    zmax: int
    mpp_x: float | None
    mpp_y: float | None
    artifact_dir: Path
    device: str = "cpu"
    roi: dict | None = None  # {"type": "rectangle"|"polygon", "geometry": {...}}
    params: dict = field(default_factory=dict)
    progress: Callable[[str, int, int], None] | None = None
    is_cancelled: Callable[[], bool] | None = None
    log: Callable[[str], None] | None = None

    local_weights: str | None = None
    worker_name: str = 'local'
    assisting: bool = False
    stain_source: tuple[str, Path, dict, str] | None = None

    def report(self, phase: str, done: int, total: int) -> None:
        if self.progress:
            self.progress(phase, done, total)

    def cancelled(self) -> bool:
        return bool(self.is_cancelled and self.is_cancelled())

    def write_log(self, message: str) -> None:
        if self.log:
            self.log(f"[{time.strftime('%H:%M:%S')}] {message}")


@dataclass
class AnalysisResult:
    summary: dict
    overlay: dict | None = None
    artifacts: list[str] = field(default_factory=list)
    device_info: dict = field(default_factory=dict)


class OverlayWriter:
    """分析层掩膜金字塔：uint8 单通道 PNG 瓦片，核心 254×254，无 overlap。

    层级 k 的尺寸为 ceil(W / 2^(max_level-k))，与原图 DZI 层一一对应，
    max_level 即分析层 a。浏览器按 min(所需层, a) 请求。
    """

    def __init__(self, root: Path, width: int, height: int, max_level: int, tile_size: int = OVERLAY_TILE):
        self.root = Path(root)
        self.width = width
        self.height = height
        self.max_level = max_level
        self.tile_size = tile_size
        self.dir = self.root / "overlay"
        self.dir.mkdir(parents=True, exist_ok=True)

    def level_size(self, level: int) -> tuple[int, int]:
        scale = 2 ** (self.max_level - level)
        return max(1, int(np.ceil(self.width / scale))), max(1, int(np.ceil(self.height / scale)))

    def write_level(self, level: int, arr: np.ndarray) -> None:
        arr = np.asarray(arr, dtype=np.uint8)
        expected = self.level_size(level)
        if arr.shape != (expected[1], expected[0]):
            img = Image.fromarray(arr).resize(expected, Image.NEAREST)
            arr = np.asarray(img, dtype=np.uint8)
        level_dir = self.dir / str(level)
        level_dir.mkdir(parents=True, exist_ok=True)
        h, w = arr.shape
        ts = self.tile_size
        for ty in range(0, h, ts):
            for tx in range(0, w, ts):
                tile = arr[ty : ty + ts, tx : tx + ts]
                Image.fromarray(tile, mode="L").save(level_dir / f"{tx // ts}_{ty // ts}.png", optimize=True)

    def build_from_top(self, top: np.ndarray, mode: str = "max") -> None:
        """从最高层逐级构建低倍层。mode: max（二值/概率）或 mode（类别）。"""
        self.write_level(self.max_level, top)
        current = top
        for level in range(self.max_level - 1, -1, -1):
            current = downsample_grid(current, mode=mode)
            self.write_level(level, current)

    def manifest(self, extra: dict) -> dict:
        base = {
            "width": self.width,
            "height": self.height,
            "max_level": self.max_level,
            "tile_size": self.tile_size,
            "tile_url_template": "/overlay/{z}/{x}_{y}.png",
        }
        base.update(extra)
        return base


def downsample_grid(arr: np.ndarray, mode: str = "max") -> np.ndarray:
    h, w = arr.shape
    pad_h = h % 2
    pad_w = w % 2
    if pad_h or pad_w:
        arr = np.pad(arr, ((0, pad_h), (0, pad_w)), mode="edge")
    h, w = arr.shape
    blocks = arr.reshape(h // 2, 2, w // 2, 2)
    if mode == "mode":
        flat = blocks.transpose(0, 2, 1, 3).reshape(h // 2, w // 2, 4)
        out = np.zeros((h // 2, w // 2), dtype=arr.dtype)
        for i in range(flat.shape[0]):
            for j in range(flat.shape[1]):
                vals, counts = np.unique(flat[i, j], return_counts=True)
                out[i, j] = vals[int(np.argmax(counts))]
        return out
    return blocks.max(axis=(1, 3))


def read_overlay_tile(root: Path, level: int, x: int, y: int) -> np.ndarray | None:
    path = Path(root) / "overlay" / str(level) / f"{x}_{y}.png"
    if not path.exists():
        return None
    return np.asarray(Image.open(path).convert("L"), dtype=np.uint8)


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def roi_bounds(roi: dict | None, width0: int, height0: int) -> tuple[int, int, int, int]:
    """返回 ROI 在 level 0 的像素包围盒 (x0, y0, x1, y1)，半开区间。"""
    if not roi:
        return 0, 0, width0, height0
    geom = roi.get("geometry") or {}
    if roi.get("type") == "rectangle" or {"min_x", "min_y", "max_x", "max_y"} <= set(geom):
        x0 = int(max(0, np.floor(geom.get("min_x", 0))))
        y0 = int(max(0, np.floor(geom.get("min_y", 0))))
        x1 = int(min(width0, np.ceil(geom.get("max_x", width0))))
        y1 = int(min(height0, np.ceil(geom.get("max_y", height0))))
        return x0, y0, max(x0, x1), max(y0, y1)
    points = geom.get("points") or []
    if not points:
        return 0, 0, width0, height0
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return (
        int(max(0, np.floor(min(xs)))),
        int(max(0, np.floor(min(ys)))),
        int(min(width0, np.ceil(max(xs)))),
        int(min(height0, np.ceil(max(ys)))),
    )


def roi_mask_grid(roi: dict | None, grid_w: int, grid_h: int, ds: float, bounds: tuple[int, int, int, int]) -> np.ndarray:
    """在分析网格上生成 ROI 有效位（网格单元中心落入 ROI 记为有效）。"""
    if not roi:
        return np.ones((grid_h, grid_w), dtype=bool)
    x0, y0, x1, y1 = bounds
    mask = np.zeros((grid_h, grid_w), dtype=bool)
    gx0 = max(0, int(np.floor(x0 / ds)))
    gy0 = max(0, int(np.floor(y0 / ds)))
    gx1 = min(grid_w, int(np.ceil(x1 / ds)))
    gy1 = min(grid_h, int(np.ceil(y1 / ds)))
    if gx1 <= gx0 or gy1 <= gy0:
        return mask
    geom = roi.get("geometry") or {}
    points = geom.get("points")
    if points and roi.get("type") == "polygon":
        from PIL import ImageDraw

        img = Image.new("L", (gx1 - gx0, gy1 - gy0), 0)
        draw = ImageDraw.Draw(img)
        poly = [((p[0] / ds) - gx0, (p[1] / ds) - gy0) for p in points]
        draw.polygon(poly, fill=1)
        mask[gy0:gy1, gx0:gx1] = np.asarray(img, dtype=np.uint8).astype(bool)
    else:
        mask[gy0:gy1, gx0:gx1] = True
    return mask
