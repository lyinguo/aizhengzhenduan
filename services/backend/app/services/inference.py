"""推理服务：把已部署的模型版本解析为可用的推理包，并提供预测与健康检查。"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.security import sha256_file
from app.models.entities import Deployment, MLModel, ModelVersion
from app.services.classifier_provenance import training_data
from app.services.execution_devices import device_status, runtime_supports
from app.services.model_zoo import ClassifierBundle, load_classifier


def version_labels(version: ModelVersion) -> list[str]:
    params = version.params_json or {}
    labels = params.get("labels")
    if labels:
        return list(labels)
    return []


def load_bundle(version: ModelVersion, device: str = "cpu", *, local_path: str | None = None) -> tuple[ClassifierBundle, list[str], dict]:
    params = version.params_json or {}
    labels = version_labels(version)
    if not labels:
        raise AppError("MODEL_INVALID", "模型版本缺少类别标签", 422)
    weights = local_path or version.weights_path
    if weights and not Path(weights).exists():
        raise AppError("MODEL_WEIGHTS_MISSING", "模型权重文件不存在", 503)
    actual_sha=sha256_file(weights) if weights else None
    if version.weights_sha256 and actual_sha!=version.weights_sha256:
        raise AppError('MODEL_WEIGHTS_CHANGED','分类器权重与登记摘要不一致，未执行推理',409)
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
        "weights_sha256": actual_sha,
    }
    return bundle, labels, info


def active_deployment(db: Session, model_key: str | None = None, device: str = "cpu") -> Deployment | None:
    stmt = select(Deployment).where(Deployment.state == "healthy", Deployment.device == device)
    if not runtime_supports(device):
        return None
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
    db: Session, model_version_id: str | None = None, device: str = "cpu", *, kind: str | None = None
) -> tuple[ClassifierBundle, list[str], dict]:
    version: ModelVersion | None = None
    if model_version_id:
        version = db.get(ModelVersion, model_version_id)
        if not version:
            raise AppError("NOT_FOUND", "模型版本不存在", 404)
    else:
        dep = active_deployment(db, device=device)
        if dep:
            version = db.get(ModelVersion, dep.model_version_id)
    if version is None:
        raise AppError("MODEL_NOT_DEPLOYED", "尚无已部署的分类模型，请先在模型管理中部署", 503)
    from app.services.local_presets import selected_path
    local = selected_path(db, kind, version.id) if kind else None
    bundle, labels, info = load_bundle(version, device, local_path=local) if local else load_bundle(version, device)
    info["training_data"]=training_data(db,version)
    return bundle,labels,info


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
    started=time.monotonic()
    checks={"device":False,"weights":False,"load":False,"inference":False}
    result={"healthy":False,"schema_version":2,"device":deployment.device,"checks":checks}
    try:
        status=device_status(db,deployment.device)
        if not status["available"]:
            raise ValueError(status["reason"])
        checks["device"]=True
        version=db.get(ModelVersion,deployment.model_version_id)
        if not version:
            raise ValueError("模型版本不存在")
        result.update({"version_id":version.id,"version":version.version})
        model=db.get(MLModel,version.model_id)
        if not model or model.task != "classification":
            raise ValueError("此在线部署接口仅支持分类模型；其他模型通过专用分析服务运行")
        if not version.weights_path or not Path(version.weights_path).is_file():
            raise ValueError("模型权重文件缺失")
        if version.weights_sha256:
            from app.core.security import sha256_file
            if sha256_file(version.weights_path) != version.weights_sha256:
                raise ValueError("模型权重摘要校验失败")
        checks["weights"]=True
        bundle,labels,_=load_bundle(version,deployment.device)
        checks["load"]=True
        probs=bundle.predict_proba([np.full((224,224,3),127,np.uint8)])
        if probs.shape != (1,len(labels)) or not np.isfinite(probs).all() or (probs<0).any() or (probs>1).any() or not np.allclose(probs.sum(axis=1),1,atol=.01):
            raise ValueError("模型试推理返回无效分类概率")
        checks["inference"]=True
        result.update({"healthy":True,"reason":None})
    except Exception as exc:
        result["reason"]=str(exc)
    result["elapsed_ms"]=round((time.monotonic()-started)*1000,2)
    return result
