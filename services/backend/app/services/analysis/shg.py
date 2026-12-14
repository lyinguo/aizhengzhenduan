"""Real published CNN prediction; raw values and display contrast are distinct."""
from functools import lru_cache
import hashlib
from pathlib import Path
import time

import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.services.analysis.base import AnalysisContext, AnalysisResult, roi_bounds, write_json
from app.services.analysis.virtual_stain import write_rgb_pyramid
from app.services.slide_io import get_reader, dzi_max_level
from app.services.intensity import image_intensity_statistics

WEIGHTS_SHA256 = "db25debe9240fb08b51cbb9b589d7ecf9cfd347ddde22d18c6fa15ef96987381"
SOURCE = "https://github.com/uw-loci/he_shg_synth_workflow"
NOTE = "真实公开模型生成的 SHG 研究预测，不是实测 SHG，也不是胶原定量或临床结论。没有配对真值验收；扫描尺度和跨器官泛化未验证。作者公开研究评估流程，未明确商业及权重再分发授权；本集成仅供私有研究，权重不随代码分发。"


def available():
    settings = get_settings()
    return bool(settings.research_models_enabled and settings.shg_weights_path and Path(settings.shg_weights_path).is_file())


@lru_cache(maxsize=2)
def load_generator(path, device):
    import torch
    from app.services.shg_network import SHGGenerator, translate_checkpoint
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != WEIGHTS_SHA256:
        raise RuntimeError("SHG 权重校验失败，未执行推理")
    model = SHGGenerator()
    state = torch.load(path, map_location="cpu", weights_only=True)
    model.load_state_dict(translate_checkpoint(state), strict=True)
    del state
    return model.to(device).eval()


def predict(model, rgb, device="cpu", progress=None, cancelled=None, *, extent=None):
    import torch
    # Input may include trailing context. Only blend windows touching the requested output.
    height, width = extent or rgb.shape[:2]
    size, stride = 128, 96
    result, weights = np.zeros((height, width), np.float32), np.zeros((height, width), np.float32)
    ramp = np.minimum(np.arange(1, size + 1), np.arange(size, 0, -1)).astype(np.float32) / (size / 2)
    feather = ramp[:, None] * ramp[None, :]
    positions = [(x, y) for y in range(0, height, stride) for x in range(0, width, stride)]
    batch_size = 32 if device == "cuda" else 1
    def blend(output, batch):
        if output.shape != (len(batch),1,size,size) or not np.isfinite(output).all():
            raise RuntimeError("SHG 模型返回无效图像")
        for (x, y), tile in zip(batch,output):
            h, w = min(size,height-y), min(size,width-x)
            value = tile[0,:h,:w]
            if value.min() < 0 or value.max() > 1:
                raise RuntimeError("SHG 模型强度超出约定范围")
            result[y:y+h,x:x+w] += value * feather[:h,:w]
            weights[y:y+h,x:x+w] += feather[:h,:w]

    pipeline = device == 'cuda' and extent is not None and len(positions) > batch_size
    pending = None
    with torch.inference_mode():
        for start in range(0, len(positions), batch_size):
            if cancelled and cancelled():
                raise RuntimeError("CANCELLED")
            batch = positions[start:start+batch_size]
            patches = []
            for x, y in batch:
                patch = rgb[y:y + size, x:x + size]
                h, w = patch.shape[:2]
                if h != size or w != size:
                    patch = np.pad(patch, ((0, size-h), (0, size-w), (0, 0)),
                                   mode="reflect" if min(h,w)>1 else "edge")
                patches.append(patch)
            # Avoid creating a separate GPU convolution plan for every WSI edge
            # batch size. Only real patches are transferred back and blended.
            if extent and device == "cuda" and len(positions) >= batch_size:
                patches.extend([patches[-1]] * (batch_size - len(batch)))
            tensor = torch.from_numpy(np.stack(patches)).to(device).permute(0,3,1,2).float().div_(255)
            output = model(tensor)[:len(batch)].to('cpu', non_blocking=pipeline)
            if pipeline:
                # Enqueue the next forward pass before blending the previous batch.
                # The event protects host reads even with an asynchronous D2H copy.
                event = torch.cuda.Event()
                event.record()
                if pending is not None:
                    previous, previous_batch, finished = pending
                    finished.synchronize()
                    blend(previous.numpy(), previous_batch)
                pending = (output, batch, event)
            else:
                blend(output.numpy(), batch)
            if progress:
                progress("compute", start+len(batch), len(positions))
        if pending is not None:
            previous, previous_batch, finished = pending
            finished.synchronize()
            blend(previous.numpy(), previous_batch)
    if not (weights > 0).all():
        raise RuntimeError("SHG 结果存在未覆盖像素")
    np.divide(result, weights, out=result)
    return result


def display_image(raw, *, grayscale=False):
    # Author's published display interval; applied only after real inference.
    image = Image.fromarray(np.clip((raw * 255 - 20) * 255 / 160, 0, 255).astype(np.uint8))
    return image if grayscale else image.convert("RGB")


def run(ctx: AnalysisContext):
    if ctx.params.get('_whole_slide_streaming'):
        from app.services.analysis.streaming_stain import run as stream
        return stream(ctx,'virtual_shg')
    if not available():
        raise RuntimeError("未启用研究用途或缺少真实 SHG 权重；不生成滤镜替代结果")
    settings = get_settings()
    x0, y0, x1, y1 = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    if ctx.roi and ctx.roi.get("type") == "polygon":
        raise RuntimeError("SHG 目前支持整图与矩形 ROI")
    if (x1 - x0) * (y1 - y0) > settings.shg_max_pixels:
        raise RuntimeError("SHG 区域超过上限，请框选较小 ROI")
    model = load_generator(getattr(ctx, "local_weights", None) or settings.shg_weights_path, ctx.device)
    rgb = get_reader(str(ctx.slide_path)).read_region(x0, y0, x1 - x0, y1 - y0, 0)[:, :, :3]
    start = time.monotonic()
    raw = predict(model, rgb, ctx.device, ctx.progress, ctx.cancelled)
    Image.fromarray(raw).save(ctx.artifact_dir / "virtual-shg-raw.tiff", compression="tiff_deflate")
    image = display_image(raw)
    image.save(ctx.artifact_dir / "virtual-shg.png")
    overlay = write_rgb_pyramid(ctx.artifact_dir, image, dzi_max_level(*image.size))
    overlay.update({"origin_x": x0, "origin_y": y0})
    summary = {"kind": "virtual_shg", "result_name": "H&E→SHG 虚拟染色（研究预测）",
        "algorithm_version": "uw-loci-shg@native128-linear96-v1", "scope": ctx.roi or {"type": "whole_slide"},
        "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}, "output_pixels": int(raw.size),
        "predicted_intensity": {"min": float(raw.min()), "max": float(raw.max()), "mean": float(raw.mean()),
                                "unit": "unitless model output in [0,1]; not collagen fraction"},
        "note": NOTE, "warnings": [NOTE], "elapsed_seconds": round(time.monotonic() - start, 3), "device": {"type": ctx.device},
        "model": {"name": "UW-LOCI residual SHG generator", "source": SOURCE, "weights_sha256": WEIGHTS_SHA256,
                  "input": "native RGB uint8 / 255", "patch_size": 128, "stride": 96,
                  "stitching": "positive linear feather weighted mean; complete native coverage",
                  "license": "author-published research workflow; commercial/redistribution rights unverified"},
        "display": {"input_interval_uint8": [20, 180], "output_interval_uint8": [0, 255],
                    "raw_file": "virtual-shg-raw.tiff", "display_file": "virtual-shg.png"}}
    summary.update(image_intensity_statistics(image))
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(ctx.artifact_dir / "manifest.json", {"schema_version": 1, "summary": "summary.json", "overlay": overlay,
        "image": "virtual-shg.png", "raw_prediction": "virtual-shg-raw.tiff", "coordinate_space": "level0_px"})
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type": ctx.device})
