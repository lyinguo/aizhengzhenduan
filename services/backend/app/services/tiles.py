"""瓦片与叠加层渲染服务：原图 DZI 瓦片、缩略图、结果叠加层 PNG。"""
from __future__ import annotations

import json
from functools import lru_cache
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.core.errors import AppError
from app.services.analysis.base import read_overlay_tile
from app.services.slide_io import (
    dzi_max_level,
    dzi_xml,
    get_reader,
    render_dzi_tile,
    render_thumbnail,
)

settings = get_settings()


def _hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


def slide_tile_path(slide_id: str, z: int, x: int, y: int) -> Path:
    return settings.tile_cache_path / slide_id / str(z) / f"{x}_{y}.jpg"


def render_slide_tile(slide_id: str, source_path: str, z: int, x: int, y: int) -> bytes:
    cache_path = slide_tile_path(slide_id, z, x, y)
    if cache_path.exists():
        return cache_path.read_bytes()
    reader = get_reader(source_path)
    img = render_dzi_tile(reader, z, x, y)
    buf = BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=settings.jpeg_quality)
    data = buf.getvalue()
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_bytes(data)
    except OSError:
        pass
    return data


def slide_dzi(source_path: str) -> str:
    reader = get_reader(source_path)
    meta = reader.metadata()
    return dzi_xml(meta.width0, meta.height0, settings.dzi_tile_size, settings.dzi_overlap)


def slide_thumbnail(slide_id: str, source_path: str, max_size: int = 512) -> bytes:
    cache_path = settings.tile_cache_path / slide_id / "thumbnail.jpg"
    if cache_path.exists():
        return cache_path.read_bytes()
    reader = get_reader(source_path)
    img = render_thumbnail(reader, max_size)
    buf = BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=88)
    data = buf.getvalue()
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_bytes(data)
    except OSError:
        pass
    return data


def slide_levels(source_path: str) -> dict:
    reader = get_reader(source_path)
    meta = reader.metadata()
    payload = {
        "width": meta.width0,
        "height": meta.height0,
        "zmax": dzi_max_level(meta.width0, meta.height0),
        "tile_size": settings.dzi_tile_size,
        "overlap": settings.dzi_overlap,
        "levels": [level.as_dict() for level in meta.levels],
        "mpp_x": meta.mpp_x,
        "mpp_y": meta.mpp_y,
        "backend": meta.backend,
    }
    if meta.extra:
        payload["source"] = meta.extra
    return payload


# ------------------------------------------------------------------ 叠加层


def load_manifest(artifact_dir: str) -> dict:
    path = Path(artifact_dir) / "manifest.json"
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=4096)
def _lut_for(kind: str, palette_json: str, ramp_json: str) -> np.ndarray:
    lut = np.zeros((256, 4), dtype=np.uint8)
    if kind == "heatmap":
        ramp = json.loads(ramp_json)
        stops = [(int(pos), _hex_to_rgb(color)) for pos, color in ramp]
        for value in range(1, 256):
            lower = [s for s in stops if s[0] <= value]
            upper = [s for s in stops if s[0] >= value]
            lo = lower[-1] if lower else stops[0]
            hi = upper[0] if upper else stops[-1]
            if hi[0] == lo[0]:
                rgb = lo[1]
            else:
                t = (value - lo[0]) / (hi[0] - lo[0])
                rgb = tuple(int(lo[1][i] + (hi[1][i] - lo[1][i]) * t) for i in range(3))
            lut[value] = (*rgb, 255)
        return lut
    palette = json.loads(palette_json)
    for key, color in palette.items():
        idx = int(key)
        if 0 < idx < 256:
            lut[idx] = (*_hex_to_rgb(color), 255)
    return lut


def render_overlay_tile(
    artifact_dir: str,
    overlay: dict,
    z: int,
    x: int,
    y: int,
    classes: list[str] | None = None,
    intensity_range: tuple[int, int] | None = None,
) -> bytes:
    if intensity_range is not None:
        intensity_range = validate_intensity_range(*intensity_range)
        if overlay.get("type") not in {"rgb", "image", "heatmap"}:
            raise AppError("INVALID_FILTER", "亮度筛选仅适用于染色图像或连续热图", 422)
    # Legacy virtual stains use "image" and already contain RGBA pixels.
    # A class-label lookup would discard their colors and alpha channel.
    if overlay.get("type") in {"rgb", "image"}:
        path = Path(artifact_dir) / "overlay" / str(z) / f"{x}_{y}.png"
        if not path.is_file():
            return _transparent_png()
        if intensity_range is None:
            return path.read_bytes()
        with Image.open(path) as image:
            rgba = np.array(image.convert("RGBA"))
            values = np.asarray(image.convert("L"))
        lo, hi = intensity_range
        rgba[(values < lo) | (values > hi), 3] = 0
        buf = BytesIO()
        Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=True)
        return buf.getvalue()
    arr = read_overlay_tile(Path(artifact_dir), z, x, y)
    if arr is None:
        return _transparent_png()
    kind = overlay.get("type", "mask")
    if kind == "heatmap":
        lut = _lut_for("heatmap", "{}", json.dumps(overlay.get("ramp") or [[0, "#000000"], [255, "#D64550"]]))
    else:
        palette = dict(overlay.get("palette") or {})
        if classes:
            keep = {str(c) for c in classes}
            palette = {k: v for k, v in palette.items() if k in keep}
        lut = _lut_for(kind, json.dumps(palette, sort_keys=True), "{}")
    rgba = lut[arr]
    if intensity_range is not None:
        lo, hi = intensity_range
        rgba[(arr < lo) | (arr > hi), 3] = 0
    buf = BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def validate_intensity_range(low: int | None, high: int | None) -> tuple[int, int] | None:
    if low is None and high is None:
        return None
    if type(low) is not int or type(high) is not int or not 0 <= low <= high <= 255:
        raise AppError("INVALID_FILTER", "亮度筛选需要0至255内的完整递增区间", 422)
    return low, high


def _transparent_png() -> bytes:
    buf = BytesIO()
    Image.new("RGBA", (1, 1), (0, 0, 0, 0)).save(buf, format="PNG")
    return buf.getvalue()


def transparent_png() -> bytes:
    return _transparent_png()


def overlay_tile_bounds(overlay: dict, z: int, x: int, y: int) -> dict:
    tile = int(overlay.get("tile_size", 254))
    scale = 2 ** (int(overlay["max_level"]) - z)
    width = int(np.ceil(overlay["width"] / scale))
    height = int(np.ceil(overlay["height"] / scale))
    return {
        "x": x * tile,
        "y": y * tile,
        "width": min(tile, max(0, width - x * tile)),
        "height": min(tile, max(0, height - y * tile)),
    }
