"""Real nine-class colorectal tissue classifier, with explicit physical context."""
from functools import lru_cache
import hashlib
import math
import json
import shutil
from pathlib import Path
import time

import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.core.security import sha256_file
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
    tiled=bool(ctx.params.get('_whole_slide_streaming'))
    if tiled and ctx.roi:raise RuntimeError('整片分类任务不接受局部 ROI')
    x0, y0, x1, y1 = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    if ctx.roi and ctx.roi.get("type") == "polygon":
        raise RuntimeError("细组织分类目前支持整图与矩形 ROI")
    if not tiled and (x1 - x0) * (y1 - y0) > settings.fine_tissue_max_pixels:
        raise RuntimeError("细组织分类区域过大，请选择较小 ROI")
    size, warnings = patch_size(ctx.mpp_x, ctx.mpp_y)
    override=ctx.params.get('_classifier');info=ctx.params.get('_model_info')
    model = None if override else load_model(settings.fine_tissue_weights_path, ctx.device)
    from app.services.native_sources import verified_analysis_reader
    reader,source_info = verified_analysis_reader(get_reader(str(ctx.slide_path)))
    grid_width, grid_height = math.ceil((x1 - x0) / size), math.ceil((y1 - y0) / size)
    if grid_width*grid_height>settings.fine_tissue_max_grid_cells:raise RuntimeError('整片分类图块数量超过当前处理容量')
    labels = np.zeros((grid_height, grid_width), np.uint8)
    confidence = np.zeros_like(labels, dtype=np.float32)
    block=max(1,min(8,4096//size))
    from .semantic_grid import limits, read_windows
    count = ctx.params.get('partition_count')
    cache=None
    if tiled:
        stat=ctx.slide_path.stat()
        identity={'algorithm':'fine-native-blocks-v1','slide_id':ctx.slide_id,'source':str(ctx.slide_path),'size':stat.st_size,'mtime':stat.st_mtime_ns,
                  'weights_sha256':(info or {}).get('weights_sha256') or WEIGHTS_SHA256,'bounds':[x0,y0,x1,y1],'patch_size':size,'block_cells':block,'source_level':0,'source_identity':source_info}
        if count:
            identity['partition_count'] = count
        key=hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()
        cache=ctx.artifact_dir.parent/'fine-cache'/key;cache.mkdir(parents=True,exist_ok=True)
        write_json(cache/'plan.json',identity)
    start=time.monotonic();filled=0;covered_pixels=0;completed_blocks=0;reused=0
    for gx,gy,bw,bh in read_windows(grid_width,grid_height,block,count):
        if ctx.cancelled():raise RuntimeError('CANCELLED')
        left,top=x0+gx*size,y0+gy*size
        width,height=min(bw*size,x1-left),min(bh*size,y1-top)
        if tiled and shutil.disk_usage(ctx.artifact_dir).free<settings.wsi_streaming_disk_reserve_bytes+width*height*6:
            raise RuntimeError('WSI_DISK_CAPACITY: 可用磁盘低于保留空间，未发布不完整分类结果')
        file=cache/f'{gx}_{gy}.npz' if cache else None
        checksum=file.with_suffix('.sha256') if file else None
        valid=bool(file and file.is_file() and checksum.is_file() and sha256_file(file)==checksum.read_text())
        if valid:
            try:
                with np.load(file,allow_pickle=False) as saved:
                    part=saved['labels'];scores=saved['confidence']
                valid=part.shape==(bh,bw) and scores.shape==(bh,bw) and part.dtype==np.uint8 and scores.dtype==np.float32 and (part>=1).all() and (part<=9).all() and np.isfinite(scores).all() and (scores>=0).all() and (scores<=1).all()
            except (ValueError,KeyError,OSError,EOFError):valid=False
        if valid:reused+=1
        else:
            rgb=reader.read_region(left,top,width,height,0)[...,:3]
            if rgb.shape!=(height,width,3):raise RuntimeError('原始切片分块读取尺寸不一致')
            # Global physical patch grid stays unchanged; only native I/O is batched.
            images=[Image.fromarray(rgb[cy*size:min((cy+1)*size,height),cx*size:min((cx+1)*size,width)]) for cy in range(bh) for cx in range(bw)]
            if ctx.cancelled():raise RuntimeError('CANCELLED')
            probabilities=np.asarray(override.predict_proba([np.asarray(im) for im in images]) if override else predict(model,images,ctx.device))
            if probabilities.shape!=(bw*bh,9) or not np.isfinite(probabilities).all() or (probabilities<0).any() or (probabilities>1).any() or not np.allclose(probabilities.sum(1),1,atol=1e-3):
                raise RuntimeError('九类模型返回无效概率，未发布结果')
            part=(probabilities.argmax(1)+1).astype(np.uint8).reshape(bh,bw)
            scores=probabilities.max(1).astype(np.float32).reshape(bh,bw)
            if file:
                temporary=file.with_suffix('.tmp')
                with temporary.open('wb') as stream:np.savez_compressed(stream,labels=part,confidence=scores)
                temporary.replace(file);checksum.write_text(sha256_file(file))
        labels[gy:gy+bh,gx:gx+bw]=part;confidence[gy:gy+bh,gx:gx+bw]=scores
        filled+=bw*bh;covered_pixels+=width*height;completed_blocks+=1
        ctx.report('compute',filled,grid_width*grid_height)
    if filled!=labels.size or (labels==0).any() or covered_pixels!=(x1-x0)*(y1-y0):raise RuntimeError('整片分类存在未覆盖区域，未发布结果')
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
    summary['analyzed_source_pixels']=covered_pixels
    summary['source']=source_info
    if tiled:
        summary['partition_count'] = count or limits(grid_width, grid_height, block)[0]
    summary['tiling']={'mode':'native-grid-blocks-v1','source_level':0,'patch_size':size,'block_cells':block,'completed_blocks':completed_blocks,
                       'reused_blocks':reused,'completed_patches':filled,'total_patches':labels.size,'coverage_fraction':1.,'skipped_background_patches':0,'whole_slide':not bool(ctx.roi)}
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(ctx.artifact_dir / "manifest.json", {"schema_version": 1, "overlay": overlay, "summary": "summary.json",
        "image": "fine-tissue-labels.png", "coordinate_space": "level0_px", "label_encoding": {str(i+1): v for i,v in enumerate(LABELS)}})
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type": ctx.device})
