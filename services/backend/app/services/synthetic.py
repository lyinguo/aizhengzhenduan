"""程序化生成 H&E 风格的合成全切片与带标签图块数据集。

用途：
1. 无需外部数据即可提供演示切片（含跨瓦片地标、奇数尺寸、有/无 mpp 校准）。
2. 为训练台提供带真值标签的样例数据集（合成组织的类别图已知）。
"""
from __future__ import annotations

import json
import math
import random
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image, ImageDraw, ImageFilter

# 组织类别及其配色/纹理参数
CLASSES: dict[str, dict] = {
    "tumor": {
        "name_zh": "肿瘤组织",
        "color": (196, 150, 196),
        "nuclei_color": (72, 40, 120),
        "nuclei_density": 0.0042,
        "nuclei_radius": (5, 9),
        "noise": 10,
    },
    "stroma": {
        "name_zh": "纤维间质",
        "color": (232, 184, 200),
        "nuclei_color": (120, 80, 140),
        "nuclei_density": 0.0009,
        "nuclei_radius": (3, 5),
        "noise": 8,
    },
    "lymphocyte": {
        "name_zh": "炎症细胞",
        "color": (222, 190, 214),
        "nuclei_color": (52, 30, 96),
        "nuclei_density": 0.0075,
        "nuclei_radius": (3, 4),
        "noise": 7,
    },
    "necrosis": {
        "name_zh": "坏死组织",
        "color": (226, 208, 214),
        "nuclei_color": (150, 120, 150),
        "nuclei_density": 0.0002,
        "nuclei_radius": (2, 3),
        "noise": 14,
    },
    "adipose": {
        "name_zh": "脂肪组织",
        "color": (246, 238, 240),
        "nuclei_color": (140, 100, 150),
        "nuclei_density": 0.0003,
        "nuclei_radius": (3, 4),
        "noise": 5,
    },
    "normal": {
        "name_zh": "正常上皮",
        "color": (214, 170, 204),
        "nuclei_color": (88, 56, 130),
        "nuclei_density": 0.0026,
        "nuclei_radius": (4, 6),
        "noise": 9,
    },
}

CLASS_ORDER = list(CLASSES.keys())
CLASS_COLORS = {
    "tumor": "#D64550",
    "stroma": "#3E8EDE",
    "lymphocyte": "#F2A03D",
    "necrosis": "#8D6E63",
    "adipose": "#9CCC65",
    "normal": "#26A69A",
    "background": "#ECEFF1",
}


@dataclass
class Region:
    cls: str
    cx: float
    cy: float
    rx: float
    ry: float
    rotation: float = 0.0
    kind: str = "ellipse"

    def contains(self, x: float, y: float) -> bool:
        dx, dy = x - self.cx, y - self.cy
        cos_r, sin_r = math.cos(self.rotation), math.sin(self.rotation)
        px = dx * cos_r + dy * sin_r
        py = -dx * sin_r + dy * cos_r
        return (px / self.rx) ** 2 + (py / self.ry) ** 2 <= 1.0


@dataclass
class SyntheticSlide:
    path: Path
    width: int
    height: int
    mpp: float | None
    regions: list[Region] = field(default_factory=list)
    landmarks: list[dict] = field(default_factory=list)
    label_map: np.ndarray | None = None
    label_scale: int = 8

    def class_at(self, x: float, y: float) -> str:
        """返回 level 0 坐标 (x, y) 处的组织类别。"""
        if self.label_map is not None:
            lx = min(self.label_map.shape[1] - 1, max(0, int(x / self.label_scale)))
            ly = min(self.label_map.shape[0] - 1, max(0, int(y / self.label_scale)))
            idx = int(self.label_map[ly, lx])
            return CLASS_ORDER[idx] if 0 <= idx < len(CLASS_ORDER) else "background"
        for region in reversed(self.regions):
            if region.contains(x, y):
                return region.cls
        return "background"


def _layout(width: int, height: int, rng: random.Random) -> list[Region]:
    regions: list[Region] = []
    # 大块间质背景
    regions.append(Region("stroma", width * 0.5, height * 0.5, width * 0.42, height * 0.40, 0.15))
    # 肿瘤巢
    for _ in range(5):
        regions.append(
            Region(
                "tumor",
                rng.uniform(0.22, 0.78) * width,
                rng.uniform(0.25, 0.75) * height,
                rng.uniform(0.07, 0.13) * width,
                rng.uniform(0.07, 0.13) * height,
                rng.uniform(0, math.pi),
            )
        )
    # 炎症细胞浸润
    for _ in range(4):
        regions.append(
            Region(
                "lymphocyte",
                rng.uniform(0.2, 0.8) * width,
                rng.uniform(0.2, 0.8) * height,
                rng.uniform(0.04, 0.07) * width,
                rng.uniform(0.04, 0.07) * height,
                rng.uniform(0, math.pi),
            )
        )
    # 坏死区
    for _ in range(2):
        regions.append(
            Region(
                "necrosis",
                rng.uniform(0.3, 0.7) * width,
                rng.uniform(0.3, 0.7) * height,
                rng.uniform(0.05, 0.08) * width,
                rng.uniform(0.05, 0.08) * height,
                rng.uniform(0, math.pi),
            )
        )
    # 脂肪
    for _ in range(3):
        regions.append(
            Region(
                "adipose",
                rng.uniform(0.15, 0.85) * width,
                rng.uniform(0.15, 0.85) * height,
                rng.uniform(0.05, 0.09) * width,
                rng.uniform(0.05, 0.09) * height,
                rng.uniform(0, math.pi),
            )
        )
    # 正常上皮
    for _ in range(3):
        regions.append(
            Region(
                "normal",
                rng.uniform(0.15, 0.85) * width,
                rng.uniform(0.15, 0.85) * height,
                rng.uniform(0.05, 0.08) * width,
                rng.uniform(0.05, 0.08) * height,
                rng.uniform(0, math.pi),
            )
        )
    return regions


def _render_label_map(regions: list[Region], width: int, height: int, scale: int) -> np.ndarray:
    w, h = max(1, width // scale), max(1, height // scale)
    img = Image.new("L", (w, h), 255)
    draw = ImageDraw.Draw(img)
    for region in regions:
        idx = CLASS_ORDER.index(region.cls)
        cx, cy = region.cx / scale, region.cy / scale
        rx, ry = region.rx / scale, region.ry / scale
        pts = []
        for i in range(72):
            t = 2 * math.pi * i / 72
            px, py = rx * math.cos(t), ry * math.sin(t)
            cos_r, sin_r = math.cos(region.rotation), math.sin(region.rotation)
            pts.append((cx + px * cos_r - py * sin_r, cy + px * sin_r + py * cos_r))
        draw.polygon(pts, fill=idx)
    return np.asarray(img, dtype=np.uint8)


def _texture_for_class(cls: str, shape: tuple[int, int], rng: np.random.Generator) -> np.ndarray:
    spec = CLASSES[cls]
    h, w = shape
    base = np.empty((h, w, 3), dtype=np.float32)
    base[:] = spec["color"]
    noise = rng.normal(0, spec["noise"], size=(h, w, 1)).astype(np.float32)
    base += noise
    return np.clip(base, 0, 255)


def _draw_nuclei(
    canvas: Image.Image,
    mask: np.ndarray,
    cls: str,
    rng: random.Random,
) -> None:
    spec = CLASSES[cls]
    h, w = mask.shape
    count = int(mask.sum() * spec["nuclei_density"])
    if count <= 0:
        return
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return
    picks = rng.sample(range(len(xs)), min(count, len(xs)))
    draw = ImageDraw.Draw(canvas)
    rmin, rmax = spec["nuclei_radius"]
    color = spec["nuclei_color"]
    for i in picks:
        cx, cy = int(xs[i]), int(ys[i])
        r = rng.uniform(rmin, rmax)
        jitter = rng.randint(-12, 12)
        fill = tuple(max(0, min(255, c + jitter)) for c in color)
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fill)
    if cls == "adipose":
        # 脂肪空泡
        for i in picks:
            cx, cy = int(xs[i]), int(ys[i])
            r = rng.uniform(18, 34)
            draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(214, 168, 190), width=3)
    if cls == "stroma":
        for _ in range(min(count, 400)):
            i = rng.randrange(len(xs))
            cx, cy = int(xs[i]), int(ys[i])
            length = rng.uniform(30, 90)
            ang = rng.uniform(0, math.pi)
            draw.line(
                [cx, cy, cx + length * math.cos(ang), cy + length * math.sin(ang)],
                fill=(206, 150, 176),
                width=2,
            )


def generate_slide(
    path: str | Path,
    *,
    width: int = 6001,
    height: int = 4503,
    levels: int = 5,
    tile: int = 256,
    mpp: float | None = 0.25,
    seed: int = 20261207,
    label_scale: int = 8,
) -> SyntheticSlide:
    """生成合成金字塔 TIFF，并返回带类别图与地标信息的描述对象。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    np_rng = np.random.default_rng(seed)

    regions = _layout(width, height, rng)
    label_map = _render_label_map(regions, width, height, label_scale)

    # 逐类别渲染纹理
    canvas = Image.new("RGB", (width, height), (250, 249, 246))
    label_full = np.asarray(
        Image.fromarray(label_map).resize((width, height), Image.NEAREST), dtype=np.uint8
    )
    for idx, cls in enumerate(CLASS_ORDER):
        mask = label_full == idx
        if not mask.any():
            continue
        block = _texture_for_class(cls, (height, width), np_rng)
        arr = np.asarray(canvas, dtype=np.float32)
        arr[mask] = block[mask]
        canvas = Image.fromarray(arr.astype(np.uint8))
        _draw_nuclei(canvas, mask, cls, rng)

    # 地标：跨瓦片边界与奇数坐标，用于坐标验收
    landmarks: list[dict] = []
    draw = ImageDraw.Draw(canvas)
    markers = [
        (254 * 3 - 20, 254 * 2 - 20, (220, 40, 40)),
        (1279, 763, (30, 90, 220)),
        (width - 137, height - 91, (20, 150, 60)),
    ]
    for mx, my, color in markers:
        size = 40
        draw.rectangle([mx, my, mx + size, my + size], fill=color)
        draw.rectangle([mx + 10, my + 10, mx + size - 10, my + size - 10], outline=(255, 255, 255), width=3)
        landmarks.append({"x": mx, "y": my, "size": size, "color": list(color)})

    canvas = canvas.filter(ImageFilter.GaussianBlur(radius=0.6))
    base = np.asarray(canvas, dtype=np.uint8)

    pyramid = [base]
    for _ in range(1, levels):
        prev = pyramid[-1]
        img = Image.fromarray(prev)
        new_size = (max(1, math.ceil(prev.shape[1] / 2)), max(1, math.ceil(prev.shape[0] / 2)))
        pyramid.append(np.asarray(img.resize(new_size, Image.BOX), dtype=np.uint8))

    resolution = None
    resolution_unit = None
    if mpp:
        px_per_cm = 10000.0 / mpp
        resolution = (px_per_cm, px_per_cm)
        resolution_unit = "CENTIMETER"

    with tifffile.TiffWriter(str(path), bigtiff=False) as tif:
        tif.write(
            pyramid[0],
            tile=(tile, tile),
            photometric="rgb",
            resolution=resolution,
            resolutionunit=resolution_unit,
            subifds=len(pyramid) - 1,
            metadata=None,
        )
        for arr in pyramid[1:]:
            tif.write(arr, tile=(tile, tile), photometric="rgb", subfiletype=1, metadata=None)

    meta = {
        "width": width,
        "height": height,
        "mpp": mpp,
        "levels": levels,
        "tile": tile,
        "seed": seed,
        "landmarks": landmarks,
        "classes": CLASS_ORDER,
        "regions": [
            {"cls": r.cls, "cx": r.cx, "cy": r.cy, "rx": r.rx, "ry": r.ry, "rotation": r.rotation}
            for r in regions
        ],
    }
    path.with_suffix(".json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    return SyntheticSlide(
        path=path,
        width=width,
        height=height,
        mpp=mpp,
        regions=regions,
        landmarks=landmarks,
        label_map=label_map,
        label_scale=label_scale,
    )


def sample_patches(
    slide: SyntheticSlide,
    out_dir: str | Path,
    *,
    patch_size: int = 256,
    per_class: int = 24,
    seed: int = 7,
    splits: tuple[float, float, float] = (0.7, 0.15, 0.15),
) -> list[dict]:
    """从合成切片按类别采样图块，写出图片并返回样本描述列表。"""
    from app.services.slide_io import SlideReader  # 局部导入避免循环

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    reader = SlideReader(slide.path)
    items: list[dict] = []

    for cls in CLASS_ORDER:
        cls_regions = [r for r in slide.regions if r.cls == cls]
        if not cls_regions:
            continue
        collected = 0
        attempts = 0
        while collected < per_class and attempts < per_class * 40:
            attempts += 1
            region = rng.choice(cls_regions)
            ang = rng.uniform(0, 2 * math.pi)
            rad = math.sqrt(rng.uniform(0, 0.6))
            x = region.cx + rad * region.rx * math.cos(ang)
            y = region.cy + rad * region.ry * math.sin(ang)
            x0 = int(max(0, min(slide.width - patch_size, x - patch_size / 2)))
            y0 = int(max(0, min(slide.height - patch_size, y - patch_size / 2)))
            # 图块中心必须落在该类别内
            if slide.class_at(x0 + patch_size / 2, y0 + patch_size / 2) != cls:
                continue
            arr = reader.read_region(x0, y0, patch_size, patch_size, 0)
            if arr.shape[0] != patch_size or arr.shape[1] != patch_size:
                continue
            fname = f"{cls}_{collected:04d}_{x0}_{y0}.png"
            Image.fromarray(arr).save(out_dir / fname)
            items.append(
                {
                    "label": cls,
                    "image_path": str(out_dir / fname),
                    "patch_x": x0,
                    "patch_y": y0,
                    "patch_size": patch_size,
                    "slide_id": None,
                }
            )
            collected += 1

    rng.shuffle(items)
    n = len(items)
    n_train = int(n * splits[0])
    n_val = int(n * splits[1])
    for i, item in enumerate(items):
        item["split"] = "train" if i < n_train else ("val" if i < n_train + n_val else "test")
    reader.close()
    return items
