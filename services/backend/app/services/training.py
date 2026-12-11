"""训练台：图块分类模型的训练、评估与产物发布。

训练在 worker 进程内执行，进度与指标写回 training_runs 表；
评估结果包含准确率、逐类精确率/召回率/F1、混淆矩阵与宏平均 AUC。
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from torch.utils.data import DataLoader, Dataset

from app.services.model_zoo import IMAGENET_MEAN, IMAGENET_STD, build_classifier


@dataclass
class TrainConfig:
    arch: str = "resnet18"
    epochs: int = 8
    batch_size: int = 16
    learning_rate: float = 3e-4
    weight_decay: float = 1e-4
    input_size: int = 224
    pretrained: bool = True
    freeze_backbone: bool = False
    device: str = "cpu"
    seed: int = 42
    augment: bool = True


class PatchDataset(Dataset):
    def __init__(self, items: list[dict], labels: list[str], input_size: int, augment: bool):
        self.items = items
        self.label_index = {label: i for i, label in enumerate(labels)}
        self.input_size = input_size
        self.augment = augment

    def __len__(self) -> int:
        return len(self.items)

    def __getitem__(self, idx: int):
        item = self.items[idx]
        img = Image.open(item["image_path"]).convert("RGB")
        if self.augment:
            if np.random.rand() < 0.5:
                img = img.transpose(Image.FLIP_LEFT_RIGHT)
            if np.random.rand() < 0.5:
                img = img.transpose(Image.FLIP_TOP_BOTTOM)
        img = img.resize((self.input_size, self.input_size), Image.BILINEAR)
        arr = np.asarray(img, dtype=np.float32) / 255.0
        arr = (arr - np.array(IMAGENET_MEAN, dtype=np.float32)) / np.array(IMAGENET_STD, dtype=np.float32)
        tensor = torch.from_numpy(arr.transpose(2, 0, 1))
        return tensor, self.label_index[item["label"]]


def evaluate_model(model: torch.nn.Module, loader: DataLoader, labels: list[str], device: str) -> dict:
    model.eval()
    y_true: list[int] = []
    y_pred: list[int] = []
    probs: list[np.ndarray] = []
    with torch.inference_mode():
        for x, y in loader:
            logits = model(x.to(device))
            prob = torch.softmax(logits, dim=1).cpu().numpy()
            probs.append(prob)
            y_true.extend(y.numpy().tolist())
            y_pred.extend(prob.argmax(axis=1).tolist())
    if not y_true:
        return {"accuracy": 0.0, "samples": 0}
    prob_matrix = np.concatenate(probs, axis=0)
    acc = float(accuracy_score(y_true, y_pred))
    precision = precision_score(y_true, y_pred, average=None, labels=list(range(len(labels))), zero_division=0)
    recall = recall_score(y_true, y_pred, average=None, labels=list(range(len(labels))), zero_division=0)
    f1 = f1_score(y_true, y_pred, average=None, labels=list(range(len(labels))), zero_division=0)
    cm = confusion_matrix(y_true, y_pred, labels=list(range(len(labels))))
    metrics = {
        "accuracy": round(acc, 4),
        "macro_precision": round(float(np.mean(precision)), 4),
        "macro_recall": round(float(np.mean(recall)), 4),
        "macro_f1": round(float(np.mean(f1)), 4),
        "samples": len(y_true),
        "per_class": [
            {
                "label": labels[i],
                "precision": round(float(precision[i]), 4),
                "recall": round(float(recall[i]), 4),
                "f1": round(float(f1[i]), 4),
                "support": int(cm[i].sum()),
            }
            for i in range(len(labels))
        ],
        "confusion_matrix": cm.tolist(),
    }
    try:
        if len(labels) == 2:
            metrics["auc"] = round(float(roc_auc_score(y_true, prob_matrix[:, 1])), 4)
        else:
            metrics["auc"] = round(
                float(roc_auc_score(y_true, prob_matrix, multi_class="ovr", average="macro")), 4
            )
    except Exception:
        metrics["auc"] = None
    return metrics


def train_classifier(
    items: list[dict],
    labels: list[str],
    config: TrainConfig,
    artifact_dir: Path,
    *,
    on_epoch=None,
    should_cancel=None,
    log=None,
) -> dict:
    """训练并评估，返回 {state_dict, metrics, history, labels, config}。"""
    torch.manual_seed(config.seed)
    np.random.seed(config.seed)
    artifact_dir.mkdir(parents=True, exist_ok=True)
    device = config.device
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("GPU_UNAVAILABLE")

    splits = {"train": [], "val": [], "test": []}
    for item in items:
        splits.setdefault(item.get("split", "train"), []).append(item)
    if not splits["train"]:
        raise RuntimeError("EMPTY_TRAIN_SPLIT")
    if not splits["val"]:
        raise RuntimeError("EMPTY_INDEPENDENT_VALIDATION_SPLIT")
    if not splits["test"]:
        raise RuntimeError("EMPTY_INDEPENDENT_TEST_SPLIT")

    train_ds = PatchDataset(splits["train"], labels, config.input_size, config.augment)
    val_ds = PatchDataset(splits["val"], labels, config.input_size, False)
    test_ds = PatchDataset(splits["test"], labels, config.input_size, False)
    train_loader = DataLoader(train_ds, batch_size=config.batch_size, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_ds, batch_size=config.batch_size, shuffle=False, num_workers=0)
    test_loader = DataLoader(test_ds, batch_size=config.batch_size, shuffle=False, num_workers=0)

    model = build_classifier(config.arch, len(labels), pretrained=config.pretrained)
    if config.freeze_backbone:
        for name, param in model.named_parameters():
            if not name.startswith("fc") and not name.startswith("classifier"):
                param.requires_grad = False
    model.to(device)

    params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(params, lr=config.learning_rate, weight_decay=config.weight_decay)
    criterion = torch.nn.CrossEntropyLoss()

    history: list[dict] = []
    best_val = -1.0
    best_state = None
    started = time.monotonic()

    for epoch in range(1, config.epochs + 1):
        if should_cancel and should_cancel():
            raise RuntimeError("CANCELLED")
        model.train()
        total_loss = 0.0
        correct = 0
        seen = 0
        for x, y in train_loader:
            x, y = x.to(device), y.to(device)
            optimizer.zero_grad()
            logits = model(x)
            loss = criterion(logits, y)
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item()) * len(y)
            correct += int((logits.argmax(dim=1) == y).sum().item())
            seen += len(y)
        train_loss = total_loss / max(1, seen)
        train_acc = correct / max(1, seen)
        val_metrics = evaluate_model(model, val_loader, labels, device)
        entry = {
            "epoch": epoch,
            "train_loss": round(train_loss, 4),
            "train_accuracy": round(train_acc, 4),
            "val_loss": None,
            "val_accuracy": val_metrics.get("accuracy", 0.0),
            "val_macro_f1": val_metrics.get("macro_f1", 0.0),
            "elapsed_seconds": round(time.monotonic() - started, 2),
        }
        history.append(entry)
        if log:
            log(
                f"epoch {epoch}/{config.epochs} loss={entry['train_loss']} "
                f"acc={entry['train_accuracy']} val_acc={entry['val_accuracy']}"
            )
        if on_epoch:
            on_epoch(entry)
        if val_metrics.get("accuracy", 0.0) >= best_val:
            best_val = val_metrics.get("accuracy", 0.0)
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    if best_state is not None:
        model.load_state_dict(best_state)
    test_metrics = evaluate_model(model, test_loader, labels, device)
    val_final = evaluate_model(model, val_loader, labels, device)

    weights_path = artifact_dir / "model.pt"
    torch.save(
        {
            "state_dict": model.state_dict(),
            "labels": labels,
            "arch": config.arch,
            "input_size": config.input_size,
        },
        weights_path,
    )
    metrics = {
        "val": val_final,
        "test": test_metrics,
        "best_val_accuracy": round(best_val, 4),
        "epochs": config.epochs,
        "train_samples": len(splits["train"]),
        "val_samples": len(splits["val"]),
        "test_samples": len(splits["test"]),
        "elapsed_seconds": round(time.monotonic() - started, 2),
    }
    (artifact_dir / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "weights_path": str(weights_path),
        "metrics": metrics,
        "history": history,
        "labels": labels,
        "config": config.__dict__,
    }
