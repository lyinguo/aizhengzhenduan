"""开源模型仓库：本地权重加载与缓存。

- SAM ViT-B（Apache-2.0）：细胞核实例分割的提示式模型
- Phikon-v2（HF owkin/phikon-v2）：病理图块嵌入，用于相似检索
- torchvision ResNet18（ImageNet 预训练）：可训练图块分类器的骨干网络

运行时仅允许本地读取已准备的权重。
"""
from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from app.core.config import get_settings

settings = get_settings()
os.environ.setdefault("HF_ENDPOINT", settings.hf_endpoint)
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
# torchvision 权重缓存到数据卷，避免容器重建后重复下载
os.environ.setdefault("TORCH_HOME", str(settings.models_path / "torch"))

_LOCK = threading.Lock()
_CACHE: dict[str, object] = {}

IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)


class ModelNotAvailable(RuntimeError):
    pass


def sam_dir() -> Path:
    return settings.models_path / "sam"


def sam_weights_path() -> Path:
    return sam_dir() / "sam_vit_b_01ec64.pth"


def phikon_dir() -> Path:
    return settings.models_path / "phikon-v2"


def torch_cache_dir() -> Path:
    return settings.models_path / "torch"


def local_backbone(factory, weights):
    """Torchvision's default weights API can download missing files. Never call it."""
    model = factory(weights=None)
    if weights is not None:
        filename = weights.url.rsplit("/", 1)[-1]
        path = torch_cache_dir() / "hub" / "checkpoints" / filename
        if not path.is_file():
            raise ModelNotAvailable(f"缺少本地预训练权重 {path}，已禁用在线下载")
        from app.core.security import sha256_file
        if not sha256_file(str(path)).startswith(path.stem.rsplit("-", 1)[-1]):
            raise ModelNotAvailable(f"本地权重摘要不匹配 {path}")
        model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
    return model


def model_status() -> dict:
    return {
        "sam": {
            "name": "SAM ViT-B",
            "license": "Apache-2.0",
            "source": "https://github.com/facebookresearch/segment-anything",
            "path": str(sam_weights_path()),
            "available": sam_weights_path().exists(),
            "size_mb": round(sam_weights_path().stat().st_size / 1e6, 1) if sam_weights_path().exists() else 0,
        },
        "phikon": {
            "name": "Phikon-v2",
            "license": "见模型卡（非商业）",
            "source": f"https://huggingface.co/{settings.phikon_repo}",
            "path": str(phikon_dir()),
            "available": (phikon_dir() / "model.safetensors").exists(),
        },
        "resnet18": {
            "name": "torchvision ResNet18 (ImageNet)",
            "license": "BSD-3-Clause",
            "source": "https://download.pytorch.org/models/resnet18-f37072fd.pth",
            "path": str(torch_cache_dir()),
            "available": (torch_cache_dir() / "hub/checkpoints/resnet18-f37072fd.pth").is_file(),
        },
    }


# ------------------------------------------------------------------ SAM


def get_sam_predictor(device="cpu"):
    """返回 SAM 预测器；权重缺失时抛出 ModelNotAvailable。"""
    with _LOCK:
        key = f"sam:{device}"
        if key in _CACHE:
            return _CACHE[key]
        path = sam_weights_path()
        if not path.exists():
            raise ModelNotAvailable("SAM 缺少本地权重，请检查模型目录")
        from segment_anything import SamPredictor, sam_model_registry

        torch.set_num_threads(max(1, (os.cpu_count() or 4) // 2))
        model = sam_model_registry["vit_b"](checkpoint=str(path))
        model.eval().to(device)
        predictor = SamPredictor(model)
        _CACHE[key] = predictor
        return predictor


# ------------------------------------------------------------------ 嵌入


@dataclass
class Embedder:
    name: str
    dim: int
    device: str
    model: object
    processor: object | None = None
    kind: str = "phikon"

    def encode(self, images: list[np.ndarray]) -> np.ndarray:
        """输入 RGB uint8 数组列表，返回 L2 归一化后的 (N, dim) 特征。"""
        if not images:
            return np.zeros((0, self.dim), dtype=np.float32)
        with torch.inference_mode():
            if self.kind == "phikon":
                pil = [Image.fromarray(img) for img in images]
                inputs = self.processor(images=pil, return_tensors="pt")
                inputs = {k: v.to(self.device) for k, v in inputs.items()}
                out = self.model(**inputs)
                feats = out.last_hidden_state[:, 0, :]
            else:  # resnet18 兜底
                batch = torch.stack([_to_tensor(img, 224) for img in images]).to(self.device)
                feats = self.model(batch)
            feats = torch.nn.functional.normalize(feats, dim=1)
        return feats.cpu().numpy().astype(np.float32)


def _to_tensor(img: np.ndarray, size: int) -> torch.Tensor:
    pil = Image.fromarray(img).resize((size, size), Image.BILINEAR)
    arr = np.asarray(pil, dtype=np.float32) / 255.0
    arr = (arr - np.array(IMAGENET_MEAN, dtype=np.float32)) / np.array(IMAGENET_STD, dtype=np.float32)
    return torch.from_numpy(arr.transpose(2, 0, 1))


def get_embedder(device: str = "cpu") -> Embedder:
    key = f"embedder:{device}"
    with _LOCK:
        if key in _CACHE:
            return _CACHE[key]  # type: ignore[return-value]
        embedder: Embedder | None = None
        if (phikon_dir() / "model.safetensors").exists() and settings.enable_heavy_models:
            try:
                from transformers import AutoImageProcessor, AutoModel

                processor = AutoImageProcessor.from_pretrained(str(phikon_dir()), local_files_only=True)
                model = AutoModel.from_pretrained(str(phikon_dir()), local_files_only=True)
                model.eval().to(device)
                embedder = Embedder(
                    name="phikon-v2",
                    dim=int(model.config.hidden_size),
                    device=device,
                    model=model,
                    processor=processor,
                    kind="phikon",
                )
            except Exception:
                embedder = None
        if embedder is None:
            from torchvision.models import ResNet18_Weights, resnet18

            model = local_backbone(resnet18, ResNet18_Weights.IMAGENET1K_V1)
            model.fc = torch.nn.Identity()
            model.eval().to(device)
            embedder = Embedder(
                name="resnet18-imagenet",
                dim=512,
                device=device,
                model=model,
                kind="resnet18",
            )
        _CACHE[key] = embedder
        return embedder


# ------------------------------------------------------------------ 图块分类器


@lru_cache(maxsize=4)
def _resize_indices(device: torch.device):
    # 64 -> 224 uses the same half-pixel sampling in both directions.
    # Pillow rounds each pass to uint8 with 22-bit fixed-point coefficients.
    center = (np.arange(224) + .5) * (64 / 224) - .5
    left = np.floor(center).astype(np.int64)
    fraction = np.floor((center - left) * (1 << 22) + .5).astype(np.int32)
    return tuple(torch.from_numpy(v).to(device) for v in (
        left.clip(0, 63), (left + 1).clip(0, 63), fraction))


def _resize_tissue_batch(pixels: torch.Tensor) -> torch.Tensor:
    """Exact separable Pillow bilinear interpolation of a batch of 64px RGB patches."""
    lo, hi, weight = _resize_indices(pixels.device)
    for axis in (2, 1):
        shape = [1] * 4
        shape[axis] = 224
        lower = pixels.index_select(axis, lo)
        delta = pixels.index_select(axis, hi).int().sub_(lower)
        delta.mul_(weight.view(shape)).add_(1 << 21).bitwise_right_shift_(22)
        pixels = delta.add_(lower).byte()
        del lower, delta
    return pixels


def _classifier_pixels(images, input_size, device):
    if input_size == 224 and all(img.shape == (64, 64, 3) and img.dtype == np.uint8 for img in images):
        native = torch.from_numpy(np.stack(images)).to(device, non_blocking=True)
        return _resize_tissue_batch(native)
    size = (input_size, input_size)
    pixels = np.stack([np.asarray(Image.fromarray(img).resize(size, Image.BILINEAR)) for img in images])
    return torch.from_numpy(pixels).to(device, non_blocking=True)


@dataclass
class ClassifierBundle:
    model: torch.nn.Module
    labels: list[str]
    input_size: int
    arch: str
    device: str
    source: str

    def predict_proba(self, images: list[np.ndarray], batch_size: int = 32) -> np.ndarray:
        if not images:
            return np.zeros((0, len(self.labels)), dtype=np.float32)
        # Keep the small probability tensors on the device until this block
        # is complete. Preparing the next batch can overlap GPU execution.
        out: list[torch.Tensor] = []
        with torch.inference_mode():
            if self.device == "cuda" and self.arch != "pathmnist_resnet18":
                mean = torch.tensor(IMAGENET_MEAN, device=self.device, dtype=torch.float32)
                std = torch.tensor(IMAGENET_STD, device=self.device, dtype=torch.float32)
            for i in range(0, len(images), batch_size):
                if self.arch == 'pathmnist_resnet18':
                    batch=torch.stack([torch.from_numpy(np.asarray(Image.fromarray(img).convert('RGB').resize((28,28))).copy()).permute(2,0,1).float()/127.5-1 for img in images[i:i+batch_size]]).to(self.device)
                elif self.device == "cuda":
                    pixels = _classifier_pixels(images[i:i+batch_size], self.input_size, self.device)
                    batch = pixels.float().div_(255)
                    del pixels
                    batch = batch.sub_(mean).div_(std)
                    batch = batch.permute(0,3,1,2).contiguous()
                else:
                    batch = torch.stack([_to_tensor(img, self.input_size) for img in images[i : i + batch_size]]).to(self.device)
                logits = self.model(batch)
                out.append(torch.softmax(logits, dim=1))
            return torch.cat(out, dim=0).float().cpu().numpy()


def build_classifier(arch: str, num_classes: int, pretrained: bool = True) -> torch.nn.Module:
    import torchvision.models as tv

    if arch == 'pathmnist_resnet18':
        model=tv.resnet18(weights=None,num_classes=num_classes)
        model.conv1=torch.nn.Conv2d(3,64,3,stride=1,padding=1,bias=False)
        model.maxpool=torch.nn.Identity()
    elif arch == "resnet34":
        weights = tv.ResNet34_Weights.IMAGENET1K_V1 if pretrained else None
        model = local_backbone(tv.resnet34, weights)
        model.fc = torch.nn.Linear(model.fc.in_features, num_classes)
    elif arch == "mobilenet_v3_small":
        weights = tv.MobileNet_V3_Small_Weights.IMAGENET1K_V1 if pretrained else None
        model = local_backbone(tv.mobilenet_v3_small, weights)
        model.classifier[-1] = torch.nn.Linear(model.classifier[-1].in_features, num_classes)
    else:
        weights = tv.ResNet18_Weights.IMAGENET1K_V1 if pretrained else None
        model = local_backbone(tv.resnet18, weights)
        model.fc = torch.nn.Linear(model.fc.in_features, num_classes)
    return model


def load_classifier(
    weights_path: str | None,
    labels: list[str],
    arch: str = "resnet18",
    input_size: int = 224,
    device: str = "cpu",
    source: str = "trained",
) -> ClassifierBundle:
    if not weights_path or not Path(weights_path).is_file():
        raise ModelNotAvailable(f"缺少本地分类权重 {weights_path or '（未配置路径）'}")
    stat = Path(weights_path).stat()
    key = f"clf:{weights_path}:{stat.st_mtime_ns}:{stat.st_size}:{arch}:{device}:{input_size}:{labels}"
    with _LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            return cached  # type: ignore[return-value]
        model = build_classifier(arch, len(labels), pretrained=False)
        if weights_path:
            payload = torch.load(weights_path, map_location="cpu", weights_only=True)
            if arch=='pathmnist_resnet18' and isinstance(payload,dict) and 'net' in payload:
                state={key.replace('.shortcut.','.downsample.').replace('linear.','fc.'):value for key,value in payload['net'].items()}
            else:
                state = payload.get("state_dict", payload) if isinstance(payload, dict) else payload
            model.load_state_dict(state)
        model.eval().to(device)
        bundle = ClassifierBundle(
            model=model,
            labels=labels,
            input_size=input_size,
            arch=arch,
            device=device,
            source=source,
        )
        _CACHE[key] = bundle
        return bundle


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()
