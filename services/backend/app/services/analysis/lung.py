"""Dense LUAD segmentation from an independently trained, pinned real checkpoint."""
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

COLORS = ["#c94f64", "#62a5ad", "#d3ad58", "#edf1eb"]
NOTE = "专用于肺腺癌组织研究的独立训练分割基线，使用真实 WSSS4LUAD 像素标注；不是 WISH 原模型。患者/WSI 独立性、跨扫描尺度和临床准确率尚未验证，不用于临床诊断。"


def available():
    settings = get_settings()
    return bool(settings.research_models_enabled and settings.lung_weights_path and len(settings.lung_weights_sha256) == 64
                and Path(settings.lung_weights_path).is_file())


@lru_cache(maxsize=2)
def load_network(path, digest, device):
    import torch
    from app.services.lung_network import LungUNet, ARCHITECTURE, LABELS
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != digest:
        raise RuntimeError("肺分割权重校验失败")
    checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    metadata = checkpoint.get("metadata", {})
    if metadata.get("architecture") != ARCHITECTURE or metadata.get("labels") != LABELS or metadata.get("steps", 0) < 50:
        raise RuntimeError("肺分割检查点结构、标签或训练追溯不匹配")
    model = LungUNet()
    model.load_state_dict(checkpoint["state_dict"], strict=True)
    return model.to(device).eval(), metadata


def predict(model, image, device="cpu", progress=None, cancelled=None, *, batch_size=1, feature_downsample=1):
    import torch
    height, width = image.shape[:2]
    size, stride = 128 * feature_downsample, 96 * feature_downsample
    kwargs = {"feature_downsample": feature_downsample} if feature_downsample != 1 else {}
    result = np.zeros((4, height, width), np.float32)
    weight = np.zeros((height, width), np.float32)
    xs, ys = list(range(0, width, stride)), list(range(0, height, stride))
    total, done = len(xs) * len(ys), 0
    with torch.inference_mode():
        for offset in range(0, total, batch_size):
            if cancelled and cancelled():
                raise RuntimeError("CANCELLED")
            tiles, boxes = [], []
            for i in range(offset, min(offset + batch_size, total)):
                x, y = xs[i % len(xs)], ys[i // len(xs)]
                patch = image[y:y + size, x:x + size]
                h, w = patch.shape[:2]
                tiles.append(np.pad(patch, ((0, size-h), (0, size-w), (0, 0)), mode="edge")
                             if (h, w) != (size, size) else patch)
                boxes.append((y, x, h, w))
            tensor = torch.from_numpy(np.stack(tiles)).permute(0, 3, 1, 2).to(device).float() / 255
            probabilities = model(tensor.contiguous(), **kwargs).softmax(1).cpu().numpy()
            if probabilities.shape != (len(boxes), 4, size, size) or not np.isfinite(probabilities).all():
                raise RuntimeError("肺分割模型返回无效概率")
            for (y, x, h, w), prediction in zip(boxes, probabilities):
                result[:, y:y + h, x:x + w] += prediction[:, :h, :w]
                weight[y:y + h, x:x + w] += 1
            done += len(boxes)
            if progress:
                progress("compute", done, total)
    if not (weight > 0).all():
        raise RuntimeError("肺分割存在未覆盖的像素")
    return (result / weight[None]).argmax(0).astype(np.uint8) + 1


def write_labels(root, labels, origin):
    height, width = labels.shape
    zmax = dzi_max_level(width, height)
    writer = OverlayWriter(root, width, height, zmax)
    native = Image.fromarray(labels)
    for level in range(zmax, -1, -1):
        size = writer.level_size(level)
        writer.write_level(level, labels if level == zmax else np.asarray(native.resize(size, Image.Resampling.NEAREST)))
    return writer.manifest(overlay_metadata(origin))


def overlay_metadata(origin):
    from app.services.lung_network import LABELS
    return {"type": "classes", "downsample": 1, "origin_x": origin[0], "origin_y": origin[1],
        "legend": [{"key": str(i + 1), "label": label, "color": COLORS[i]} for i, label in enumerate(LABELS)],
        "palette": {str(i + 1): COLORS[i] for i in range(4)}, "default_opacity": .55}


def run(ctx: AnalysisContext):
    if not available():
        raise RuntimeError("尚无已训练、已校验的专用肺分割模型，不生成模拟掩码")
    settings = get_settings()
    area = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    x0, y0, x1, y1 = area
    if ctx.roi and ctx.roi.get("type") == "polygon":
        raise RuntimeError("肺分割目前支持整图与矩形 ROI")
    streaming = bool(ctx.params.get("_whole_slide_streaming"))
    if streaming and ctx.roi:
        raise RuntimeError("整片分块不能用于局部选区")
    if not streaming and (x1 - x0) * (y1 - y0) > settings.lung_max_pixels:
        raise RuntimeError("肺分割区域过大，请选择较小的矩形 ROI")
    info=ctx.params.get('_model_info');override=ctx.params.get('_lung_model')
    if override is not None:
        model=override;metadata={'steps':None,'source':info.get('source'),'source_license':'see versioned training provenance'}
    else:model, metadata = load_network(settings.lung_weights_path, settings.lung_weights_sha256, ctx.device)
    from app.services.lung_network import LABELS, ARCHITECTURE
    start = time.monotonic()
    pixels = (x1 - x0) * (y1 - y0)
    files = {"image": "lung-mask.png"}
    if streaming:
        from app.services.analysis.streaming_lung import run_blocks
        digest = info["weights_sha256"] if override is not None else settings.lung_weights_sha256
        overlay, counts, stream = run_blocks(ctx, model, digest)
        files = {"image": "preview.png", "preview_only": True, "raw_prediction": stream["raw_file"]}
    else:
        rgb = get_reader(str(ctx.slide_path)).read_region(x0, y0, x1 - x0, y1 - y0, 0)[:, :, :3]
        labels = predict(model, rgb, ctx.device, ctx.progress, ctx.cancelled)
        overlay = write_labels(ctx.artifact_dir, labels, (x0, y0))
        Image.fromarray(labels).save(ctx.artifact_dir / "lung-mask.png")
        counts = np.bincount(labels.ravel(), minlength=5)
    summary = {"kind": "lung_segmentation", "result_name": "肺腺癌区域分割（研究基线）", "algorithm_version": ARCHITECTURE + ("" if streaming and stream.get("feature_mode") else "@native128-overlap96-v1"),
        "scope": ctx.roi or {"type": "whole_slide"}, "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
        "positive_label": "tumor", "distribution": [{"label": label, "cells": int(counts[i + 1]),
            "pixels": int(counts[i + 1]), "percent": float(counts[i + 1] * 100 / pixels), "color": COLORS[i]} for i, label in enumerate(LABELS)],
        "note": NOTE, "warnings": [NOTE], "device": {"type": ctx.device}, "elapsed_seconds": round(time.monotonic() - start, 3),
        "model": {"name": ARCHITECTURE, "weights_sha256": settings.lung_weights_sha256, "training_steps": metadata["steps"],
                  "inference_patch_size": 128, "inference_stride": 96,
                  "source": metadata["source"], "source_license": metadata["source_license"], "heldout_test": metadata.get("heldout_test"),
                  "split_limitations": metadata.get("split_limitations")}}
    if streaming:
        summary.update(streaming=stream, output_pixels=pixels)
    if info:
        summary['model']={**summary['model'],**info,'name':info['version']}
        summary['algorithm_version']=info['version']
    if streaming and stream.get("feature_mode"):
        scale = stream["feature_downsample"]
        summary["model"].update(feature_downsample=scale, inference_patch_size=128 * scale,
                                inference_stride=96 * scale, feature_mode=stream["feature_mode"])
        summary["algorithm_version"] += f"+stem-pool-{scale}x-v1"
        if scale > 1:
            note = f"动态特征下采样 {scale}×，掩码按原图尺寸输出，细小结构可能丢失。"
            summary["warnings"].append(note)
            summary["note"] = note + NOTE
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(ctx.artifact_dir / "manifest.json", {"schema_version": 1, "overlay": overlay, "summary": "summary.json",
        **files, "coordinate_space": "level0_px", "label_encoding": {"0": "excluded", **{str(i + 1): label for i, label in enumerate(LABELS)}}})
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type": ctx.device})
