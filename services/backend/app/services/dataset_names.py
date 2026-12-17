"""Dataset names are unique within a task, including archived and trashed rows."""
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models.entities import Dataset
from app.models.lifecycle import DatasetProfile

# Same fallback as profile_for() for datasets created by the legacy API.
LEGACY_KIND = "tissue_semantic"


def matching_dataset_id(db: Session, name: str, kind: str, current_id: str | None = None) -> str | None:
    # Keep the check and write in one transaction. Lock in primary-key order
    # on MySQL. Read only catalog metadata, never samples or manifests.
    names = (
        select(Dataset.id, Dataset.name)
        .outerjoin(DatasetProfile, DatasetProfile.dataset_id == Dataset.id)
        .where(func.coalesce(DatasetProfile.kind, LEGACY_KIND) == kind)
        .order_by(Dataset.id)
        .with_for_update()
    )
    key = name.strip().lower()
    for dataset_id, existing in db.execute(names):
        if dataset_id != current_id and existing.strip().lower() == key:
            return dataset_id
    return None


def checked_name(db: Session, name: str, current_id: str | None = None, *, kind: str = LEGACY_KIND) -> str:
    name = name.strip()
    if not name:
        raise AppError("EMPTY_DATASET_NAME", "请填写数据集名称", 422)
    if current_id is not None:
        # Both edit routes must use the stored task, regardless of request fields.
        kind = db.scalar(select(DatasetProfile.kind).where(DatasetProfile.dataset_id == current_id)) or LEGACY_KIND
    if matching_dataset_id(db, name, kind, current_id) is not None:
        raise AppError("DATASET_NAME_EXISTS", "当前任务下数据集名称已存在，请更换名称或在原数据集中保存新版本。", 409)
    return name
