"""tissue_mask 黄金样例与边界单测（不依赖数据库）。"""
from __future__ import annotations

import numpy as np
import torch

from app.services.analysis.tissue_mask import _foreground


def foreground_mask(rgb: np.ndarray) -> np.ndarray:
    img = torch.from_numpy(rgb.astype(np.float32))
    hi = img.max(dim=2).values
    lo = img.min(dim=2).values
    candidate = ((hi - lo >= 20) & (hi <= 250) & (lo <= 220)).float().unsqueeze(0).unsqueeze(0)
    return _foreground(candidate).numpy().astype(bool)


def test_golden_5x5_plus_shape():
    """5×5 白底、中间 3×3 为 (165,75,150)：仅正中及上下左右 5 格为前景。"""
    rgb = np.full((5, 5, 3), 255, dtype=np.uint8)
    rgb[1:4, 1:4] = (165, 75, 150)
    mask = foreground_mask(rgb)
    assert int(mask.sum()) == 5
    assert mask[2, 2] and mask[1, 2] and mask[3, 2] and mask[2, 1] and mask[2, 3]
    assert not mask[1, 1] and not mask[1, 3] and not mask[3, 1] and not mask[3, 3]
    assert not mask[0, 0]


def test_all_white_is_empty():
    rgb = np.full((8, 8, 3), 255, dtype=np.uint8)
    assert int(foreground_mask(rgb).sum()) == 0


def test_saturated_dark_is_not_candidate():
    """过暗（lo > 220 不成立）或过亮（hi > 250）都不应成为候选。"""
    rgb = np.full((5, 5, 3), 255, dtype=np.uint8)
    rgb[1:4, 1:4] = (255, 250, 245)  # hi=255 > 250
    assert int(foreground_mask(rgb).sum()) == 0

    rgb[1:4, 1:4] = (240, 230, 225)  # hi-lo=15 < 20
    assert int(foreground_mask(rgb).sum()) == 0


def test_odd_size_and_border():
    """奇数尺寸与贴边色块：贴边处邻域不足 5 个候选，不应判为前景。"""
    rgb = np.full((7, 9, 3), 255, dtype=np.uint8)
    rgb[0:2, 0:2] = (165, 75, 150)  # 左上角 2×2，邻域候选最多 4 个
    mask = foreground_mask(rgb)
    assert int(mask.sum()) == 0

    rgb = np.full((7, 9, 3), 255, dtype=np.uint8)
    rgb[2:5, 2:5] = (165, 75, 150)
    mask = foreground_mask(rgb)
    assert int(mask.sum()) == 5


def test_torch_and_numpy_agree():
    rng = np.random.default_rng(0)
    rgb = rng.integers(120, 255, size=(32, 32, 3), dtype=np.uint8)
    torch_mask = foreground_mask(rgb)

    arr = rgb.astype(np.int32)
    hi = arr.max(axis=2)
    lo = arr.min(axis=2)
    candidate = ((hi - lo >= 20) & (hi <= 250) & (lo <= 220)).astype(np.int32)
    counts = np.zeros_like(candidate)
    padded = np.pad(candidate, 1)
    for dy in range(3):
        for dx in range(3):
            counts += padded[dy : dy + candidate.shape[0], dx : dx + candidate.shape[1]]
    numpy_mask = counts >= 5
    assert np.array_equal(torch_mask, numpy_mask)
