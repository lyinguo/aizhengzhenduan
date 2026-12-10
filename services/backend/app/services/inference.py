"""推理服务：把已部署的模型版本解析为可用的推理包，并提供预测与健康检查。"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models.entities import Deployment, MLModel, ModelVersion
from app.services.model_zoo import ClassifierBundle, load_classifier


def version_labels(version: ModelVersion) -> list[str]:
    params = version.params_json or {}
    labels = params.get("labels")
    if labels:
        return list(labels)
    return []


def load_bundle(version: ModelVersion, device: str = "cpu") -> tuple[ClassifierBundle, list[str], dict]:
    params = version.params_json or {}
    labels = version_labels(version)
    if not labels:
        raise AppError("MODEL_INVALID", "模型版本缺少类别标签", 422)
    weights = version.weights_path
    if weights and not Path(weights).exists():
        raise AppError("MODEL_WEIGHTS_MISSING", "模型权重文件不存在", 503)
    bundle = load_classifier(
        weights_path=weights,
        labels=labels,
        arch=params.get("arch", "resnet18"),
        input_size=int(params.get("input_size", 224)),
        device=device,
        source=version.source,
    )
    info = {
        "version_id": version.id,
        "version": version.version,
        "source": version.source,
        "arch": params.get("arch", "resnet18"),
        "input_size": int(params.get("input_size", 224)),
        "patch_size_level0": params.get("patch_size_level0"),
        "labels": labels,
        "weights_sha256": version.weights_sha256,
    }
    return bundle, labels, info


def active_deployment(db: Session, model_key: str | None = None) -> Deployment | None:
    stmt = select(Deployment).where(Deployment.state == "healthy")
    deployments = list(db.scalars(stmt))
    if not deployments:
        return None
    for dep in deployments:
        version = db.get(ModelVersion, dep.model_version_id)
        if not version:
            continue
        model = db.get(MLModel, version.model_id)
        if model is None:
            continue
        if model_key and model.key != model_key:
            continue
        if model.task == "classification":
            return dep
    return None


def resolve_classifier(
    db: Session, model_version_id: str | None = None, device: str = "cpu"
) -> tuple[ClassifierBundle, list[str], dict]:
    version: ModelVersion | None = None
    if model_version_id:
        version = db.get(ModelVersion, model_version_id)
        if not version:
            raise AppError("NOT_FOUND", "模型版本不存在", 404)
    else:
        dep = active_deployment(db)
        if dep:
            version = db.get(ModelVersion, dep.model_version_id)
    if version is None:
        raise AppError("MODEL_NOT_DEPLOYED", "尚无已部署的分类模型，请先在模型管理中部署", 503)
    return load_bundle(version, device)


def predict_images(bundle: ClassifierBundle, labels: list[str], images: list[np.ndarray]) -> list[dict]:
    t0 = time.monotonic()
    probs = bundle.predict_proba(images)
    latency = (time.monotonic() - t0) * 1000
    results = []
    for prob in probs:
        order = np.argsort(-prob)
        results.append(
            {
                "label": labels[int(order[0])],
                "confidence": round(float(prob[order[0]]), 4),
                "probabilities": {labels[i]: round(float(prob[i]), 4) for i in range(len(labels))},
            }
        )
    return results


def check_deployment(db: Session, deployment: Deployment) -> dict:
    version = db.get(ModelVersion, deployment.model_version_id)
    if not version:
        return {"healthy": False, "reason": "模型版本不存在"}
    weights_ok = not version.weights_path or Path(version.weights_path).exists()
    return {
        "healthy": weights_ok,
        "reason": None if weights_ok else "权重文件缺失",
        "version_id": version.id,
        "version": version.version,
        "device": deployment.device,
    }
