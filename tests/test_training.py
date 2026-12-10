"""训练台最小闭环：训练 → 评估 → 加载推理。"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

from app.services.model_zoo import load_classifier
from app.services.training import TrainConfig, train_classifier


def _make_dataset(root: Path, per_class: int = 6) -> list[dict]:
    root.mkdir(parents=True, exist_ok=True)
    items: list[dict] = []
    rng = np.random.default_rng(1)
    for label, base in (("tumor", (200, 120, 190)), ("stroma", (235, 190, 205))):
        for i in range(per_class):
            arr = np.full((64, 64, 3), base, dtype=np.uint8)
            arr = np.clip(arr + rng.integers(-12, 12, size=arr.shape), 0, 255).astype(np.uint8)
            path = root / f"{label}_{i}.png"
            Image.fromarray(arr).save(path)
            split = "train" if i < per_class - 2 else ("val" if i == per_class - 2 else "test")
            items.append({"image_path": str(path), "label": label, "split": split})
    return items


def test_train_evaluate_and_infer(tmp_path: Path):
    items = _make_dataset(tmp_path / "patches")
    labels = sorted({item["label"] for item in items})
    config = TrainConfig(arch="resnet18", epochs=1, batch_size=4, pretrained=False, device="cpu")
    result = train_classifier(items, labels, config, tmp_path / "run")

    assert Path(result["weights_path"]).exists()
    metrics = result["metrics"]
    assert metrics["test"]["samples"] > 0
    assert 0.0 <= metrics["test"]["accuracy"] <= 1.0
    assert len(metrics["test"]["confusion_matrix"]) == len(labels)
    assert len(result["history"]) == 1

    bundle = load_classifier(result["weights_path"], labels, arch="resnet18", input_size=224)
    probs = bundle.predict_proba([np.full((64, 64, 3), 200, dtype=np.uint8)])
    assert probs.shape == (1, len(labels))
    assert abs(float(probs.sum()) - 1.0) < 1e-4
