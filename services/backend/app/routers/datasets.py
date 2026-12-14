"""数据集与样本管理：列表、创建、样本上传、合成采样、重新划分与导出清单。"""
from __future__ import annotations

import shutil
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_db
from app.core.deps import get_current_user, record_audit, require_project_access
from app.core.errors import AppError
from app.services.dataset_names import checked_name
from app.models.entities import Dataset, DatasetItem, Membership, Slide, User
from app.models.lifecycle import DatasetProfile
from app.services.synthetic import generate_slide, sample_patches

settings = get_settings()
router = APIRouter(prefix="/datasets", tags=["datasets"])

# 允许上传的图片后缀与对应的 media_type
IMAGE_MEDIA_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
}
# 合成采样固定参数：保证同参数可复现
SAMPLE_SLIDE_WIDTH = 3001
SAMPLE_SLIDE_HEIGHT = 2203
SAMPLE_SLIDE_MPP = 0.25
SAMPLE_SLIDE_SEED = 20261207


class DatasetCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = None
    task_type: str = Field(default="classification", max_length=32)
    project_id: str | None = None


class DatasetUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = None


class GenerateSampleRequest(BaseModel):
    per_class: int = Field(default=24, ge=1, le=500)
    patch_size: int = Field(default=256, ge=32, le=2048)
    slide_id: str | None = None


class SplitRequest(BaseModel):
    train: float = Field(ge=0, le=1)
    val: float = Field(ge=0, le=1)
    test: float = Field(ge=0, le=1)


def dataset_payload(dataset: Dataset) -> dict:
    return {
        "id": dataset.id,
        "project_id": dataset.project_id,
        "name": dataset.name,
        "description": dataset.description,
        "task_type": dataset.task_type,
        "labels": dataset.labels_json or [],
        "item_count": dataset.item_count,
        "split": dataset.split_json or {},
        "source": dataset.source,
        "state": dataset.state,
        "created_by": dataset.created_by,
        "created_at": dataset.created_at.isoformat() if dataset.created_at else None,
        "updated_at": dataset.updated_at.isoformat() if dataset.updated_at else None,
    }


def item_payload(item: DatasetItem) -> dict:
    return {
        "id": item.id,
        "dataset_id": item.dataset_id,
        "slide_id": item.slide_id,
        "label": item.label,
        "split": item.split,
        "patch_x": item.patch_x,
        "patch_y": item.patch_y,
        "patch_size": item.patch_size,
        "meta": item.meta_json or {},
        "created_at": item.created_at.isoformat() if item.created_at else None,
    }


def dataset_dir(dataset_id: str) -> Path:
    """数据集磁盘目录，严格限定为 datasets_path 下的一级子目录。"""
    root = settings.datasets_path.resolve()
    path = (root / dataset_id).resolve()
    if path.parent != root:
        raise AppError("INVALID_PARAMETER", "数据集目录非法", 422)
    return path


def _get_dataset(db: Session, dataset_id: str) -> Dataset:
    dataset = db.get(Dataset, dataset_id)
    if not dataset:
        raise AppError("NOT_FOUND", "数据集不存在", 404)
    return dataset


def _require_read(db: Session, user: User, dataset: Dataset) -> None:
    profile=db.get(DatasetProfile,dataset.id)
    if profile and (profile.source_info or {}).get("format_version")==2 and not user.is_superuser:
        raise AppError("FORBIDDEN","请使用管理员账号访问受管数据集",403)
    if dataset.project_id:
        require_project_access(dataset.project_id, db, user)


def _require_write(db: Session, user: User, dataset: Dataset) -> None:
    profile=db.get(DatasetProfile,dataset.id)
    if profile and (profile.source_info or {}).get("format_version")==2:
        raise AppError("MANAGED_DATASET","请通过数据集管理中心按对应任务规范操作",409)
    if dataset.project_id:
        require_project_access(dataset.project_id, db, user, min_role="researcher")


def _stats(db: Session, dataset_id: str) -> tuple[int, dict[str, int], dict[str, int]]:
    """聚合统计：样本总数、各标签样本数（按标签名排序）、各划分样本数。"""
    total = db.scalar(select(func.count(DatasetItem.id)).where(DatasetItem.dataset_id == dataset_id)) or 0
    label_counts = dict(
        db.execute(
            select(DatasetItem.label, func.count(DatasetItem.id))
            .where(DatasetItem.dataset_id == dataset_id)
            .group_by(DatasetItem.label)
            .order_by(DatasetItem.label)
        ).all()
    )
    splits = dict(
        db.execute(
            select(DatasetItem.split, func.count(DatasetItem.id))
            .where(DatasetItem.dataset_id == dataset_id)
            .group_by(DatasetItem.split)
        ).all()
    )
    return total, label_counts, splits


def _refresh_stats(db: Session, dataset: Dataset) -> None:
    """把聚合结果写回数据集字段（会话关闭了 autoflush，需先 flush）。"""
    db.flush()
    total, label_counts, splits = _stats(db, dataset.id)
    dataset.item_count = total
    dataset.labels_json = list(label_counts)
    dataset.split_json = splits


def _relative_path(image_path: str) -> str:
    """优先返回相对 datasets_path 的路径，便于复现。"""
    path = Path(image_path)
    try:
        return str(path.resolve().relative_to(settings.datasets_path.resolve()))
    except ValueError:
        return str(path)


@router.get("")
def list_datasets(
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    project_id: Annotated[str | None, Query()] = None,
    task_type: Annotated[str | None, Query()] = None,
    q: Annotated[str | None, Query()] = None,
) -> dict:
    stmt = select(Dataset)
    if project_id:
        require_project_access(project_id, db, user)
        stmt = stmt.where(Dataset.project_id == project_id)
    elif not user.is_superuser:
        # 非超管只能看到自己所属项目的数据集与无项目数据集
        member_project_ids = list(
            db.scalars(select(Membership.project_id).where(Membership.user_id == user.id))
        )
        stmt = stmt.where(
            or_(Dataset.project_id.in_(member_project_ids), Dataset.project_id.is_(None))
        )
    if not user.is_superuser:
        stmt=stmt.where(~Dataset.id.in_(select(DatasetProfile.dataset_id).where(
            DatasetProfile.source_info["format_version"].as_integer()==2)))
    if task_type:
        stmt = stmt.where(Dataset.task_type == task_type)
    if q:
        stmt = stmt.where(Dataset.name.like(f"%{q}%"))
    datasets = list(db.scalars(stmt.order_by(Dataset.created_at.desc())))
    items = []
    for dataset in datasets:
        payload = dataset_payload(dataset)
        total, label_counts, splits = _stats(db, dataset.id)
        payload["item_count"] = total
        payload["labels"] = list(label_counts)
        payload["split"] = splits
        items.append(payload)
    return {"items": items, "total": len(items)}


@router.post("", status_code=201)
def create_dataset(
    payload: DatasetCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    if payload.project_id:
        require_project_access(payload.project_id, db, user, min_role="researcher")
    dataset = Dataset(
        project_id=payload.project_id,
        name=checked_name(db, payload.name),
        description=payload.description,
        task_type=payload.task_type,
        labels_json=[],
        split_json={},
        created_by=user.id,
    )
    db.add(dataset)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action="dataset.create",
        project_id=dataset.project_id,
        resource_type="dataset",
        resource_id=dataset.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return dataset_payload(dataset)


@router.get("/{dataset_id}")
def get_dataset(
    dataset_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_read(db, user, dataset)
    total, label_counts, splits = _stats(db, dataset.id)
    payload = dataset_payload(dataset)
    payload["item_count"] = total
    payload["labels"] = list(label_counts)
    payload["label_counts"] = [{"label": label, "count": count} for label, count in label_counts.items()]
    payload["split"] = splits
    return payload


@router.patch("/{dataset_id}")
def update_dataset(
    dataset_id: str,
    payload: DatasetUpdate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_write(db, user, dataset)
    if payload.name is not None:
        dataset.name = checked_name(db, payload.name, dataset_id)
    if payload.description is not None:
        dataset.description = payload.description
    record_audit(
        db,
        actor_id=user.id,
        action="dataset.update",
        project_id=dataset.project_id,
        resource_type="dataset",
        resource_id=dataset.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return dataset_payload(dataset)


@router.delete("/{dataset_id}")
def delete_dataset(
    dataset_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_write(db, user, dataset)
    from app.models.lifecycle import DatasetRevision
    from app.models.entities import TrainingRun
    if db.scalar(select(DatasetRevision.id).where(DatasetRevision.dataset_id==dataset_id).limit(1)) or db.scalar(select(TrainingRun.id).where(TrainingRun.dataset_id==dataset_id).limit(1)):
        raise AppError('DATASET_IN_USE','已有不可变版本或训练引用，请归档而不要删除',409)
    db.execute(delete(DatasetItem).where(DatasetItem.dataset_id == dataset.id))
    db.delete(dataset)
    record_audit(
        db,
        actor_id=user.id,
        action="dataset.delete",
        project_id=dataset.project_id,
        resource_type="dataset",
        resource_id=dataset.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    # 提交成功后再清理磁盘，且只删 datasets_path/{dataset_id} 目录
    path = dataset_dir(dataset.id)
    if path.is_dir():
        shutil.rmtree(path, ignore_errors=True)
    return {"ok": True}


@router.get("/{dataset_id}/items")
def list_items(
    dataset_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    split: Annotated[str | None, Query()] = None,
    label: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_read(db, user, dataset)
    stmt = select(DatasetItem).where(DatasetItem.dataset_id == dataset.id)
    if split:
        stmt = stmt.where(DatasetItem.split == split)
    if label:
        stmt = stmt.where(DatasetItem.label == label)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(
        db.scalars(
            stmt.order_by(DatasetItem.created_at, DatasetItem.id).offset(offset).limit(limit)
        )
    )
    return {
        "items": [item_payload(item) for item in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@router.post("/{dataset_id}/items", status_code=201)
def upload_items(
    dataset_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    label: Annotated[str, Form(min_length=1, max_length=64)],
    split: Annotated[str, Form(pattern="^(train|val|test)$")] = "train",
    files: Annotated[list[UploadFile] | None, File()] = None,
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_write(db, user, dataset)
    uploads = [f for f in (files or []) if f.filename]
    # 先整体校验后缀，避免中途失败留下孤儿文件
    for upload in uploads:
        suffix = Path(upload.filename or "").suffix.lower()
        if suffix not in IMAGE_MEDIA_TYPES:
            raise AppError("UNSUPPORTED_MEDIA_TYPE", f"不支持的图片类型：{suffix or '未知'}", 415)
    created: list[DatasetItem] = []
    if uploads:
        out_dir = dataset_dir(dataset.id) / "uploads"
        out_dir.mkdir(parents=True, exist_ok=True)
        for upload in uploads:
            suffix = Path(upload.filename or "").suffix.lower()
            target = out_dir / f"{uuid.uuid4().hex}{suffix}"
            with open(target, "wb") as out:
                shutil.copyfileobj(upload.file, out)
            item = DatasetItem(
                dataset_id=dataset.id,
                label=label,
                split=split,
                image_path=str(target),
                meta_json={"source": "upload", "filename": upload.filename},
            )
            db.add(item)
            created.append(item)
        _refresh_stats(db, dataset)
        record_audit(
            db,
            actor_id=user.id,
            action="dataset.items.upload",
            project_id=dataset.project_id,
            resource_type="dataset",
            resource_id=dataset.id,
            detail={"label": label, "split": split, "count": len(created)},
            request_id=getattr(request.state, "request_id", None),
        )
        db.commit()
    return {
        "items": [item_payload(item) for item in created],
        "created": len(created),
        "item_count": dataset.item_count,
        "labels": dataset.labels_json or [],
        "split": dataset.split_json or {},
    }


@router.delete("/{dataset_id}/items/{item_id}")
def delete_item(
    dataset_id: str,
    item_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_write(db, user, dataset)
    item = db.get(DatasetItem, item_id)
    if not item or item.dataset_id != dataset.id:
        raise AppError("NOT_FOUND", "样本不存在", 404)
    db.delete(item)
    _refresh_stats(db, dataset)
    record_audit(
        db,
        actor_id=user.id,
        action="dataset.item.delete",
        project_id=dataset.project_id,
        resource_type="dataset_item",
        resource_id=item_id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {
        "ok": True,
        "item_count": dataset.item_count,
        "labels": dataset.labels_json or [],
        "split": dataset.split_json or {},
    }


@router.get("/{dataset_id}/items/{item_id}/image")
def item_image(
    dataset_id: str,
    item_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> Response:
    dataset = _get_dataset(db, dataset_id)
    _require_read(db, user, dataset)
    item = db.get(DatasetItem, item_id)
    if not item or item.dataset_id != dataset.id:
        raise AppError("NOT_FOUND", "样本不存在", 404)
    path = Path(item.image_path)
    if not path.is_file():
        raise AppError("NOT_FOUND", "样本图片不存在", 404)
    media_type = IMAGE_MEDIA_TYPES.get(path.suffix.lower(), "image/png")
    return Response(
        content=path.read_bytes(),
        media_type=media_type,
        headers={"Cache-Control": "private, no-store"},
    )


@router.post("/{dataset_id}/generate-sample")
def generate_sample(
    dataset_id: str,
    payload: GenerateSampleRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    """生成合成切片并按类别采样图块，写入样本表（同步执行，可能耗时数十秒）。"""
    dataset = _get_dataset(db, dataset_id)
    _require_write(db, user, dataset)
    if payload.slide_id:
        # 校验所选切片可读；采样仍使用新建的合成切片以获得真值标签
        slide = db.get(Slide, payload.slide_id)
        if not slide:
            raise AppError("NOT_FOUND", "切片不存在", 404)
        require_project_access(slide.project_id, db, user)
        if slide.state != "ready" or not (slide.source_path and Path(slide.source_path).is_file()):
            raise AppError("SLIDE_NOT_READY", "切片不可读取", 409)

    root = dataset_dir(dataset.id)
    synthetic = generate_slide(
        root / "source_slide.tif",
        width=SAMPLE_SLIDE_WIDTH,
        height=SAMPLE_SLIDE_HEIGHT,
        mpp=SAMPLE_SLIDE_MPP,
        seed=SAMPLE_SLIDE_SEED,
    )
    samples = sample_patches(
        synthetic,
        root / "patches",
        patch_size=payload.patch_size,
        per_class=payload.per_class,
    )
    meta = {
        "source": "synthetic",
        "slide_width": synthetic.width,
        "slide_height": synthetic.height,
        "mpp": synthetic.mpp,
    }
    for sample in samples:
        db.add(
            DatasetItem(
                dataset_id=dataset.id,
                slide_id=payload.slide_id,
                label=sample["label"],
                split=sample.get("split", "train"),
                image_path=sample["image_path"],
                patch_x=sample["patch_x"],
                patch_y=sample["patch_y"],
                patch_size=sample["patch_size"],
                meta_json=dict(meta),
            )
        )
    dataset.source = "sample"
    _refresh_stats(db, dataset)
    record_audit(
        db,
        actor_id=user.id,
        action="dataset.generate_sample",
        project_id=dataset.project_id,
        resource_type="dataset",
        resource_id=dataset.id,
        detail={"per_class": payload.per_class, "patch_size": payload.patch_size, "created": len(samples)},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"created": len(samples), "dataset": dataset_payload(dataset)}


@router.post("/{dataset_id}/split")
def resplit_dataset(
    dataset_id: str,
    payload: SplitRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_write(db, user, dataset)
    if abs(payload.train + payload.val + payload.test - 1.0) > 1e-6:
        raise AppError("INVALID_PARAMETER", "train/val/test 比例之和必须为 1", 422)
    items = list(
        db.scalars(
            select(DatasetItem)
            .where(DatasetItem.dataset_id == dataset.id)
            .order_by(DatasetItem.created_at, DatasetItem.id)
        )
    )
    n_train = int(len(items) * payload.train)
    n_val = int(len(items) * payload.val)
    for index, item in enumerate(items):
        item.split = "train" if index < n_train else ("val" if index < n_train + n_val else "test")
    _refresh_stats(db, dataset)
    record_audit(
        db,
        actor_id=user.id,
        action="dataset.split",
        project_id=dataset.project_id,
        resource_type="dataset",
        resource_id=dataset.id,
        detail={"train": payload.train, "val": payload.val, "test": payload.test},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"item_count": dataset.item_count, "split": dataset.split_json or {}}


@router.get("/{dataset_id}/export")
def export_dataset(
    dataset_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    dataset = _get_dataset(db, dataset_id)
    _require_read(db, user, dataset)
    items = list(
        db.scalars(
            select(DatasetItem)
            .where(DatasetItem.dataset_id == dataset.id)
            .order_by(DatasetItem.created_at, DatasetItem.id)
        )
    )
    return {
        "dataset": dataset_payload(dataset),
        "root": str(dataset_dir(dataset.id)),
        "items": [
            {
                "id": item.id,
                "label": item.label,
                "split": item.split,
                "path": _relative_path(item.image_path),
                "patch": {"x": item.patch_x, "y": item.patch_y, "size": item.patch_size},
                "meta": item.meta_json or {},
            }
            for item in items
        ],
    }
