# SPDX-License-Identifier: GPL-3.0-only
"""Device-aware adapter to the real HoVer-NeXt PanNuke learned instance and class heads."""
from functools import lru_cache
import hashlib
import inspect
import os
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage.measure import approximate_polygon, find_contours, regionprops
from skimage.morphology import remove_small_holes
from skimage.segmentation import watershed
import torch

from profiles import PANNUKE, get_profile

# Backward-compatible default: old PanNuke requests never become seven labels.
WEIGHTS_SHA256 = PANNUKE['sha256']
TYPES = PANNUKE['types']
MAX_PIXELS = PANNUKE['source_pixels']
# scikit-image 0.26 uses an inclusive maximum. Keep the <128 pixel cutoff.
HOLE_LIMIT = ({'max_size': 127} if 'max_size' in inspect.signature(remove_small_holes).parameters
              else {'area_threshold': 128})


@lru_cache(maxsize=2)
def load_model(path, profile_name="pannuke", device="cpu"):
    profile = get_profile(profile_name)
    from upstream_model import get_model
    digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if digest != profile["sha256"]:
        raise RuntimeError("HOVERNEXT_CHECKPOINT_HASH_MISMATCH")
    torch.set_num_threads(int(os.environ.get("TORCH_NUM_THREADS", "4")))
    model = get_model(out_channels_cls=len(profile["types"])+1, out_channels_inst=5, pretrained=False)
    checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    model.load_state_dict(checkpoint["model_state_dict"], strict=True)
    return model.eval().to(device)


def resize_for_scale(image, mpp_x=None, mpp_y=None, profile=None):
    profile = profile or PANNUKE
    if not mpp_x or not mpp_y:
        return image, 1., 1., False
    sx, sy = mpp_x / profile["mpp"], mpp_y / profile["mpp"]
    size = (max(1, round(image.width * sx)), max(1, round(image.height * sy)))
    if size[0] * size[1] > profile["inference_pixels"]:
        raise ValueError("HOVERNEXT_CALIBRATED_REGION_TOO_LARGE: select a smaller ROI")
    # Use actual rounded dimensions for coordinate projection.
    return image.resize(size, Image.Resampling.BILINEAR), size[0] / image.width, size[1] / image.height, True


def window_logits(model, tensor, scale):
    if scale == 1:
        return model(tensor)
    if scale != 2 or model.training or tensor.shape[-2:] != (512, 512):
        raise ValueError("HOVERNEXT_INVALID_ADAPTIVE_WINDOW")
    # The first three U-Net skips keep the native cell contours. Only the
    # deepest ConvNeXt stage sees pooled features from the wider field.
    encoder = model.encoder.model
    x = encoder.stem_1(encoder.stem_0(tensor))
    first = encoder.stages_0(x)
    second = encoder.stages_1(first)
    third = encoder.stages_2(second)
    if third.shape[-2:] != (32, 32):
        raise RuntimeError("HOVERNEXT_UNEXPECTED_ENCODER")
    context = encoder.stages_3(torch.nn.functional.avg_pool2d(third, 2, 2))
    context = torch.nn.functional.interpolate(context, scale_factor=2, mode="bilinear", align_corners=False)
    features = (tensor, first, second, third, context)
    return torch.cat([head(decoder(*features)) for head, decoder in zip(model.heads, model.decoders)], 1)


def probabilities(model, rgb, profile=None, device="cpu", feature_downsample=1, counters=None):
    profile = profile or PANNUKE
    count = len(profile["types"])
    height, width = rgb.shape[:2]
    result = np.zeros((count+3, height, width), np.float32)
    scale = feature_downsample
    if scale not in (1, 2):
        raise ValueError("HOVERNEXT_INVALID_SCALE")
    margin, window, step = 16 * scale, 256 * scale, 224 * scale
    padded = np.pad(rgb, ((margin, window), (margin, window), (0, 0)), constant_values=255)
    with torch.inference_mode():
        coords = [(y, x) for y in range(0, height, step) for x in range(0, width, step)]
        batch = 8 // (scale * scale) if device == "cuda" else 1
        for offset in range(0, len(coords), batch):
            positions = coords[offset:offset+batch]
            patches = np.stack([padded[y:y+window, x:x+window] for y,x in positions])
            tensor = torch.from_numpy(patches).to(device).permute(0,3,1,2).float() / 255
            logits = window_logits(model, tensor, scale)
            if counters is not None:
                counters["forward_calls"] += 1
                counters["model_inputs"] += tensor.shape[0]
            if logits.device.type != device:
                raise RuntimeError("HOVERNEXT_DEVICE_MISMATCH")
            if logits.shape != (len(positions), count+6, window, window) or not torch.isfinite(logits).all():
                raise RuntimeError("HOVERNEXT_INVALID_MODEL_OUTPUT")
            scores = torch.cat((logits[:,2:5].softmax(1)[:,:2], logits[:,5:].softmax(1)), dim=1)
            predictions = scores[:, :, margin:-margin, margin:-margin].cpu().numpy()
            for (y,x), tile in zip(positions, predictions):
                h, w = min(step, height-y), min(step, width-x)
                result[:, y:y+h, x:x+w] = tile[:, :h, :w]
    return result


def instances_from_probabilities(values, sx=1., sy=1., calibrated=False, profile=None):
    profile = profile or PANNUKE
    if values.shape[0] != len(profile["types"]) + 3 or not np.isfinite(values).all():
        raise ValueError("HOVERNEXT_INVALID_PROBABILITIES")
    background, interior, classes = values[0], values[1], values[3:]  # discard class-background channel
    types = classes.argmax(0)
    foreground = (1 - background) > np.asarray(profile["foreground"])[types]
    seeds = interior > np.asarray(profile["seed"])[types]
    markers, _ = ndi.label(seeds, structure=np.ones((3, 3), int))
    labels = watershed(1 - interior, markers, mask=foreground, connectivity=2)
    instances = []
    for prop in regionprops(labels):
        y0, x0, y1, x1 = prop.bbox
        mask = labels[y0:y1, x0:x1] == prop.label
        predicted_class = int(classes[:, y0:y1, x0:x1][:, mask].sum(1).argmax())
        if prop.area < profile["min_area"][predicted_class] or prop.area > profile["max_area"][predicted_class]:
            continue
        mask = remove_small_holes(mask, **HOLE_LIMIT)
        # Padding closes border-touching contours instead of dropping edge nuclei.
        contours = find_contours(np.pad(mask, 1).astype(np.uint8), .5)
        if not contours:
            continue
        contour = approximate_polygon(max(contours, key=len), tolerance=.8)
        if len(contour) < 4:
            continue
        yy, xx = np.nonzero(mask)
        # Marching squares closes a border cell half a working pixel outside
        # the image. At sub-native scales that can exceed one source pixel.
        # Clip only the drawn contour to the actual source footprint; keep
        # learned types, masks, centroids and area measurements unchanged.
        source_w, source_h = values.shape[2] / sx, values.shape[1] / sy
        points = [[round(float(np.clip((x0 + p[1] - 1) / sx, 0, source_w)), 3),
                   round(float(np.clip((y0 + p[0] - 1) / sy, 0, source_h)), 3)] for p in contour]
        area = float(mask.sum())
        probability = float(classes[predicted_class, y0:y1, x0:x1][mask].mean())
        instances.append({"id": len(instances) + 1, "type": profile["types"][predicted_class]["key"], "points": points,
            "centroid": [round((x0 + float(xx.mean())) / sx, 3), round((y0 + float(yy.mean())) / sy, 3)],
            "area_px": round(area / (sx * sy), 3), "area_um2": round(area * profile["mpp"]**2, 3) if calibrated else None,
            "score": round(probability, 5), "score_definition": "mean learned type probability within instance"})
    if len(instances) > 20000:
        raise ValueError("HOVERNEXT_TOO_MANY_INSTANCES: select a smaller ROI")
    return instances


def infer(image, path, mpp_x=None, mpp_y=None, profile_name="pannuke", device="cpu", *, feature_downsample=1):
    profile = get_profile(profile_name)
    if image.width * image.height > profile["source_pixels"]:
        raise ValueError("HOVERNEXT_REGION_TOO_LARGE")
    working, sx, sy, calibrated = resize_for_scale(image, mpp_x, mpp_y, profile)
    if working.width * working.height > profile["inference_pixels"]:
        raise ValueError("HOVERNEXT_UNCALIBRATED_REGION_TOO_LARGE")
    counters = dict(forward_calls=0, model_inputs=0)
    predictions = probabilities(load_model(path, profile_name, device), np.asarray(working.convert("RGB")),
                                profile, device, feature_downsample, counters)
    instances = instances_from_probabilities(predictions, sx, sy, calibrated, profile)
    return {"types": profile["types"], "instances": instances, "model": {**counters, "name": profile["model_name"], "profile": profile_name,
        "weights_sha256": profile["sha256"], "source": "https://zenodo.org/records/10635618", "weights_license": "CC BY-NC-SA 4.0",
        "code_license": "GPL-3.0-only", "input": "RGB / 255", "target_mpp": profile["mpp"], "threshold_source": profile["threshold_source"], "foreground_thresholds": profile["foreground"], "seed_thresholds": profile["seed"], "calibrated": calibrated,
        "input_mpp": [mpp_x, mpp_y], "actual_scale": [sx, sy], "inference_size": list(working.size),
        "patch_size": 256 * feature_downsample, "retained_center": 224 * feature_downsample,
        "feature_downsample": feature_downsample, "test_time_augmentation": False},
        "warnings": ["真实细胞模型预测，准确率和跨设备泛化尚未验收，需人工复核。"] +
                    ([] if calibrated else ["缺少输入像素尺度，使用原生像素推理；细胞大小和分类效果待验证，不输出物理密度。"])}
