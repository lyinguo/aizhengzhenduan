"""Real BCI H&E to HER2-IHC prediction. No color-filter fallback exists."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import math
from pathlib import Path
import time

import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.services.analysis.base import AnalysisContext, AnalysisResult, roi_bounds, write_json
from app.services.slide_io import get_reader, dzi_max_level
from app.services.intensity import image_intensity_statistics

WEIGHTS_SHA256 = "af1cabeaca25e8fb44f6240498f83e8332186905999b2329277ae144833cde91"
SOURCE = "https://github.com/bupt-ai-cz/BCI/releases/tag/v1.0"
NOTE = "BCI 乳腺 H&E 到 HER2 虚拟预测，仅限非商业研究；不是实际免疫组化检测，不提供 HER2 临床评分。分块边缘可能存在接缝，跨器官与扫描尺度泛化未经验证。"


def available() -> bool:
    settings = get_settings()
    return bool(settings.research_models_enabled and settings.her2_weights_path and Path(settings.her2_weights_path).is_file())


@lru_cache(maxsize=2)
def load_generator(path: str, device: str):
    import torch
    from app.services.bci_network import Attention_UnetGenerator
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != WEIGHTS_SHA256:
        raise RuntimeError("BCI 权重校验失败，未执行推理")
    model = Attention_UnetGenerator(3, 3, 5)
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True, mmap=True), strict=True)
    return model.to(device).eval()


def predict(model, rgb: np.ndarray, device: str) -> np.ndarray:
    import torch
    h, w = rgb.shape[:2]
    # Author's no-resize preprocessing rounds dimensions to the network divisor.
    # Padding preserves level-0 coordinates; crop only the padding after inference.
    ph, pw = max(32, math.ceil(h / 32) * 32), max(32, math.ceil(w / 32) * 32)
    padded = np.pad(rgb, ((0, ph - h), (0, pw - w), (0, 0)), mode="edge") if (ph, pw) != (h, w) else rgb
    if not padded.flags.writeable or not padded.flags.c_contiguous:
        padded = padded.copy()
    tensor = torch.from_numpy(padded).to(device).permute(2, 0, 1).float().unsqueeze(0)
    tensor.div_(127.5).sub_(1)
    with torch.inference_mode():
        output = model(tensor)
    if output.shape != tensor.shape or not torch.isfinite(output).all():
        raise RuntimeError("BCI 返回了无效图像")
    return ((output[0].clamp(-1, 1).permute(1, 2, 0).cpu().numpy() + 1) * 127.5).astype(np.uint8)[:h, :w]


def write_rgb_pyramid(root: Path, image: Image.Image, zmax: int) -> dict:
    width, height = image.size
    for level in range(zmax, -1, -1):
        size = (max(1, math.ceil(width / 2 ** (zmax - level))), max(1, math.ceil(height / 2 ** (zmax - level))))
        current = image if level == zmax else image.resize(size, Image.Resampling.BILINEAR)
        directory = root / "overlay" / str(level)
        directory.mkdir(parents=True, exist_ok=True)
        for y in range(0, size[1], 254):
            for x in range(0, size[0], 254):
                current.crop((x, y, min(x + 254, size[0]), min(y + 254, size[1]))).save(directory / f"{x // 254}_{y // 254}.png")
    return {"type": "rgb", "width": width, "height": height, "max_level": zmax,
            "tile_size": 254, "downsample": 1, "legend": [], "default_opacity": 1,
            "tile_url_template": "/overlay/{z}/{x}_{y}.png"}


def run(ctx: AnalysisContext) -> AnalysisResult:
    if ctx.params.get('_whole_slide_streaming'):
        from app.services.analysis.streaming_stain import run as stream
        return stream(ctx,'virtual_her2')
    settings = get_settings()
    if not available():
        raise RuntimeError("未启用研究用途或缺少 BCI 权重；不会生成模拟染色")
    x0, y0, x1, y1 = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    if ctx.roi and ctx.roi.get("type") == "polygon":
        raise RuntimeError("虚拟染色目前支持整片与矩形 ROI")
    if (x1 - x0) * (y1 - y0) > settings.virtual_stain_max_pixels:
        raise RuntimeError("虚拟染色区域超过上限，请框选较小 ROI")
    model = load_generator(getattr(ctx, "local_weights", None) or settings.her2_weights_path, ctx.device)
    reader = get_reader(str(ctx.slide_path))
    canvas = Image.new("RGBA", (x1 - x0, y1 - y0))
    step = 1024
    total = math.ceil((x1 - x0) / step) * math.ceil((y1 - y0) / step)
    start, done = time.monotonic(), 0
    for y in range(y0, y1, step):
        for x in range(x0, x1, step):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            width, height = min(step, x1 - x), min(step, y1 - y)
            rgb = reader.read_region(x, y, width, height, 0)[:, :, :3]
            canvas.paste(Image.fromarray(predict(model, rgb, ctx.device)).convert("RGBA"), (x - x0, y - y0))
            done += 1
            ctx.report("compute", done, total)
    # Store a bounded ROI pyramid with its level-0 origin, never allocate a WSI-sized canvas.
    overlay = write_rgb_pyramid(ctx.artifact_dir, canvas, dzi_max_level(*canvas.size))
    overlay.update({"origin_x": x0, "origin_y": y0})
    canvas.convert("RGB").save(ctx.artifact_dir / "virtual-her2.png")
    summary = {"kind": "virtual_her2", "result_name": "H&E→HER2 虚拟染色（研究预测）",
        "algorithm_version": "bci-attention-unet32@1.0.0", "scope": ctx.roi or {"type": "whole_slide"},
        "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
        "output_pixels": (x1 - x0) * (y1 - y0), "note": NOTE, "warnings": [NOTE],
        "model": {"name": "BCI released attention_unet_32", "weights_sha256": WEIGHTS_SHA256,
                  "source": SOURCE, "license": "BCI noncommercial research", "input": "RGB / 127.5 - 1", "tile_size": step},
        "elapsed_seconds": round(time.monotonic() - start, 3), "device": {"type": ctx.device}}
    summary.update(image_intensity_statistics(canvas))
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(ctx.artifact_dir / "manifest.json", {"schema_version": 1, "summary": "summary.json", "overlay": overlay,
        "image": "virtual-her2.png", "coordinate_space": "level0_px"})
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type": ctx.device})
