"""Logical WSI partitions. Keep storage tiles and model input limits independent."""
import math
from collections import defaultdict

from .semantic_grid import partitions


def nucleus_geometry(mx, my, profile, limit):
    from .hovernext import CONTRACTS
    _, target, source_max, inference_max = CONTRACTS[profile]
    scale = max(mx, my) / target if mx and my else 1.
    edge = min(math.isqrt(min(limit, source_max)), int(math.isqrt(inference_max) / scale), 4096)
    halo = min(max(1, round(224 / scale)), edge // 8)
    step = min(round(1344 / scale), edge - 2 * halo)
    if step < 64:
        raise ValueError("细胞模型像素尺度或分块配置超出支持范围")
    return step, halo


def unit(kind, step):
    if kind == 'nuclei_segmentation':
        return max(64, step // 6)
    return {'virtual_shg': 254, 'virtual_her2': 256, 'lung_segmentation': 128}[kind]


def limits(width, height, step, cell):
    recommended = math.ceil(width / step) * math.ceil(height / step)
    maximum = math.ceil(width / cell) * math.ceil(height / cell)
    return recommended, min(maximum, max(65536, recommended))


def regions(width, height, cell, count):
    cols, rows = math.ceil(width / cell), math.ceil(height / cell)
    if type(count) is not int or not 1 <= count <= cols * rows:
        raise ValueError('分片数量超出图像范围')
    for x, y, w, h in partitions(cols, rows, count):
        yield x * cell, y * cell, min(width, (x+w)*cell), min(height, (y+h)*cell)


def tile_parts(kind, width, height, step, count):
    """Intersect logical partitions with fixed BigTIFF tiles, in level-0 pixels."""
    if not count:
        return {}
    parts = defaultdict(list)
    for l, t, r, b in regions(width, height, unit(kind, step), count):
        for y in range(t // step * step, b, step):
            for x in range(l // step * step, r, step):
                parts[x, y].append((max(l, x), max(t, y), min(r, x+step), min(b, y+step)))
    return parts
