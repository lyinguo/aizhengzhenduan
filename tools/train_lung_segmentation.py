"""Train a dense, explicitly limited LUAD research baseline on real indexed masks.

Use WSSS4LUAD under CC BY 4.0. The experiment uses a new image-level split of
the original public validation subset, not the challenge's official training
protocol. Source image/WSI independence must be reported rather than assumed.
"""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import random
import sys
import time

import numpy as np
from PIL import Image
import torch
from torch.nn import functional as F

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services/backend"))
from app.services.lung_network import LungUNet, ARCHITECTURE, LABELS


def read_samples(root):
    samples = []
    for image in sorted((root / "images").glob("*.png")):
        mask = root / "masks" / image.name
        if not mask.is_file():
            continue
        rgb, target = np.asarray(Image.open(image).convert("RGB")), np.asarray(Image.open(mask))
        if target.ndim != 2 or not set(np.unique(target)) <= {0, 1, 2, 3} or target.shape != rgb.shape[:2]:
            raise ValueError("Expected original indexed WSSS4LUAD masks: " + image.name)
        samples.append((image.name, rgb.copy(), target.copy()))
    if len(samples) < 20:
        raise ValueError("At least 20 real image/mask pairs are required")
    return samples


def batch(samples, generator, count=8, size=128, augment=True):
    images, masks = [], []
    for _ in range(count):
        _, rgb, mask = samples[generator.randrange(len(samples))]
        h, w = mask.shape
        y, x = generator.randrange(max(1, h - size + 1)), generator.randrange(max(1, w - size + 1))
        # Keep native scale. Edge padding is excluded from the training loss.
        image, target = rgb[y:y + size, x:x + size], mask[y:y + size, x:x + size]
        ph, pw = size - target.shape[0], size - target.shape[1]
        image = np.pad(image, ((0, ph), (0, pw), (0, 0)), mode="edge")
        target = np.pad(target, ((0, ph), (0, pw)), constant_values=255)
        if augment and generator.random() < .5:
            image, target = image[:, ::-1], target[:, ::-1]
        if augment and generator.random() < .5:
            image, target = image[::-1], target[::-1]
        image = image.astype(np.float32) / 255
        if augment:
            image = np.clip(image * generator.uniform(.85, 1.15), 0, 1)
        images.append(image.transpose(2, 0, 1).copy())
        masks.append(target.astype(np.int64).copy())
    return torch.from_numpy(np.stack(images)), torch.from_numpy(np.stack(masks))


def evaluate(model, samples, batches=24):
    generator = random.Random(7901)
    confusion = np.zeros((4, 4), np.int64)
    model.eval()
    with torch.inference_mode():
        for _ in range(batches):
            image, target = batch(samples, generator, augment=False)
            prediction = model(image).argmax(1)
            valid = target != 255
            counts = torch.bincount((target[valid] * 4 + prediction[valid]).ravel(), minlength=16)
            confusion += counts.numpy().reshape(4, 4)
    intersection = confusion.diagonal()
    union = confusion.sum(0) + confusion.sum(1) - intersection
    iou = np.divide(intersection, union, out=np.full(4, np.nan), where=union > 0)
    return {"confusion": confusion.tolist(), "iou": [float(v) if np.isfinite(v) else None for v in iou],
            "mean_tissue_iou": float(np.nanmean(iou[:3])), "sampling": "fixed-seed native 128-pixel crops"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--steps", type=int, default=600)
    parser.add_argument("--threads", type=int, default=8)
    args = parser.parse_args()
    torch.set_num_threads(args.threads)
    torch.manual_seed(20261210)
    random.seed(20261210)
    samples = read_samples(args.data)
    indices = list(range(len(samples)))
    random.Random(20261210).shuffle(indices)
    holdout = max(4, len(samples) // 5)
    test = [samples[i] for i in indices[:holdout]]
    validation = [samples[i] for i in indices[holdout:2 * holdout]]
    training = [samples[i] for i in indices[2 * holdout:]]
    model = LungUNet(pretrained=True)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.0003, weight_decay=.0001)
    counts = np.bincount(np.concatenate([s[2].ravel() for s in training]), minlength=4).astype(np.float64)
    weights = torch.tensor(np.sqrt(counts.sum() / np.maximum(counts, 1)), dtype=torch.float32)
    weights = weights / weights.mean()
    best, best_score, history = None, -1, []
    start = time.monotonic()
    generator = random.Random(20261210)
    for step in range(1, args.steps + 1):
        model.train()
        images, targets = batch(training, generator)
        optimizer.zero_grad(set_to_none=True)
        loss = F.cross_entropy(model(images), targets, weight=weights, ignore_index=255)
        if not torch.isfinite(loss):
            raise RuntimeError("Non-finite training loss")
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 5)
        optimizer.step()
        if step == 1 or step % 50 == 0:
            metrics = evaluate(model, validation, batches=12)
            record = {"step": step, "loss": float(loss), "validation": metrics,
                      "elapsed_seconds": round(time.monotonic() - start, 2)}
            history.append(record)
            print(json.dumps(record), flush=True)
            if metrics["mean_tissue_iou"] > best_score:
                best, best_score = deepcopy(model.state_dict()), metrics["mean_tissue_iou"]
    model.load_state_dict(best)
    test_metrics = evaluate(model, test)
    metadata = {"architecture": ARCHITECTURE, "labels": LABELS, "source": "WSSS4LUAD public validation subset",
        "source_license": "CC BY 4.0", "split": {"train": [s[0] for s in training],
        "validation": [s[0] for s in validation], "test": [s[0] for s in test]},
        "split_limitations": "Image-level split; source WSI/patient independence unverified; not official challenge protocol",
        "steps": args.steps, "seed": 20261210, "normalization": "RGB / 255 then ImageNet mean/std inside network", "pixel_scale": "native dataset pixels",
        "download_manifest_sha256": hashlib.sha256((args.data / "download-manifest.json").read_bytes()).hexdigest(),
        "training_code_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "history": history, "heldout_test": test_metrics, "research_only": True}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    torch.save({"state_dict": best, "metadata": metadata}, args.output)
    metadata["weights_sha256"] = hashlib.sha256(args.output.read_bytes()).hexdigest()
    args.output.with_suffix(".json").write_text(json.dumps(metadata, indent=2))
    print(json.dumps({"weights_sha256": metadata["weights_sha256"], "heldout_test": test_metrics}), flush=True)


if __name__ == "__main__":
    main()
