"""模型注册表、训练台与推理服务部署。"""
from __future__ import annotations

import base64
import binascii
import io
import time
import traceback
import uuid
from pathlib import Path
from typing import Annotated

import numpy as np
from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request
from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import (
    get_current_user,
    record_audit,
    require_project_access,
    require_superuser,
)
from app.core.errors import AppError
from app.models.entities import (
    Dataset,
    DatasetItem,
    Deployment,
    InferenceLog,
    MLModel,
    ModelVersion,
    TrainingRun,
    User,
    new_id,
    utcnow,
)
from app.services.classifier_provenance import training_data
from app.services.runtime_registry import sync_runtime_registry
from app.services.execution_devices import device_status
from app.services.training_contract import require_training_target
from app.services.inference import check_deployment, load_bundle, predict_images
from app.services.model_zoo import download_phikon, download_sam, model_status

router = APIRouter(prefix="/models", tags=["models"])

MAX_PREDICT_IMAGES = 16
ACTIVE_DEPLOYMENT_STATES = ("healthy", "starting")
TERMINAL_RUN_STATES = ("succeeded", "failed", "canceled")


# ---------------------------------------------------------------- 请求体


class ModelCreate(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=128)
    task: str = Field(pattern="^(segmentation|classification|embedding|instance|image-to-image)$")
    framework: str = "pytorch"
    source_repo: str | None = None
    source_url: str | None = None
    license: str | None = None
    description: str | None = None
    is_pretrained: bool = True
    trainable: bool = False


class VersionCreate(BaseModel):
    version: str = Field(min_length=1, max_length=64)
    source: str = Field(default="pretrained", pattern="^(pretrained|trained)$")
    weights_path: str | None = None
    params_json: dict = Field(default_factory=dict)
    metrics_json: dict = Field(default_factory=dict)
    notes: str | None = None


class OpenSourceDownload(BaseModel):
    target: str = Field(pattern="^(sam|phikon|all)$")


class TrainConfigIn(BaseModel):
    arch: str = Field(default="resnet18", pattern="^(resnet18|resnet34|mobilenet_v3_small)$")
    epochs: int = Field(default=8, ge=1, le=200)
    batch_size: int = Field(default=16, ge=1, le=128)
    learning_rate: float = Field(default=3e-4, ge=1e-6, le=1)
    weight_decay: float = 1e-4
    input_size: int = 224
    pretrained: bool = True
    freeze_backbone: bool = False
    device: str | None = None  # 留空则由 worker 决定
    augment: bool = True


class TrainingRunCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    dataset_id: str
    model_id: str
    project_id: str | None = None
    config: TrainConfigIn = Field(default_factory=TrainConfigIn)


class DeploymentCreate(BaseModel):
    model_version_id: str
    name: str | None = Field(default=None, max_length=128)
    device: str = Field(default="cpu", pattern="^(cpu|cuda)$")


# ---------------------------------------------------------------- 序列化


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _metrics_summary(metrics: dict | None) -> dict:
    """只挑标量指标，避免把逐类明细与混淆矩阵塞进列表响应。"""
    data = metrics or {}
    summary = {
        k: v for k, v in data.items() if isinstance(v, (int, float)) and not isinstance(v, bool)
    }
    for scope in ("test", "val"):
        sub = data.get(scope)
        if isinstance(sub, dict):
            for key in ("accuracy", "macro_f1", "auc"):
                if sub.get(key) is not None:
                    summary[f"{scope}_{key}"] = sub[key]
    return summary


def _model_payload(model: MLModel) -> dict:
    return {
        "id": model.id,
        "key": model.key,
        "name": model.name,
        "task": model.task,
        "framework": model.framework,
        "source_repo": model.source_repo,
        "source_url": model.source_url,
        "license": model.license,
        "description": model.description,
        "is_pretrained": model.is_pretrained,
        "trainable": model.trainable,
        "created_at": _iso(model.created_at),
    }


def _version_payload(version: ModelVersion, db=None) -> dict:
    return {
        "id": version.id,
        "model_id": version.model_id,
        "version": version.version,
        "source": version.source,
        "status": version.status,
        "weights_path": version.weights_path,
        "weights_sha256": version.weights_sha256,
        "training_data": training_data(db,version) if db is not None and not (version.params_json or {}).get("runtime") else None,
        "runtime": (version.params_json or {}).get("runtime"),
        "metrics": _metrics_summary(version.metrics_json),
        "created_at": _iso(version.created_at),
    }


def _run_payload(run: TrainingRun, dataset_name: str | None, model_name: str | None) -> dict:
    return {
        "id": run.id,
        "name": run.name,
        "project_id": run.project_id,
        "dataset_id": run.dataset_id,
        "dataset_name": dataset_name,
        "model_id": run.model_id,
        "model_name": model_name,
        "state": run.state,
        "phase": run.phase,
        "progress": run.progress,
        "epoch": run.epoch,
        "total_epochs": run.total_epochs,
        "model_version_id": run.model_version_id,
        "cancel_requested": run.cancel_requested,
        "error_message": run.error_message,
        "created_at": _iso(run.created_at),
        "started_at": _iso(run.started_at),
        "finished_at": _iso(run.finished_at),
    }


def _deployment_payload(deployment: Deployment, model: MLModel | None, version: ModelVersion | None) -> dict:
    return {
        "id": deployment.id,
        "name": deployment.name,
        "endpoint": deployment.endpoint,
        "state": deployment.state,
        "device": deployment.device,
        "model_version_id": deployment.model_version_id,
        "model_id": version.model_id if version else None,
        "model_name": model.name if model else None,
        "model_key": model.key if model else None,
        "version": version.version if version else None,
        "health": deployment.health_json or {},
        "last_health_at": _iso(deployment.last_health_at),
        "created_at": _iso(deployment.created_at),
        "updated_at": _iso(deployment.updated_at),
    }


def _get_deployment(db: Session, deployment_id: str) -> Deployment:
    deployment = db.get(Deployment, deployment_id)
    if not deployment:
        raise AppError("NOT_FOUND", "部署不存在", 404)
    return deployment


# ---------------------------------------------------------------- A. 模型注册表


@router.get("")
def list_models(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    sync_runtime_registry(db)
    db.commit()
    models = list(db.scalars(select(MLModel).order_by(MLModel.created_at)))
    versions = list(db.scalars(select(ModelVersion).order_by(ModelVersion.created_at)))
    by_model: dict[str, list[ModelVersion]] = {}
    for version in versions:
        by_model.setdefault(version.model_id, []).append(version)
    healthy = set(
        db.scalars(select(Deployment.model_version_id).where(Deployment.state == "healthy"))
    )
    items = []
    for model in models:
        model_versions = by_model.get(model.id, [])
        payload = _model_payload(model)
        payload["versions"] = [_version_payload(v, db) for v in model_versions]
        payload["has_healthy_deployment"] = any(v.id in healthy for v in model_versions)
        items.append(payload)
    return {"items": items}


@router.post("", status_code=201)
def create_model(
    payload: ModelCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_superuser)],
) -> dict:
    if db.scalar(select(MLModel).where(MLModel.key == payload.key)):
        raise AppError("MODEL_KEY_EXISTS", "模型 key 已存在", 409)
    model = MLModel(**payload.model_dump())
    db.add(model)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action="model.create",
        resource_type="ml_model",
        resource_id=model.id,
        request_id=getattr(request.state, "request_id", None),
        detail={"key": model.key, "task": model.task},
    )
    db.commit()
    result = _model_payload(model)
    result["versions"] = []
    result["has_healthy_deployment"] = False
    return result


# 开源权重相关路径必须声明在 /{model_id} 之前，避免被路径参数吞掉
@router.get("/open-source/status")
def open_source_status(user: Annotated[User, Depends(get_current_user)]) -> dict:
    return model_status()


def _download_task(target: str) -> None:
    try:
        if target in {"sam", "all"}:
            print(f"[models] SAM 权重下载完成：{download_sam()}", flush=True)
        if target in {"phikon", "all"}:
            print(f"[models] Phikon 权重下载完成：{download_phikon()}", flush=True)
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        print(f"[models] 开源权重下载失败 target={target}：{exc}", flush=True)


@router.post("/open-source/download")
def open_source_download(
    payload: OpenSourceDownload,
    background: BackgroundTasks,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_superuser)],
) -> dict:
    record_audit(
        db,
        actor_id=user.id,
        action="model.weights.download",
        resource_type="open_source_weights",
        request_id=getattr(request.state, "request_id", None),
        detail={"target": payload.target},
    )
    db.commit()
    background.add_task(_download_task, payload.target)
    return {"status": "started", "target": payload.target}


@router.get("/{model_id}/versions")
def list_versions(
    model_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    model = db.get(MLModel, model_id)
    if not model:
        raise AppError("NOT_FOUND", "模型不存在", 404)
    versions = list(
        db.scalars(
            select(ModelVersion)
            .where(ModelVersion.model_id == model_id)
            .order_by(ModelVersion.created_at)
        )
    )
    return {"model_id": model_id, "items": [_version_payload(v, db) for v in versions]}


@router.post("/{model_id}/versions", status_code=201)
def create_version(
    model_id: str,
    payload: VersionCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(require_superuser)],
) -> dict:
    model = db.get(MLModel, model_id)
    if not model:
        raise AppError("NOT_FOUND", "模型不存在", 404)
    exists = db.scalar(
        select(ModelVersion).where(
            ModelVersion.model_id == model_id, ModelVersion.version == payload.version
        )
    )
    if exists:
        raise AppError("MODEL_VERSION_EXISTS", "该版本号已存在", 409)
    version = ModelVersion(
        model_id=model_id,
        version=payload.version,
        source=payload.source,
        weights_path=payload.weights_path,
        params_json=payload.params_json,
        metrics_json=payload.metrics_json,
        notes=payload.notes,
        status="ready",
    )
    db.add(version)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action="model.version.create",
        resource_type="model_version",
        resource_id=version.id,
        request_id=getattr(request.state, "request_id", None),
        detail={"model_id": model_id, "version": version.version, "source": version.source},
    )
    db.commit()
    return _version_payload(version, db)


# ---------------------------------------------------------------- B. 训练台


@router.get("/training-runs")
def list_training_runs(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    project_id: str | None = None,
    state: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict:
    if project_id:
        require_project_access(project_id, db, user)
    stmt = select(TrainingRun)
    count_stmt = select(func.count(TrainingRun.id))
    if project_id:
        stmt = stmt.where(TrainingRun.project_id == project_id)
        count_stmt = count_stmt.where(TrainingRun.project_id == project_id)
    if state:
        stmt = stmt.where(TrainingRun.state == state)
        count_stmt = count_stmt.where(TrainingRun.state == state)
    total = db.scalar(count_stmt) or 0
    runs = list(
        db.scalars(stmt.order_by(TrainingRun.created_at.desc()).limit(limit).offset(offset))
    )
    dataset_names = dict(db.execute(select(Dataset.id, Dataset.name)).all())
    model_names = dict(db.execute(select(MLModel.id, MLModel.name)).all())
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [
            _run_payload(run, dataset_names.get(run.dataset_id), model_names.get(run.model_id))
            for run in runs
        ],
    }


@router.post("/training-runs", status_code=202)
def create_training_run(
    payload: TrainingRunCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    if payload.project_id:
        require_project_access(payload.project_id, db, user, min_role="researcher")
    dataset = db.get(Dataset, payload.dataset_id)
    if not dataset:
        raise AppError("NOT_FOUND", "数据集不存在", 404)
    if not dataset.item_count or dataset.item_count <= 0:
        raise AppError("DATASET_EMPTY", "数据集没有样本", 422)
    model = db.get(MLModel, payload.model_id)
    if not model:
        raise AppError("NOT_FOUND", "模型不存在", 404)
    require_training_target(model, dataset, payload.config.arch)
    label_count = (
        db.scalar(
            select(func.count(func.distinct(DatasetItem.label))).where(
                DatasetItem.dataset_id == dataset.id
            )
        )
        or 0
    )
    if label_count < 2:
        raise AppError("DATASET_LABELS_INSUFFICIENT", "数据集至少需要两个类别", 422)

    if payload.config.device and not device_status(db,payload.config.device)["available"]:
        raise AppError("GPU_UNAVAILABLE", "所选训练设备不可用", 503)
    config_json = payload.config.model_dump(exclude_none=True)
    run = TrainingRun(
        project_id=payload.project_id,
        dataset_id=dataset.id,
        model_id=model.id,
        created_by=user.id,
        name=payload.name,
        state="queued",
        phase="queued",
        config_json=config_json,
        total_epochs=int(config_json.get("epochs", 8)),
    )
    db.add(run)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action="training.create",
        project_id=payload.project_id,
        resource_type="training_run",
        resource_id=run.id,
        request_id=getattr(request.state, "request_id", None),
        detail={"dataset_id": dataset.id, "model_id": model.id, "epochs": run.total_epochs},
    )
    db.commit()
    return _run_payload(run, dataset.name, model.name)


def _get_run(db: Session, run_id: str) -> TrainingRun:
    run = db.get(TrainingRun, run_id)
    if not run:
        raise AppError("NOT_FOUND", "训练任务不存在", 404)
    return run


@router.get("/training-runs/{run_id}")
def get_training_run(
    run_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    run = _get_run(db, run_id)
    if run.project_id:
        require_project_access(run.project_id, db, user)
    dataset = db.get(Dataset, run.dataset_id)
    model = db.get(MLModel, run.model_id)
    result = _run_payload(run, dataset.name if dataset else None, model.name if model else None)
    result["config"] = run.config_json or {}
    result["history"] = run.history_json or []
    result["metrics"] = run.metrics_json or {}
    result["logs"] = (run.logs or "").splitlines()[-200:]
    result["artifact_dir"] = run.artifact_dir
    version = db.get(ModelVersion, run.model_version_id) if run.model_version_id else None
    result["model_version"] = _version_payload(version, db) if version else None
    return result


@router.post("/training-runs/{run_id}/cancel")
def cancel_training_run(
    run_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    run = _get_run(db, run_id)
    if run.project_id:
        require_project_access(run.project_id, db, user, min_role="researcher")
    if run.state in TERMINAL_RUN_STATES:
        raise AppError("TRAINING_FINISHED", "训练已结束，无法取消", 409)
    run.cancel_requested = True
    record_audit(
        db,
        actor_id=user.id,
        action="training.cancel",
        project_id=run.project_id,
        resource_type="training_run",
        resource_id=run.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"id": run.id, "state": run.state, "cancel_requested": run.cancel_requested}


@router.delete("/training-runs/{run_id}")
def delete_training_run(
    run_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    run = _get_run(db, run_id)
    if run.project_id:
        require_project_access(run.project_id, db, user, min_role="researcher")
    if run.state == "running":
        raise AppError("TRAINING_RUNNING", "训练进行中，无法删除", 409)
    if (run.config_json or {}).get('dataset_revision_id'):raise AppError('TRAINING_TRACE_REQUIRED','版本化训练保留追溯记录，不能从旧接口删除',409)
    db.delete(run)
    record_audit(
        db,
        actor_id=user.id,
        action="training.delete",
        project_id=run.project_id,
        resource_type="training_run",
        resource_id=run_id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- C. 推理服务部署


@router.get("/deployments")
def list_deployments(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    deployments = list(db.scalars(select(Deployment).order_by(Deployment.created_at.desc())))
    version_ids = {d.model_version_id for d in deployments}
    versions = {
        v.id: v for v in db.scalars(select(ModelVersion).where(ModelVersion.id.in_(version_ids)))
    } if version_ids else {}
    model_ids = {v.model_id for v in versions.values()}
    models = {
        m.id: m for m in db.scalars(select(MLModel).where(MLModel.id.in_(model_ids)))
    } if model_ids else {}
    items = []
    for deployment in deployments:
        version = versions.get(deployment.model_version_id)
        model = models.get(version.model_id) if version else None
        if deployment.state == "healthy" and ((deployment.health_json or {}).get("schema_version") != 2 or not device_status(db,deployment.device)["available"]):
            deployment.health_json=check_deployment(db,deployment)
            deployment.last_health_at=utcnow()
            deployment.state="healthy" if deployment.health_json["healthy"] else "error"
        items.append(_deployment_payload(deployment, model, version))
    db.commit()
    return {"items": items}


@router.post("/deployments", status_code=201)
def create_deployment(
    payload: DeploymentCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    version = db.get(ModelVersion, payload.model_version_id)
    if not version:
        raise AppError("NOT_FOUND", "模型版本不存在", 404)
    if not version.weights_path or not Path(version.weights_path).exists():
        raise AppError("MODEL_WEIGHTS_MISSING", "模型权重文件不存在", 422)
    if (version.params_json or {}).get('dataset_revision_id'):
        from app.services.model_releases import resolve_release_version
        from app.models.lifecycle import ModelProfile
        profile=db.get(ModelProfile,version.model_id)
        if not user.is_superuser:raise AppError('FORBIDDEN','训练版本正式部署需要管理员审核',403)
        resolve_release_version(db,profile.kind,'production',version.id)
    active = db.scalar(
        select(Deployment).where(
            Deployment.model_version_id == version.id,
            Deployment.state.in_(ACTIVE_DEPLOYMENT_STATES),
        )
    )
    if active:
        raise AppError("DEPLOYMENT_EXISTS", "该模型版本已有生效中的部署", 409)

    model = db.get(MLModel, version.model_id)
    name = payload.name or f"{model.name if model else 'model'} {version.version}"
    # endpoint 依赖主键，先显式生成 id 再入库（endpoint 为非空列）
    deployment = Deployment(
        id=new_id(),
        model_version_id=version.id,
        name=name[:128],
        device=payload.device,
        state="starting",
    )
    deployment.endpoint = f"/api/v1/models/deployments/{deployment.id}/predict"
    db.add(deployment)
    db.flush()

    health = check_deployment(db, deployment)
    deployment.health_json = health
    deployment.last_health_at = utcnow()
    deployment.state = "healthy" if health.get("healthy") else "error"

    version.status = "deployed" if deployment.state == "healthy" else "ready"
    for other in db.scalars(
        select(ModelVersion).where(
            ModelVersion.model_id == version.model_id, ModelVersion.id != version.id
        )
    ):
        other.status = "ready"

    record_audit(
        db,
        actor_id=user.id,
        action="deployment.create",
        resource_type="deployment",
        resource_id=deployment.id,
        request_id=getattr(request.state, "request_id", None),
        detail={"model_version_id": version.id, "device": deployment.device, "state": deployment.state},
    )
    db.commit()
    return _deployment_payload(deployment, model, version)


@router.post("/deployments/{deployment_id}/health")
def refresh_deployment_health(
    deployment_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    deployment = _get_deployment(db, deployment_id)
    health = check_deployment(db, deployment)
    deployment.health_json = health
    deployment.last_health_at = utcnow()
    deployment.state = "healthy" if health.get("healthy") else "error"
    db.commit()
    version = db.get(ModelVersion, deployment.model_version_id)
    model = db.get(MLModel, version.model_id) if version else None
    return _deployment_payload(deployment, model, version)


@router.post("/deployments/{deployment_id}/stop")
def stop_deployment(
    deployment_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    deployment = _get_deployment(db, deployment_id)
    deployment.state = "stopped"
    version = db.get(ModelVersion, deployment.model_version_id)
    if version:
        version.status = "ready"
    record_audit(
        db,
        actor_id=user.id,
        action="deployment.stop",
        resource_type="deployment",
        resource_id=deployment.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    model = db.get(MLModel, version.model_id) if version else None
    return _deployment_payload(deployment, model, version)


@router.delete("/deployments/{deployment_id}")
def delete_deployment(
    deployment_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    deployment = _get_deployment(db, deployment_id)
    version = db.get(ModelVersion, deployment.model_version_id)
    if version:
        version.status = "ready"
    db.delete(deployment)
    record_audit(
        db,
        actor_id=user.id,
        action="deployment.delete",
        resource_type="deployment",
        resource_id=deployment_id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"ok": True}


async def _read_predict_images(request: Request) -> tuple[list[np.ndarray], list[dict]]:
    """支持 multipart 单文件（字段 file）与 JSON {"images": [base64...]}。"""
    content_type = request.headers.get("content-type", "")
    payloads: list[bytes] = []
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise AppError("INVALID_PARAMETER", "缺少文件字段 file", 422)
        payloads.append(await upload.read())
    else:
        try:
            body = await request.json()
        except Exception as exc:  # noqa: BLE001
            raise AppError("INVALID_PARAMETER", "请求体应为 multipart 文件或 JSON", 422) from exc
        images = body.get("images") if isinstance(body, dict) else None
        if not isinstance(images, list) or not images:
            raise AppError("INVALID_PARAMETER", "images 不能为空", 422)
        for item in images:
            if not isinstance(item, str):
                raise AppError("INVALID_PARAMETER", "images 元素应为 base64 字符串", 422)
            encoded = item.split(",", 1)[1] if item.startswith("data:") else item
            try:
                payloads.append(base64.b64decode(encoded, validate=True))
            except (binascii.Error, ValueError) as exc:
                raise AppError("INVALID_PARAMETER", "图片 base64 解码失败", 422) from exc
    if not payloads:
        raise AppError("INVALID_PARAMETER", "未提供图片", 422)
    if len(payloads) > MAX_PREDICT_IMAGES:
        raise AppError("INVALID_PARAMETER", f"单次最多 {MAX_PREDICT_IMAGES} 张图片", 422)

    arrays: list[np.ndarray] = []
    sizes: list[dict] = []
    for data in payloads:
        try:
            img = Image.open(io.BytesIO(data)).convert("RGB")
        except Exception as exc:  # noqa: BLE001
            raise AppError("INVALID_PARAMETER", "图片无法解析", 422) from exc
        sizes.append({"width": img.width, "height": img.height})
        arrays.append(np.asarray(img))
    return arrays, sizes


@router.post(
    "/deployments/{deployment_id}/predict",
    openapi_extra={
        "requestBody": {
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "properties": {"file": {"type": "string", "format": "binary"}},
                        "required": ["file"],
                    }
                },
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {
                            "images": {
                                "type": "array",
                                "items": {"type": "string", "format": "byte"},
                                "maxItems": MAX_PREDICT_IMAGES,
                            }
                        },
                        "required": ["images"],
                    }
                },
            }
        }
    },
)
async def predict(
    deployment_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    deployment = _get_deployment(db, deployment_id)
    if deployment.state != "healthy":
        raise AppError("DEPLOYMENT_NOT_READY", "部署尚未就绪，无法推理", 503)
    version = db.get(ModelVersion, deployment.model_version_id)
    if not version:
        raise AppError("NOT_FOUND", "模型版本不存在", 404)

    images, sizes = await _read_predict_images(request)
    bundle, labels, _info = load_bundle(version, deployment.device)
    started = time.monotonic()
    results = predict_images(bundle, labels, images)
    latency_ms = round((time.monotonic() - started) * 1000, 2)

    db.add(
        InferenceLog(
            deployment_id=deployment.id,
            request_id=str(uuid.uuid4()),
            input_json={"count": len(images), "sizes": sizes},
            output_json={"labels": labels, "results": results},
            latency_ms=latency_ms,
        )
    )
    db.commit()
    return {
        "deployment_id": deployment.id,
        "model_version_id": version.id,
        "labels": labels,
        "results": results,
        "latency_ms": latency_ms,
    }
