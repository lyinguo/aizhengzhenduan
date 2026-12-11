"""Evaluate complete indexed WSSS4LUAD images without tuning on held-out data.

The existing experiment has an image-level split, not proven patient/WSI
independence. Metrics here must not be described as clinical validation.
This tool never changes production weights, thresholds, masks or job history.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time

import numpy as np
from PIL import Image


def confusion_matrix(target, prediction):
    if target.shape != prediction.shape or target.ndim != 2:
        raise ValueError('Ground truth and prediction dimensions must match')
    if not np.isin(target, range(4)).all() or not np.isin(prediction, range(4)).all():
        raise ValueError('Expected original integer labels 0..3')
    return np.bincount((target.astype(np.int64)*4 + prediction).ravel(), minlength=16).reshape(4, 4)


def metrics(confusion):
    c = np.asarray(confusion, dtype=np.int64)
    intersection = c.diagonal()
    union = c.sum(0) + c.sum(1) - intersection
    iou = np.divide(intersection, union, out=np.full(4, np.nan), where=union > 0)
    return {'confusion': c.tolist(), 'iou': [float(v) if np.isfinite(v) else None for v in iou],
            'mean_tissue_iou': float(np.nanmean(iou[:3])) if np.isfinite(iou[:3]).any() else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--weights', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--split', choices=['validation', 'test'], required=True)
    parser.add_argument('--tta', choices=['none', 'flip4'], default='none')
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    import torch
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'services/backend'))
    from app.services.analysis.lung import load_network, predict
    torch.set_num_threads(args.threads)
    model, metadata = load_network(str(args.weights), args.sha256, 'cpu')
    split = metadata['split']
    assert not (set(split['train']) & set(split['validation']) or set(split['train']) & set(split['test'])
                or set(split['validation']) & set(split['test']))
    class FlipAverage(torch.nn.Module):
        def forward(self, tensor):
            probabilities = []
            for axes in [(), (-1,), (-2,), (-2, -1)]:
                logits = model(torch.flip(tensor, axes) if axes else tensor)
                p = logits.softmax(1)
                probabilities.append(torch.flip(p, axes) if axes else p)
            # Existing sliding-window predictor expects logits and applies softmax.
            return torch.stack(probabilities).mean(0).clamp_min(1e-12).log()
    candidate = FlipAverage().eval() if args.tta == 'flip4' else model
    records, total = [], np.zeros((4, 4), np.int64)
    for name in split[args.split]:
        image_path, mask_path = args.data/'images'/name, args.data/'masks'/name
        rgb = np.asarray(Image.open(image_path).convert('RGB'))
        truth = np.asarray(Image.open(mask_path))
        start = time.monotonic()
        prediction = predict(candidate, rgb) - 1
        confusion = confusion_matrix(truth, prediction)
        total += confusion
        record = {'image': name, 'size': [rgb.shape[1], rgb.shape[0]],
                  'image_sha256': hashlib.sha256(image_path.read_bytes()).hexdigest(),
                  'mask_sha256': hashlib.sha256(mask_path.read_bytes()).hexdigest(),
                  'seconds': round(time.monotonic()-start, 3),
                  'true_pixels': np.bincount(truth.ravel(), minlength=4).tolist(),
                  'predicted_pixels': np.bincount(prediction.ravel(), minlength=4).tolist(),
                  **metrics(confusion)}
        records.append(record)
        print(json.dumps(record), flush=True)
    result = {'weights_sha256': args.sha256, 'split': args.split, 'tta': args.tta,
              'labels': metadata['labels'], 'images': records, 'aggregate': metrics(total),
              'evaluation': 'Complete native-resolution images, fixed128/stride96; no threshold tuning',
              'limitations': metadata['split_limitations'], 'clinical_accuracy_accepted': False}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps({'aggregate': result['aggregate'], 'output': str(args.output)}), flush=True)


if __name__ == '__main__':
    main()
