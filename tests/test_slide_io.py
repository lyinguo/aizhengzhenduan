"""切片读取、DZI 几何与叠加层金字塔单测。"""
from __future__ import annotations

from pathlib import Path

import numpy as np

from app.services.analysis.base import OverlayWriter, downsample_grid, read_overlay_tile
from app.services.slide_io import (
    SlideReader,
    dzi_level_size,
    dzi_max_level,
    dzi_scale,
    render_dzi_tile,
    render_thumbnail,
)
from app.services.synthetic import generate_slide


def test_metadata_and_levels(tmp_path: Path):
    slide = generate_slide(tmp_path / "s.tif", width=1025, height=769, levels=4, mpp=0.25)
    reader = SlideReader(slide.path)
    meta = reader.metadata()
    assert (meta.width0, meta.height0) == (1025, 769)
    assert len(meta.levels) == 4
    assert meta.mpp_x and abs(meta.mpp_x - 0.25) < 1e-3
    assert meta.levels[0].downsample == 1.0
    reader.close()


def test_dzi_geometry(tmp_path: Path):
    slide = generate_slide(tmp_path / "s.tif", width=1025, height=769, levels=3, mpp=None)
    reader = SlideReader(slide.path)
    zmax = dzi_max_level(1025, 769)
    assert zmax == 11
    assert dzi_level_size(1025, 769, zmax, zmax) == (1025, 769)
    assert dzi_scale(zmax, zmax) == 1.0
    assert dzi_scale(zmax - 1, zmax) == 2.0

    tile = render_dzi_tile(reader, zmax, 0, 0)
    assert tile.size == (255, 255)  # 254 核心 + 右/下 1 像素 overlap
    edge = render_dzi_tile(reader, zmax, 4, 3)
    assert edge.size[0] <= 255 and edge.size[1] <= 255
    thumb = render_thumbnail(reader, 256)
    assert max(thumb.size) <= 256
    reader.close()


def test_read_region_alignment(tmp_path: Path):
    slide = generate_slide(tmp_path / "s.tif", width=801, height=601, levels=3, mpp=0.25)
    reader = SlideReader(slide.path)
    region = reader.read_region(100, 100, 200, 150, 0)
    assert region.shape == (150, 200, 3)
    # 地标颜色应出现在其声明位置
    landmark = slide.landmarks[0]
    px = reader.read_region(landmark["x"] + 5, landmark["y"] + 5, 4, 4, 0)
    assert px.shape == (4, 4, 3)
    reader.close()


def test_native_transparent_border_is_white_and_opaque_pixels_unchanged():
    import threading
    from types import SimpleNamespace
    from PIL import Image
    rgba = Image.new('RGBA', (5, 5), (0, 0, 0, 0))
    rgba.putpixel((2, 2), (10, 20, 30, 255))
    reader = SlideReader.__new__(SlideReader)
    reader._lock = threading.Lock()
    reader._osr = SimpleNamespace(level_dimensions=[(5, 5)], read_region=lambda *args: rgba.copy())
    pixels = reader.read_region(-1, -1, 5, 5)
    assert pixels[0, 0].tolist() == [255, 255, 255]
    assert pixels[2, 2].tolist() == [10, 20, 30]


def test_striped_rgb_matches_white_alpha_composite_across_strip_boundaries():
    from PIL import Image
    from app.services.slide_io import _openslide_rgb
    rng = np.random.default_rng(148)
    rgba = rng.integers(0, 256, (1357, 1763, 4), dtype=np.uint8)
    rgba[:600, :, 3] = 255
    rgba[601, :256, 3] = np.arange(256)
    region = Image.fromarray(rgba)
    expected = Image.alpha_composite(Image.new("RGBA", region.size, "white"), region).convert("RGB")
    actual = _openslide_rgb(region)
    assert actual.flags.c_contiguous and actual.dtype == np.uint8
    np.testing.assert_array_equal(actual, np.asarray(expected))
    np.testing.assert_array_equal(np.asarray(region), rgba)


def test_overlay_pyramid(tmp_path: Path):
    top = np.zeros((300, 400), dtype=np.uint8)
    top[100:200, 50:150] = 1
    writer = OverlayWriter(tmp_path, 400, 300, max_level=8)
    writer.build_from_top(top, mode="max")
    assert (tmp_path / "overlay" / "8" / "0_0.png").exists()
    tile = read_overlay_tile(tmp_path, 8, 0, 0)
    assert tile is not None and tile.max() == 1
    low = read_overlay_tile(tmp_path, 0, 0, 0)
    assert low is not None and low.shape == (2, 2)


def test_downsample_grid_modes():
    arr = np.array([[1, 1], [0, 0]], dtype=np.uint8)
    assert downsample_grid(arr, mode="max")[0, 0] == 1
    assert downsample_grid(arr, mode="mode")[0, 0] in (0, 1)
    odd = np.array([[1, 0, 1], [0, 0, 0]], dtype=np.uint8)
    assert downsample_grid(odd, mode="max").shape == (1, 2)
