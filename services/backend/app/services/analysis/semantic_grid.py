"""Partition the classification grid independently of the classifier's patch size."""
import math


def choose_downsample(
    width0: int, height0: int, max_cells: int = 40_000, min_ds: int = 16, patch_size: int | None = None
) -> float:
    """选择分析网格下采样倍数。

    patch_size 显式指定时直接使用（应与训练图块尺寸一致），否则按网格单元上限自适应。
    """
    if patch_size:
        return float(patch_size)
    ds = float(min_ds)
    while (width0 / ds) * (height0 / ds) > max_cells:
        ds *= 2
    return ds


def dimensions(width, height, ds):
    cols, rows = math.ceil(width / ds), math.ceil(height / ds)
    block = max(1, min(32, int(4096 / ds)))
    return cols, rows, block


def limits(cols, rows, block):
    recommended = math.ceil(cols / block) * math.ceil(rows / block)
    return recommended, min(cols * rows, max(65536, recommended))


def partitions(cols, rows, count):
    """Split into exactly count nonempty, disjoint rectangles in grid coordinates."""
    bands = max(math.ceil(count / cols), min(rows, count, math.floor(math.sqrt(count * rows / cols) + 0.5)))
    for band in range(bands):
        top = band * rows // bands
        bottom = (band + 1) * rows // bands
        across = count // bands + int(band < count % bands)
        for i in range(across):
            left = i * cols // across
            right = (i + 1) * cols // across
            yield left, top, right - left, bottom - top


SAMPLED = "sampled-grid-v1"


def sampled_layout(width, height, native, count, input_size):
    """Use a common slide-wide lattice, with up to 8x8 local scores per partition."""
    # For large counts grow the sampling budget sublinearly. Limit the decoded
    # core to half the network edge to take advantage of real WSI pyramid levels.
    edge = min(256, max(16, int(input_size) // 2))
    budget = max(count, min(64 * count, 192 * math.sqrt(count)))
    ideal = max(math.sqrt(width * height / budget), max(width, height) / budget)
    # Round near a pyramid scale up, including scanners with a fractional level ratio.
    step = max(int(native), math.ceil(ideal), math.floor(ideal / edge + .5) * edge + 1)
    while math.ceil(width / step) * math.ceil(height / step) < count:
        step = max(int(native), step // 2)
        if step == native:
            break
    return step, edge


def window_plan(cols, rows, block, count=None):
    """Keep the parent partition index even when bounded reads split a large region."""
    regions = partitions(cols, rows, count) if count else [(0, 0, cols, rows)]
    index = 0
    for parent, (left, top, width, height) in enumerate(regions):
        for y in range(top, top + height, block):
            for x in range(left, left + width, block):
                yield (parent if count else index), (x, y, min(block, left + width - x), min(block, top + height - y))
                index += 1


def read_windows(cols, rows, block, count=None):
    for _, window in window_plan(cols, rows, block, count):
        yield window
