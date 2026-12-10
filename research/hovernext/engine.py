# SPDX-License-Identifier: GPL-3.0-only
"""CPU adapter to the real HoVer-NeXt PanNuke learned instance and class heads."""
from functools import lru_cache
import hashlib
import os
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage.measure import approximate_polygon, find_contours, regionprops
from skimage.morphology import remove_small_holes
from skimage.segmentation import watershed
import torch

WEIGHTS_SHA256 = "0c75821cfc2a0a49f7f75ebb57a4e4842f9ddd67798841180a6e3d8091261ed0"
TYPES = [
    {"key": "neoplastic", "label": "肿瘤性细胞核", "color": "#D64550"},
    {"key": "inflammatory", "label": "炎性细胞核", "color": "#DCA231"},
    {"key": "connective", "label": "结缔组织细胞核", "color": "#3E8EDE"},
    {"key": "dead", "label": "死亡细胞核", "color": "#9C6BB0"},
    {"key": "epithelial", "label": "非肿瘤性上皮细胞核", "color": "#64A16D"},
]
FOREGROUND_THRESHOLDS = np.array([.6, .6, .4, .5, .5], np.float32)
SEED_THRESHOLDS = np.array([.6, .6, .5, .5, .5], np.float32)
MAX_AREAS = [20000, 20000, 20000, 3000, 10000]
MAX_PIXELS = 4_000_000


@lru_cache(maxsize=1)
def load_model(path):
    from upstream_model import get_model
    digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if digest != WEIGHTS_SHA256:
        raise RuntimeError("HOVERNEXT_CHECKPOINT_HASH_MISMATCH")
    torch.set_num_threads(int(os.environ.get("TORCH_NUM_THREADS", "4")))
    model = get_model(out_channels_cls=6, out_channels_inst=5, pretrained=False)
    checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    model.load_state_dict(checkpoint["model_state_dict"], strict=True)
    return model.eval()


def resize_for_scale(image, mpp_x=None, mpp_y=None):
    if not mpp_x or not mpp_y:
        return image, 1., 1., False
    sx, sy = mpp_x / .25, mpp_y / .25
    size = (max(1, round(image.width * sx)), max(1, round(image.height * sy)))
    if size[0] * size[1] > MAX_PIXELS:
        raise ValueError("HOVERNEXT_CALIBRATED_REGION_TOO_LARGE: select a smaller ROI")
    # Use actual rounded dimensions for coordinate projection.
    return image.resize(size, Image.Resampling.BILINEAR), size[0] / image.width, size[1] / image.height, True


def probabilities(model, rgb):
    height, width = rgb.shape[:2]
    result = np.zeros((8, height, width), np.float32)
    padded = np.pad(rgb, ((16, 256), (16, 256), (0, 0)), constant_values=255)
    with torch.inference_mode():
        for y in range(0, height, 224):
            for x in range(0, width, 224):
                patch = padded[y:y + 256, x:x + 256]
                tensor = torch.from_numpy(patch.copy()).permute(2, 0, 1).float()[None] / 255
                logits = model(tensor)
                if logits.shape != (1, 11, 256, 256) or not torch.isfinite(logits).all():
                    raise RuntimeError("HOVERNEXT_INVALID_MODEL_OUTPUT")
                h, w = min(224, height - y), min(224, width - x)
                # Instance channels 2,3,4 are background, interior, boundary.
                inst = logits[:, 2:5].softmax(1)[0, :2, 16:16+h, 16:16+w].numpy()
                classes = logits[:, 5:].softmax(1)[0, :, 16:16+h, 16:16+w].numpy()
                result[:, y:y+h, x:x+w] = np.concatenate((inst, classes), axis=0)
    return result


def instances_from_probabilities(values, sx=1., sy=1., calibrated=False):
    background, interior, classes = values[0], values[1], values[3:]  # discard class-background channel
    types = classes.argmax(0)
    foreground = (1 - background) > FOREGROUND_THRESHOLDS[types]
    seeds = interior > SEED_THRESHOLDS[types]
    markers, _ = ndi.label(seeds, structure=np.ones((3, 3), int))
    labels = watershed(1 - interior, markers, mask=foreground, connectivity=2)
    instances = []
    for prop in regionprops(labels):
        y0, x0, y1, x1 = prop.bbox
        mask = labels[y0:y1, x0:x1] == prop.label
        predicted_class = int(classes[:, y0:y1, x0:x1][:, mask].sum(1).argmax())
        if prop.area < 10 or prop.area > MAX_AREAS[predicted_class]:
            continue
        mask = remove_small_holes(mask, area_threshold=128)
        # Padding closes border-touching contours instead of dropping edge nuclei.
        contours = find_contours(np.pad(mask, 1).astype(np.uint8), .5)
        if not contours:
            continue
        contour = approximate_polygon(max(contours, key=len), tolerance=.8)
        if len(contour) < 4:
            continue
        yy, xx = np.nonzero(mask)
        points = [[round((x0 + p[1] - 1) / sx, 3), round((y0 + p[0] - 1) / sy, 3)] for p in contour]
        area = float(mask.sum())
        probability = float(classes[predicted_class, y0:y1, x0:x1][mask].mean())
        instances.append({"id": len(instances) + 1, "type": TYPES[predicted_class]["key"], "points": points,
            "centroid": [round((x0 + float(xx.mean())) / sx, 3), round((y0 + float(yy.mean())) / sy, 3)],
            "area_px": round(area / (sx * sy), 3), "area_um2": round(area * .25**2, 3) if calibrated else None,
            "score": round(probability, 5), "score_definition": "mean learned type probability within instance"})
    if len(instances) > 20000:
        raise ValueError("HOVERNEXT_TOO_MANY_INSTANCES: select a smaller ROI")
    return instances


def infer(image, path, mpp_x=None, mpp_y=None):
    if image.width * image.height > MAX_PIXELS:
        raise ValueError("HOVERNEXT_REGION_TOO_LARGE")
    working, sx, sy, calibrated = resize_for_scale(image, mpp_x, mpp_y)
    predictions = probabilities(load_model(path), np.asarray(working.convert("RGB")))
    instances = instances_from_probabilities(predictions, sx, sy, calibrated)
    return {"types": TYPES, "instances": instances, "model": {"name": "HoVer-NeXt PanNuke tiny fold 1",
        "weights_sha256": WEIGHTS_SHA256, "source": "https://zenodo.org/records/10635618", "weights_license": "CC BY-NC-SA 4.0",
        "code_license": "GPL-3.0-only", "input": "RGB / 255", "target_mpp": .25, "calibrated": calibrated,
        "input_mpp": [mpp_x, mpp_y], "actual_scale": [sx, sy], "inference_size": list(working.size),
        "patch_size": 256, "retained_center": 224, "test_time_augmentation": False},
        "warnings": ["真实细胞模型预测，准确率和跨设备泛化尚未验收，需人工复核。"] +
                    ([] if calibrated else ["缺少输入像素尺度，使用原生像素推理；细胞大小和分类效果待验证，不输出物理密度。"])}
