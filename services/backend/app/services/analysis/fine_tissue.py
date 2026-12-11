"""Real nine-class colorectal tissue classifier, with explicit physical context."""
from functools import lru_cache
import hashlib
import math
from pathlib import Path
import time

import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.services.analysis.base import AnalysisContext, AnalysisResult, OverlayWriter, roi_bounds, write_json
from app.services.slide_io import get_reader, dzi_max_level

WEIGHTS_SHA256 = "64774e5fdf8786c7f0182eb6a7300d162b12a7a93455805cb2987eb0c12258e0"
LABELS = ["adipose", "background", "debris", "lymphocytes", "mucus", "smooth muscle", "normal colon mucosa",
          "cancer-associated stroma", "colorectal adenocarcinoma epithelium"]
COLORS = ["#e3bc75", "#edf1eb", "#82766f", "#8d6caf", "#73b7c2", "#b586a0", "#5ba083", "#d59656", "#cf5569"]
NOTE = "真实 PathMNIST 九类结直肠组织分类，按图块判断而非细胞分型或逐像素分割；不适用于其他器官。模型预测须复核，不能替代诊断。"


def available():
    settings = get_settings()
    return bool(settings.research_models_enabled and settings.fine_tissue_weights_path and Path(settings.fine_tissue_weights_path).is_file())


@lru_cache(maxsize=2)
def load_model(path, device):
    import torch
    from torch import nn
    from torchvision.models import resnet18
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != WEIGHTS_SHA256:
        raise RuntimeError("PathMNIST 权重校验失败")
    model = resnet18(weights=None, num_classes=9)
    model.conv1 = nn.Conv2d(3, 64, 3, stride=1, padding=1, bias=False)
    model.maxpool = nn.Identity()
    checkpoint = torch.load(path, map_location="cpu", weights_only=True)["net"]
    translated = {key.replace(".shortcut.", ".downsample.").replace("linear.", "fc."): value
                  for key, value in checkpoint.items()}
    model.load_state_dict(translated, strict=True)
    return model.to(device).eval()


def predict(model, images, device="cpu"):
    import torch
    arrays = [np.asarray(image.convert("RGB").resize((28, 28), Image.Resampling.BILINEAR)).copy() for image in images]
    tensor = torch.from_numpy(np.stack(arrays)).permute(0, 3, 1, 2).float().to(device) / 127.5 - 1
    with torch.inference_mode():
        probabilities = model(tensor).softmax(1)
    if probabilities.shape != (len(images), 9) or not torch.isfinite(probabilities).all():
        raise RuntimeError("PathMNIST 模型输出无效")
    return probabilities.cpu().numpy()


def patch_size(mpp_x, mpp_y):
    if mpp_x and mpp_y:
        if not math.isclose(mpp_x, mpp_y, rel_tol=.01):
            raise RuntimeError("细组织分类暂不支持非等距像素，请先校准图像")
        size = round(112 / mpp_x)  # original 224 pixels at 0.5 micrometers/pixel
        if not 8 <= size <= 2048:
            raise RuntimeError("细组织分类的像素尺度超出支持范围")
        return size, []
    return 224, ["缺少像素尺度，采用原生224像素图块；与训练物理范围是否一致尚未验证。"]


def run(ctx: AnalysisContext):
    if not available():
        raise RuntimeError("缺少真实 PathMNIST 权重，不生成细分类占位标签")
    settings = get_settings()
    x0, y0, x1, y1 = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    if ctx.roi and ctx.roi.get("type") == "polygon":
        raise RuntimeError("细组织分类目前支持整图与矩形 ROI")
    if (x1 - x0) * (y1 - y0) > settings.fine_tissue_max_pixels:
        raise RuntimeError("细组织分类区域过大，请选择较小 ROI")
    size, warnings = patch_size(ctx.mpp_x, ctx.mpp_y)
    override=ctx.params.get('_classifier');info=ctx.params.get('_model_info')
    model = None if override else load_model(settings.fine_tissue_weights_path, ctx.device)
    reader = get_reader(str(ctx.slide_path))
    grid_width, grid_height = math.ceil((x1 - x0) / size), math.ceil((y1 - y0) / size)
    labels = np.zeros((grid_height, grid_width), np.uint8)
    confidence = np.zeros_like(labels, dtype=np.float32)
    coordinates = [(gx, gy) for gy in range(grid_height) for gx in range(grid_width)]
    start = time.monotonic()
    for index in range(0, len(coordinates), 32):
        if ctx.cancelled():
            raise RuntimeError("CANCELLED")
        batch = coordinates[index:index+32]
        images = []
        for gx, gy in batch:
            x, y = x0 + gx * size, y0 + gy * size
            rgb = reader.read_region(x, y, min(size, x1-x), min(size, y1-y), 0)[:, :, :3]
            # Edge cells retain their available context; explicitly record sampling limits.
            images.append(Image.fromarray(rgb))
        probabilities = override.predict_proba([np.asarray(im) for im in images]) if override else predict(model, images, ctx.device)
        for (gx, gy), row in zip(batch, probabilities):
            labels[gy, gx], confidence[gy, gx] = int(row.argmax()) + 1, float(row.max())
        ctx.report("compute", min(index + 32, len(coordinates)), len(coordinates))
    writer = OverlayWriter(ctx.artifact_dir, grid_width, grid_height, dzi_max_level(grid_width, grid_height))
    native = Image.fromarray(labels)
    for level in range(writer.max_level, -1, -1):
        writer.write_level(level, np.asarray(native.resize(writer.level_size(level), Image.Resampling.NEAREST)))
    overlay = writer.manifest({"type": "classes", "downsample": size, "origin_x": x0, "origin_y": y0,
        "legend": [{"key": str(i+1), "label": label, "color": COLORS[i]} for i, label in enumerate(LABELS)],
        "palette": {str(i+1): COLORS[i] for i in range(9)}, "default_opacity": .55})
    Image.fromarray(labels).save(ctx.artifact_dir / "fine-tissue-labels.png")
    np.save(ctx.artifact_dir / "fine-tissue-confidence.npy", confidence, allow_pickle=False)
    counts = np.bincount(labels.ravel(), minlength=10)
    warnings += [NOTE, "每个分类图块是一条预测；统计的是图块/标签采样构成，不是原始切片逐像素或细胞占比。边缘小块上下文不足。"]
    summary = {"kind": "fine_tissue", "result_name": "九类结直肠组织分类", "algorithm_version": "pathmnist-resnet18-28@1",
        "scope": ctx.roi or {"type": "whole_slide"}, "region": {"x": x0, "y": y0, "width": x1-x0, "height": y1-y0},
        "positive_label": LABELS[-1], "grid": {"width": grid_width, "height": grid_height}, "downsample": size,
        "distribution": [{"label": label, "cells": int(counts[i+1]), "percent": round(float(counts[i+1])*100/labels.size, 4), "color": COLORS[i]}
                         for i, label in enumerate(LABELS)], "valid_cells": int(labels.size), "tissue_cells": int(labels.size),
        "note": NOTE, "warnings": warnings, "elapsed_seconds": round(time.monotonic()-start, 3), "device": {"type": ctx.device},
        "model": {"name": "MedMNIST PathMNIST ResNet18 28 seed1", "weights_sha256": WEIGHTS_SHA256,
                  "source": "https://zenodo.org/records/7782114", "license": "CC BY 4.0", "code": "independent torchvision adapter",
                  "input": "RGB resized to 28x28, normalized by mean=.5/std=.5", "class_mapping": LABELS,
                  "training_context_micrometers": [112, 112], "source_patch_size": size, "input_mpp": [ctx.mpp_x, ctx.mpp_y]}}
    if info:
        summary['model']={**summary['model'],**info,'name':info['version']}
        summary['algorithm_version']=info['version']
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(ctx.artifact_dir / "manifest.json", {"schema_version": 1, "overlay": overlay, "summary": "summary.json",
        "image": "fine-tissue-labels.png", "coordinate_space": "level0_px", "label_encoding": {str(i+1): v for i,v in enumerate(LABELS)}})
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type": ctx.device})
