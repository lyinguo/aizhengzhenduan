"""One namespace shared by the dataset center and legacy import routes."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models.entities import Dataset


def checked_name(db: Session, name: str, current_id: str | None = None) -> str:
    name = name.strip()
    if not name:
        raise AppError("EMPTY_DATASET_NAME", "请填写数据集名称", 422)
    # Keep the check and the write in one transaction. Lock in primary-key
    # order on MySQL, reading only the catalog names, never the sample data.
    names = select(Dataset.id, Dataset.name).order_by(Dataset.id).with_for_update()
    key = name.lower()
    for dataset_id, existing in db.execute(names):
        if dataset_id != current_id and existing.strip().lower() == key:
            raise AppError("DATASET_NAME_EXISTS", "数据集名称已存在，请更换名称或在原数据集中保存新版本。", 409)
    return name
