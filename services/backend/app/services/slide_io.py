"""切片读取与 Deep Zoom 瓦片。

优先使用 OpenSlide（支持 Aperio SVS 等厂商格式），否则回退到 tifffile + zarr
读取通用分块金字塔 TIFF。两种后端对外暴露同一接口。
"""
from __future__ import annotations

import math
import threading
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image

from app.core.config import get_settings

settings = get_settings()

try:  # pragma: no cover - 取决于运行环境
    import openslide  # type: ignore

    HAS_OPENSLIDE = True
except Exception:  # pragma: no cover
    openslide = None  # type: ignore
    HAS_OPENSLIDE = False

try:  # pragma: no cover
    import tifffile  # type: ignore
    import zarr  # type: ignore

    HAS_TIFFFILE = True
except Exception:  # pragma: no cover
    tifffile = None  # type: ignore
    zarr = None  # type: ignore
    HAS_TIFFFILE = False


@dataclass
class LevelInfo:
    level: int
    width: int
    height: int
    downsample: float

    def as_dict(self) -> dict:
        return {
            "level": self.level,
            "width": self.width,
            "height": self.height,
            "downsample": self.downsample,
        }


@dataclass
class SlideMetadata:
    width0: int
    height0: int
    levels: list[LevelInfo]
    format: str
    mpp_x: float | None = None
    mpp_y: float | None = None
    objective_power: float | None = None
    backend: str = "tifffile"
    extra: dict = field(default_factory=dict)


def _openslide_rgb(region: Image.Image) -> np.ndarray:
    """Composite onto white in strips without multiple full-size RGBA copies."""
    width, height = region.size
    pixels = np.empty((height, width, 3), dtype=np.uint8)
    rows = max(1, 1024**2 // width)
    for top in range(0, height, rows):
        bottom = min(top + rows, height)
        strip = region if height <= rows else region.crop((0, top, width, bottom))
        if strip.getchannel('A').getextrema()[0] == 255:
            rgb = strip.convert('RGB')
        else:
            rgb = Image.new('RGB', strip.size, 'white')
            rgb.paste(strip, (0, 0), strip)
        pixels[top:bottom] = np.asarray(rgb)
    return pixels


class SlideReader:
    """统一读取接口：坐标始终为 level 0 像素。"""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        if not self.path.exists():
            raise FileNotFoundError(f"切片文件不存在: {self.path}")
        self._lock = threading.Lock()
        self._osr = None
        self._zarr_levels: list = []
        self._tiff = None
        self._open()

    # ---------------------------------------------------------------- 打开
    def _open(self) -> None:
        suffix = self.path.suffix.lower()
        if HAS_OPENSLIDE and suffix in {".svs", ".ndpi", ".mrxs", ".scn", ".vms", ".tif", ".tiff"}:
            try:
                self._osr = openslide.OpenSlide(str(self.path))
                # OpenSlide exposes only the base IFD of our generic SubIFD TIFFs.
                # Preserve the existing tifffile pyramid reader for that format.
                if HAS_TIFFFILE and self._osr.properties.get("openslide.vendor") == "generic-tiff":
                    self._osr.close()
                    self._osr = None
                else:
                    self.backend = "openslide"
                    return
            except Exception:
                self._osr = None
        if not HAS_TIFFFILE:
            raise RuntimeError("缺少 OpenSlide 与 tifffile，无法读取切片")
        self._tiff = tifffile.TiffFile(str(self.path))
        series = self._tiff.series[0]
        store = series.aszarr()
        group = zarr.open(store, mode="r")
        if isinstance(group, zarr.Array):
            self._zarr_levels = [group]
        else:
            keys = sorted(group.array_keys(), key=lambda k: int(k))
            self._zarr_levels = [group[k] for k in keys]
        self.backend = "tifffile"

    # ---------------------------------------------------------------- 元数据
    @property
    def level_dimensions(self) -> list[tuple[int, int]]:
        if self._osr is not None:
            return list(self._osr.level_dimensions)
        return [(arr.shape[1], arr.shape[0]) for arr in self._zarr_levels]

    def metadata(self) -> SlideMetadata:
        dims = self.level_dimensions
        w0, h0 = dims[0]
        levels = [
            LevelInfo(i, w, h, w0 / w if w else 1.0) for i, (w, h) in enumerate(dims)
        ]
        mpp_x = mpp_y = power = None
        fmt = self.path.suffix.lstrip(".").lower() or "tiff"
        if self._osr is not None:
            props = self._osr.properties
            fmt = props.get("openslide.vendor", fmt)
            if "openslide.mpp-x" in props:
                mpp_x = float(props["openslide.mpp-x"])
            if "openslide.mpp-y" in props:
                mpp_y = float(props["openslide.mpp-y"])
            if "openslide.objective-power" in props:
                power = float(props["openslide.objective-power"])
        elif self._tiff is not None:
            page = self._tiff.pages[0]
            try:
                xres = page.tags["XResolution"].value
                yres = page.tags["YResolution"].value
                unit = page.tags.get("ResolutionUnit")
                unit_val = unit.value if unit is not None else 2
                if isinstance(xres, tuple):
                    xres = xres[0] / xres[1]
                if isinstance(yres, tuple):
                    yres = yres[0] / yres[1]
                if xres and yres:
                    if unit_val == 3:  # 厘米
                        mpp_x = 10000.0 / float(xres)
                        mpp_y = 10000.0 / float(yres)
                    elif unit_val == 2:  # 英寸
                        mpp_x = 25400.0 / float(xres)
                        mpp_y = 25400.0 / float(yres)
            except Exception:
                pass
        return SlideMetadata(
            width0=w0,
            height0=h0,
            levels=levels,
            format=fmt,
            mpp_x=mpp_x,
            mpp_y=mpp_y,
            objective_power=power,
            backend=self.backend,
            extra=dict(getattr(self, "source_provenance", {})),
        )

    # ---------------------------------------------------------------- 读取
    def level_downsample(self, level: int) -> float:
        dims = self.level_dimensions
        w0 = dims[0][0]
        w = dims[level][0]
        return w0 / w if w else 1.0

    def read_region(self, x: int, y: int, width: int, height: int, level: int = 0) -> np.ndarray:
        """读取矩形区域。

        (x, y, width, height) 使用 level 0 像素坐标；返回数组尺寸为该层分辨率下的
        ceil(width/ds) × ceil(height/ds)，越界部分以白色补齐。
        """
        ds = self.level_downsample(level)
        out_w = max(1, int(math.ceil(width / ds)))
        out_h = max(1, int(math.ceil(height / ds)))
        if width <= 0 or height <= 0:
            return np.full((out_h, out_w, 3), 255, dtype=np.uint8)
        if self._osr is not None:
            with self._lock:
                region = self._osr.read_region((int(x), int(y)), level, (out_w, out_h))
            # OpenSlide returns transparent pixels outside the source, while
            # this reader's contract and the tifffile backend pad with white.
            return _openslide_rgb(region)

        arr = self._zarr_levels[level]
        h, w = arr.shape[:2]
        lx = int(math.floor(x / ds))
        ly = int(math.floor(y / ds))
        x0 = max(0, min(lx, w))
        y0 = max(0, min(ly, h))
        x1 = max(x0, min(lx + out_w, w))
        y1 = max(y0, min(ly + out_h, h))
        patch = np.asarray(arr[y0:y1, x0:x1])
        if patch.ndim == 2:
            patch = np.stack([patch] * 3, axis=-1)
        if patch.shape[2] > 3:
            patch = patch[..., :3]
        if patch.dtype != np.uint8:
            patch = np.clip(patch, 0, 255).astype(np.uint8)
        if patch.shape[0] != out_h or patch.shape[1] != out_w:
            canvas = np.full((out_h, out_w, 3), 255, dtype=np.uint8)
            off_x = max(0, -lx)
            off_y = max(0, -ly)
            canvas[off_y : off_y + patch.shape[0], off_x : off_x + patch.shape[1]] = patch
            return canvas
        return patch

    def close(self) -> None:
        if self._osr is not None:
            self._osr.close()
        if self._tiff is not None:
            self._tiff.close()


@lru_cache(maxsize=24)
def get_reader(path: str) -> SlideReader:
    if path.endswith(".gdc.json"):
        from app.services.gdc_slide_io import GdcSlideReader
        from app.services.native_sources import verified_analysis_reader
        reader, provenance = verified_analysis_reader(GdcSlideReader(path))
        reader.source_provenance = provenance
        return reader
    return SlideReader(path)


# ------------------------------------------------------------------ Deep Zoom


def dzi_max_level(width0: int, height0: int) -> int:
    return int(math.ceil(math.log2(max(width0, height0))))


def dzi_level_size(width0: int, height0: int, z: int, zmax: int) -> tuple[int, int]:
    scale = 2 ** (zmax - z)
    return int(math.ceil(width0 / scale)), int(math.ceil(height0 / scale))


def dzi_scale(z: int, zmax: int) -> float:
    return float(2 ** (zmax - z))


def dzi_xml(width0: int, height0: int, tile_size: int, overlap: int, fmt: str = "jpg") -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Image xmlns="http://schemas.microsoft.com/deepzoom/2008" '
        f'Format="{fmt}" Overlap="{overlap}" TileSize="{tile_size}">\n'
        f'  <Size Width="{width0}" Height="{height0}"/>\n'
        "</Image>\n"
    )


def _pick_native_level(reader: SlideReader, scale: float) -> tuple[int, float]:
    """选择下采样不小于目标缩放的最小原生层，返回 (level, 需再缩放的倍数)。"""
    dims = reader.level_dimensions
    w0 = dims[0][0]
    best = 0
    for i, (w, _) in enumerate(dims):
        ds = w0 / w if w else 1.0
        if ds <= scale + 1e-6:
            best = i
    ds_best = w0 / dims[best][0] if dims[best][0] else 1.0
    return best, scale / ds_best if ds_best else 1.0


def render_dzi_tile(
    reader: SlideReader,
    z: int,
    x: int,
    y: int,
    tile_size: int | None = None,
    overlap: int | None = None,
) -> Image.Image:
    """渲染 DZI 瓦片（含 overlap 边距）。"""
    tile_size = tile_size or settings.dzi_tile_size
    overlap = settings.dzi_overlap if overlap is None else overlap
    meta = reader.metadata()
    w0, h0 = meta.width0, meta.height0
    zmax = dzi_max_level(w0, h0)
    scale = dzi_scale(z, zmax)
    lvl_w, lvl_h = dzi_level_size(w0, h0, z, zmax)

    core_x = x * tile_size
    core_y = y * tile_size
    core_w = max(0, min(tile_size, lvl_w - core_x))
    core_h = max(0, min(tile_size, lvl_h - core_y))
    if core_w == 0 or core_h == 0:
        return Image.new("RGB", (1, 1), (255, 255, 255))

    left = overlap if x > 0 else 0
    top = overlap if y > 0 else 0
    right = overlap if core_x + core_w < lvl_w else 0
    bottom = overlap if core_y + core_h < lvl_h else 0

    # 目标层像素 -> level 0 像素
    src_x = int(math.floor((core_x - left) * scale))
    src_y = int(math.floor((core_y - top) * scale))
    src_w = int(math.ceil((core_w + left + right) * scale))
    src_h = int(math.ceil((core_h + top + bottom) * scale))

    native_level, extra = _pick_native_level(reader, scale)
    region = reader.read_region(src_x, src_y, src_w, src_h, native_level)
    img = Image.fromarray(region)
    out_w = core_w + left + right
    out_h = core_h + top + bottom
    if img.size != (out_w, out_h):
        img = img.resize((out_w, out_h), Image.LANCZOS if scale > 1 else Image.BILINEAR)
    return img


def render_thumbnail(reader: SlideReader, max_size: int = 512) -> Image.Image:
    meta = reader.metadata()
    scale = max(meta.width0, meta.height0) / max_size
    if scale <= 1:
        arr = reader.read_region(0, 0, meta.width0, meta.height0, 0)
        return Image.fromarray(arr)
    zmax = dzi_max_level(meta.width0, meta.height0)
    z = max(0, zmax - int(math.ceil(math.log2(scale))))
    s = dzi_scale(z, zmax)
    native_level, _ = _pick_native_level(reader, s)
    arr = reader.read_region(0, 0, meta.width0, meta.height0, native_level)
    img = Image.fromarray(arr)
    img.thumbnail((max_size, max_size), Image.LANCZOS)
    return img
