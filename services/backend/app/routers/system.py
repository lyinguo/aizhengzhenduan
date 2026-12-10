"""系统能力与健康检查。"""
from __future__ import annotations

from datetime import timedelta
from typing import Annotated

import torch
from fastapi import APIRouter, Depends
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import AppError
from app.models.entities import Worker, utcnow
from app.services import model_zoo

settings = get_settings()
router = APIRouter(tags=["system"])

# worker 心跳有效期：超过该窗口视为离线
WORKER_HEARTBEAT_SECONDS = 60

try:  # worker 依赖分析/训练模块，导入失败时用常量兜底
    from app.worker import ANALYSIS_KINDS
except Exception:  # noqa: BLE001
    ANALYSIS_KINDS = {
        "tissue_mask": "组织前景估计",
        "tissue_semantic": "组织语义分割",
        "tumor_heatmap": "肿瘤分布热图",
        "nuclei_segmentation": "细胞核分割与分型",
        "patch_index": "图块嵌入索引",
        "similar_patches": "相似图块检索",
    }


@router.get("/capabilities")
def capabilities(db: Annotated[Session, Depends(get_db)]) -> dict:
    threshold = utcnow() - timedelta(seconds=WORKER_HEARTBEAT_SECONDS)
    rows = db.execute(
        select(Worker.device, func.count(Worker.id))
        .where(
            Worker.state == "ready",
            Worker.last_heartbeat_at.is_not(None),
            Worker.last_heartbeat_at >= threshold,
        )
        .group_by(Worker.device)
    ).all()
    workers = {device: count for device, count in rows}
    cuda_workers = workers.get("cuda", 0)
    return {
        "app": {"name": settings.app_name, "version": settings.app_version},
        "default_device": settings.analysis_default_device,
        "devices": [
            {"device": "cpu", "available": True, "workers": workers.get("cpu", 0)},
            {
                "device": "cuda",
                "available": bool(torch.cuda.is_available()) and cuda_workers > 0,
                "workers": cuda_workers,
            },
        ],
        "kinds": [{"kind": kind, "label": label} for kind, label in ANALYSIS_KINDS.items()],
        "models": model_zoo.model_status(),
        "report_service": {
            "engine": f"llm:{settings.report_llm_model}" if settings.report_llm_base_url and settings.report_llm_model else "rule-based-v1",
            "configured": bool(settings.report_llm_base_url and settings.report_llm_model),
            "local": settings.report_llm_local,
            "external_transmission": bool(settings.report_llm_base_url and settings.report_llm_model and not settings.report_llm_local),
            "retention_hours": settings.report_retention_hours,
        },
        "limits": {
            "max_upload_bytes": settings.max_upload_bytes,
            "upload_chunk_bytes": settings.upload_chunk_bytes,
            "max_slide_edge": settings.max_slide_edge,
            "dzi_tile_size": settings.dzi_tile_size,
        },
        "storage": {"data_root": str(settings.data_root)},
    }


@router.get("/health/live")
def health_live() -> dict:
    return {"status": "live"}


@router.get("/health/ready")
def health_ready(db: Annotated[Session, Depends(get_db)]) -> dict:
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001
        raise AppError("DB_UNAVAILABLE", f"数据库不可用：{exc}", 503) from exc
    return {"status": "ready", "database": True}
