"""相似图块检索：图块嵌入索引构建与查询。

嵌入模型：Phikon-v2（开源，HF owkin/phikon-v2），缺失时回退到 torchvision ResNet18 特征。
索引按「模型 + 预处理 + 尺度」隔离，检索为项目内精确余弦相似度。
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path

import numpy as np
from PIL import Image

from app.services.analysis.base import AnalysisContext, AnalysisResult, roi_bounds, write_json
from app.services.model_zoo import get_embedder
from app.services.slide_io import get_reader

ALGORITHM_VERSION = "1.0.0"


def _is_background(patch: np.ndarray) -> bool:
    arr = patch.astype(np.float32)
    return bool(arr.mean() > 240 and arr.std() < 10)


def build_index(ctx: AnalysisContext) -> AnalysisResult:
    reader = get_reader(str(ctx.slide_path))
    patch_size = int(ctx.params.get("patch_size", 512))
    stride = int(ctx.params.get("stride", patch_size))
    max_patches = int(ctx.params.get("max_patches", 1500))
    embedder = get_embedder(ctx.device)
    t0 = time.monotonic()

    coords: list[dict] = []
    patches: list[np.ndarray] = []
    for y in range(0, ctx.height0 - patch_size + 1, stride):
        for x in range(0, ctx.width0 - patch_size + 1, stride):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            if len(patches) >= max_patches:
                break
            patch = reader.read_region(x, y, patch_size, patch_size, 0)
            if patch.shape[0] != patch_size or patch.shape[1] != patch_size:
                continue
            if _is_background(patch):
                continue
            patches.append(patch)
            coords.append({"slide_id": ctx.slide_id, "x": x, "y": y, "size": patch_size})
        if len(patches) >= max_patches:
            break

    if not patches:
        raise RuntimeError("NO_VALID_CELLS")

    embeddings: list[np.ndarray] = []
    batch = 16
    for i in range(0, len(patches), batch):
        embeddings.append(embedder.encode(patches[i : i + batch]))
        ctx.report("compute", min(i + batch, len(patches)), len(patches))
    matrix = np.concatenate(embeddings, axis=0)

    ctx.artifact_dir.mkdir(parents=True, exist_ok=True)
    np.save(ctx.artifact_dir / "index.npy", matrix)
    write_json(
        ctx.artifact_dir / "index.json",
        {
            "model": embedder.name,
            "dim": int(matrix.shape[1]),
            "patch_size": patch_size,
            "stride": stride,
            "slide_id": ctx.slide_id,
            "patches": coords,
        },
    )
    summary = {
        "kind": "patch_index",
        "algorithm_version": f"patch_index@{ALGORITHM_VERSION}",
        "result_name": "图块嵌入索引",
        "slide_id": ctx.slide_id,
        "model": embedder.name,
        "dim": int(matrix.shape[1]),
        "patch_size": patch_size,
        "stride": stride,
        "patch_count": len(coords),
        "elapsed_seconds": round(time.monotonic() - t0, 3),
        "note": "索引用于项目内相似图块检索，特征已 L2 归一化。",
    }
    write_json(ctx.artifact_dir / "summary.json", summary)
    return AnalysisResult(summary=summary, overlay=None, device_info={"type": ctx.device})


def query_similar(ctx: AnalysisContext) -> AnalysisResult:
    index_dir = Path(ctx.params["_index_dir"])
    top_k = int(ctx.params.get("top_k", 12))
    embedder = get_embedder(ctx.device)
    t0 = time.monotonic()

    matrix = np.load(index_dir / "index.npy")
    meta = json.loads((index_dir / "index.json").read_text(encoding="utf-8"))
    patches_meta: list[dict] = meta["patches"]

    reader = get_reader(str(ctx.slide_path))
    x0, y0, x1, y1 = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    q_size = max(64, min(x1 - x0, y1 - y0))
    qx = int((x0 + x1) / 2 - q_size / 2)
    qy = int((y0 + y1) / 2 - q_size / 2)
    qx = max(0, min(ctx.width0 - q_size, qx))
    qy = max(0, min(ctx.height0 - q_size, qy))
    query_patch = reader.read_region(qx, qy, q_size, q_size, 0)
    query_vec = embedder.encode([query_patch])[0]

    import torch
    sims = (torch.as_tensor(matrix, device=ctx.device) @ torch.as_tensor(query_vec, device=ctx.device)).cpu().numpy()
    order = np.argsort(-sims)
    results: list[dict] = []
    for idx in order:
        item = patches_meta[int(idx)]
        if item["slide_id"] == ctx.slide_id and abs(item["x"] - qx) < q_size * 0.5 and abs(item["y"] - qy) < q_size * 0.5:
            continue
        results.append(
            {
                "slide_id": item["slide_id"],
                "x": item["x"],
                "y": item["y"],
                "size": item["size"],
                "similarity": round(float(sims[int(idx)]), 4),
            }
        )
        if len(results) >= top_k:
            break

    summary = {
        "kind": "similar_patches",
        "algorithm_version": f"similar_patches@{ALGORITHM_VERSION}",
        "result_name": "相似图块检索",
        "slide_id": ctx.slide_id,
        "model": meta.get("model", embedder.name),
        "query": {"x": qx, "y": qy, "size": q_size},
        "top_k": top_k,
        "index_patch_count": len(patches_meta),
        "matches": results,
        "elapsed_seconds": round(time.monotonic() - t0, 3),
        "note": "相似度为余弦相似度，索引范围为当前项目内已构建索引的图块。",
    }
    write_json(ctx.artifact_dir / "similar.json", {"coordinate_space": "level0_px", "matches": results})
    write_json(ctx.artifact_dir / "summary.json", summary)
    write_json(
        ctx.artifact_dir / "manifest.json",
        {
            "schema_version": 1,
            "summary": "summary.json",
            "vector": "similar.json",
            "overlay": None,
            "coordinate_space": "level0_px",
        },
    )
    return AnalysisResult(summary=summary, overlay=None, device_info={"type": ctx.device})


def crop_patch_image(slide_path: Path, x: int, y: int, size: int, max_out: int = 256) -> np.ndarray:
    reader = get_reader(str(slide_path))
    arr = reader.read_region(x, y, size, size, 0)
    if arr.shape[0] != size or arr.shape[1] != size:
        arr = np.asarray(Image.fromarray(arr).resize((size, size), Image.BILINEAR))
    if size > max_out:
        arr = np.asarray(Image.fromarray(arr).resize((max_out, max_out), Image.LANCZOS))
    return arr
