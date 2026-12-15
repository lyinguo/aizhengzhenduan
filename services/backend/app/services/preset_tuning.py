"""Offline fine-tuning adapters for paired stains and HoVer-NeXt heads."""
import json
import math
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageDraw
from torch.nn import functional as F
from torch.utils.data import Dataset

from app.core.errors import AppError
from app.services.dataset_format import NAMES

PAIRS = {"shg_generator", "bci_generator"}
DENSE = PAIRS | {"hovernext"}
SPECS = {
    "virtual_shg": ("shg_generator", 128, "unit", 4),
    "virtual_her2": ("bci_generator", 256, "minus_one_one", 2),
    "nuclei_segmentation": ("hovernext", 256, "unit", 2),
}
HEADS = {"shg_generator": ("output.",), "bci_generator": ("model.model.3.",),
         "hovernext": ("heads.",), "lung_unet": ("head.",)}


def compatible(kind, model_kind):
    return kind == model_kind or (kind == "tumor_heatmap" and model_kind == "tissue_semantic")


def preset_options(db):
    from app.services.local_presets import describe
    rows = []
    for kind, title in NAMES.items():
        row = {"kind": kind, "name": title}
        try:
            data = describe(db, kind)
            if not data["checked_at"]:
                raise ValueError("请先在预置模型库加载本地权重")
            from app.models.entities import ModelVersion
            version = db.get(ModelVersion, data["version_id"])
            row.update(model_id=version.model_id, version_id=version.id, version=version.version,
                       sha256=data["evidence"]["weights_sha256"],
                       labels=(version.params_json or {}).get("labels", []))
        except (AppError, ValueError, OSError, KeyError) as exc:
            row["error"] = str(exc)
        rows.append(row)
    return rows


def base_file(db, base, kind, *, file_hash=None):
    from app.services.local_presets import selected_path
    from app.services.dataset_versions import sha
    from app.models.lifecycle import LocalPreset
    if kind:
        try:
            path = selected_path(db, kind, base.id, file_hash=file_hash)
        except (ValueError, OSError) as exc:
            raise AppError("INVALID_LOCAL_PACKAGE", str(exc), 422) from exc
        if not path:
            raise AppError("PRESET_REQUIRED", "请在预置模型库重新加载该模型的本地权重", 422)
        digest = db.get(LocalPreset, kind).evidence["weights_sha256"]
    else:
        path, digest = base.weights_path, base.weights_sha256
    if not path or not Path(path).is_file() or not digest or (file_hash or sha)(path) != digest:
        raise AppError("BASE_WEIGHTS_CHANGED", "基础权重缺失或哈希已改变，请重新加载模型", 422)
    return path, digest


def network(adapter, labels):
    if adapter == "shg_generator":
        from app.services.shg_network import SHGGenerator
        return SHGGenerator()
    if adapter == "bci_generator":
        from app.services.bci_network import Attention_UnetGenerator
        return Attention_UnetGenerator(3, 3, 5)
    if adapter == "hovernext":
        try:
            from upstream_model import get_model
        except ImportError as exc:
            raise RuntimeError("缺少 HoVer-NeXt 训练模块，请使用包含离线模型依赖的训练镜像") from exc
        return get_model(out_channels_cls=len(labels)+1, out_channels_inst=5, pretrained=False)
    raise ValueError("不支持的模型架构")


def base_state(payload, adapter):
    if "state_dict" in payload:
        return payload["state_dict"]
    if adapter == "shg_generator":
        from app.services.shg_network import translate_checkpoint
        return translate_checkpoint(payload)
    if adapter == "hovernext":
        return payload["model_state_dict"]
    return payload


def align_classes(state, model, old, labels):
    """Keep matching rows by semantic key even when annotation order changes."""
    expected = model.state_dict()
    replaced = False
    for key in expected:
        if not key.startswith(("fc.", "classifier.")) or key not in state:
            continue
        src, dst = state[key], expected[key]
        if src.shape[0] != len(old) or dst.shape[0] != len(labels):
            continue
        if src.shape[1:] != dst.shape[1:]:
            raise ValueError("分类器结构不匹配")
        for i, name in enumerate(labels):
            if name in old:
                dst[i].copy_(src[old.index(name)])
            else:
                replaced = True
        state[key] = dst
    return replaced


def cells_target(row, size, labels, width, height):
    data = json.loads(Path(row["meta"]["annotation_path"]).read_text(encoding="utf-8-sig"))
    types = Image.new("L", (size, size))
    instances = Image.new("L", (size, size))
    for obj in data["instances"]:
        points = [(min(size-1, int(x*size/width)), min(size-1, int(y*size/height)))
                  for x, y in obj["points"]]
        ImageDraw.Draw(types).polygon(points, fill=1+labels.index(obj["type"]))
        ImageDraw.Draw(instances).polygon(points, fill=1, outline=2)
    return torch.from_numpy(np.stack([instances, types]).astype(np.int64))


def intensity(image):
    raw = np.array(image, dtype=np.float32)
    if image.mode == "L":
        raw /= 255
    elif image.mode.startswith("I;16"):
        raw /= 65535
    elif image.mode not in ("F", "I"):
        raise ValueError("SHG 目标必须为单通道")
    if not np.isfinite(raw).all() or raw.min() < 0 or raw.max() > 1:
        raise ValueError("SHG 浮点目标应归一化至 0 至 1，请检查原始标定")
    return torch.from_numpy(raw)[None]


class DenseSamples(Dataset):
    def __init__(self, rows, labels, adapter, size, augment=False):
        self.rows, self.labels, self.adapter = rows, labels, adapter
        self.size, self.augment = size, augment

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, index):
        row = self.rows[index]
        shape = (self.size, self.size)
        def rgb(image):
            arr = np.array(image.convert("RGB").resize(shape, Image.Resampling.BILINEAR), dtype=np.float32)
            return torch.from_numpy(arr.transpose(2, 0, 1)) / 255
        with Image.open(row["image_path"]) as image:
            x = rgb(image)
            if self.adapter == "hovernext":
                y = cells_target(row, self.size, self.labels, *image.size)
            else:
                with Image.open(row["meta"]["paired_path"]) as target:
                    if self.adapter == "shg_generator":
                        y = F.interpolate(intensity(target)[None], shape, mode="bilinear", align_corners=False)[0]
                    else:
                        x, y = x * 2 - 1, rgb(target) * 2 - 1
        if self.augment:
            for axis in (1, 2):
                if torch.rand(()) < .5:
                    x, y = x.flip(axis), y.flip(axis)
        return x, y


def objective(adapter, pred, truth):
    if adapter == "hovernext":
        # Channels 0 and 1 are offsets. No offset supervision is inferred.
        return (F.cross_entropy(pred[:, 2:5], truth[:, 0]) +
                F.cross_entropy(pred[:, 5:], truth[:, 1]))
    if adapter in PAIRS:
        if pred.shape != truth.shape:
            raise ValueError("配对模型输出尺寸与目标不一致")
        return F.l1_loss(pred, truth)
    return F.cross_entropy(pred, truth)


def score_key(adapter):
    if adapter in PAIRS:
        return "psnr"
    return {"lung_unet": "mean_iou", "hovernext": "dice"}.get(adapter, "macro_f1")


@torch.inference_mode()
def evaluate(model, loader, labels, adapter, device):
    model.eval()
    loss = absolute = squared = total = intersect = union = correct = positive = 0
    per_type = np.zeros((len(labels), 3), dtype=np.int64)
    for x, target in loader:
        pred, truth = model(x.to(device)), target.to(device)
        loss += float(objective(adapter, pred, truth)) * len(x)
        if adapter in PAIRS:
            delta = (pred-truth).double() / (2 if adapter == "bci_generator" else 1)
            absolute += float(delta.abs().sum())
            squared += float(delta.square().sum())
            total += delta.numel()
        else:
            mask = pred[:, 2:5].argmax(1) != 0
            actual = truth[:, 0] != 0
            intersect += int((mask & actual).sum())
            union += int((mask | actual).sum())
            types = pred[:, 5:].argmax(1) * mask
            correct += int(((types == truth[:, 1]) & actual).sum())
            positive += int(actual.sum())
            for i in range(len(labels)):
                a, b = types == i+1, truth[:, 1] == i+1
                per_type[i] += [int(b.sum()), int((a & b).sum()), int((a | b).sum())]
    if not math.isfinite(loss):
        raise ValueError("验证损失非有限值")
    data = {"samples": len(loader.dataset), "loss": loss/len(loader.dataset)}
    if adapter in PAIRS:
        data.update(mae=absolute/total, psnr=-10*math.log10(max(1e-12, squared/total)))
    else:
        data.update(dice=2*intersect/max(1, union+intersect), iou=intersect/max(1, union),
                    typed_pixel_accuracy=correct/max(1, positive), foreground_pixels=positive,
                    per_class=[{"label": name, "support_pixels": int(v[0]),
                                "iou": float(v[1]/max(1, v[2]))} for name, v in zip(labels, per_type)])
    return data
