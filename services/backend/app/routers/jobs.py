"""分析任务：提交、查询、取消、重试、结果与导出。"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import uuid
import zipfile
import time
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_db
from app.core.deps import get_current_user, record_audit, require_project_access
from app.core.errors import AppError
from app.models.entities import (
    Annotation,
    IdempotencyKey,
    Job,
    Slide,
    User,
    Worker,
    utcnow,
)
from app.services.classifier_provenance import active_classifier_training_data, DEMO_WARNING
from app.services.execution_devices import device_status
from app.services.analysis_devices import choose_device, gpu_routes
from app.services import tiles
from app.services.interpretation import generate, slide_context
from app.services.model_editions import version_identities
from app.services.jobview import job_brief, job_result, read_vector
from app.services.slide_io import dzi_max_level
from app.services.slide_io import get_reader
from app.services.scoped_results import normalize_scope, scoped_summaries
from app.services.analysis import virtual_stain, lung, shg, fine_tissue, hovernext
from app.services.wsi_storage import WAITING, capacity, public_status

settings = get_settings()
router = APIRouter(prefix="/projects/{project_id}", tags=["jobs"])

KIND_LABELS = {
    "tissue_mask": "组织前景估计",
    "tissue_semantic": "组织语义分割",
    "tumor_heatmap": "肿瘤分布热图",
    "nuclei_segmentation": "细胞核分割与分型",
    "patch_index": "图块嵌入索引",
    "similar_patches": "相似图块检索",
    "virtual_her2": "H&E→HER2 虚拟染色（研究预测）",
    "lung_segmentation": "肺腺癌区域分割（研究基线）",
    "virtual_shg": "H&E→SHG 虚拟染色（研究预测）",
    "fine_tissue": "九类结直肠组织分类",
}
NEEDS_CLASSIFIER = {"tissue_semantic", "tumor_heatmap"}
ROI_KINDS = {"tissue_mask", "tissue_semantic", "tumor_heatmap", "nuclei_segmentation", "similar_patches", "virtual_her2", "lung_segmentation", "virtual_shg", "fine_tissue"}


class JobCreate(BaseModel):
    kind: str
    reuse_existing: bool = False
    scope: dict = Field(default_factory=lambda: {"type": "whole_slide"})
    device: str | None = Field(default=None, pattern="^(auto|cpu|cuda)$")
    params: dict = Field(default_factory=dict)
    model_version_id: str | None = None


class InterpretRequest(BaseModel):
    job_ids: list[str] = Field(default_factory=list, max_length=64)
    scope: dict | None = None


def _device_available(db: Session, device: str) -> bool:
    return device_status(db, device)["available"]


def _resolve_scope(db: Session, slide: Slide, scope: dict) -> dict:
    scope_type = scope.get("type", "whole_slide")
    if scope_type == "whole_slide":
        return {"type": "whole_slide"}
    if scope_type == "roi":
        annotation_id = scope.get("annotation_id")
        annotation = db.get(Annotation, annotation_id) if annotation_id else None
        if not annotation or annotation.slide_id != slide.id or annotation.deleted_at is not None:
            raise AppError("NOT_FOUND", "ROI 不存在", 404)
        if annotation.type not in {"rectangle", "polygon"}:
            raise AppError("INVALID_PARAMETER", "测量折线不能作为分析范围", 422)
        return {
            "type": "roi",
            "annotation_id": annotation.id,
            "revision": annotation.revision,
            "geometry": annotation.geometry_json,
            "roi_type": annotation.type,
            "label": annotation.label,
        }
    if scope_type == "rect":
        geometry = scope.get("geometry") or {}
        keys = {"min_x", "min_y", "max_x", "max_y"}
        if not keys <= set(geometry):
            raise AppError("INVALID_PARAMETER", "rect 范围需要 min_x/min_y/max_x/max_y", 422)
        x0, y0 = float(geometry["min_x"]), float(geometry["min_y"])
        x1, y1 = float(geometry["max_x"]), float(geometry["max_y"])
        if (not all(map(math.isfinite, (x0, y0, x1, y1))) or x1 <= x0 or y1 <= y0
                or x0 < 0 or y0 < 0 or x1 > slide.width0 or y1 > slide.height0):
            raise AppError("INVALID_PARAMETER", "rect 范围非法", 422)
        return {"type": "rect", "geometry": {k: float(geometry[k]) for k in keys}, "roi_type": "rectangle"}
    raise AppError("INVALID_PARAMETER", f"不支持的范围类型：{scope_type}", 422)


def _roi_pixel_area(scope: dict) -> int:
    if scope.get("type") == "whole_slide":
        return 0
    geometry = scope.get("geometry") or {}
    if "min_x" in geometry:
        return int((geometry["max_x"] - geometry["min_x"]) * (geometry["max_y"] - geometry["min_y"]))
    points = geometry.get("points") or []
    if len(points) < 3:
        return 0
    area = 0.0
    for i in range(len(points)):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % len(points)]
        area += x1 * y2 - x2 * y1
    return int(abs(area) / 2)


def _can_manage(job: Job, role: str, user: User) -> bool:
    return role == "admin" or (role == "researcher" and job.created_by == user.id)


def _uses_retired_overview(job: Job) -> bool:
    inputs = job.input_json or {}
    return ((inputs.get("params") or {}).get("partition_mode") == "overview-v1"
            or (inputs.get("streaming_plan") or {}).get("mode") == "overview-v1")


def _project_brief(job: Job, role: str, user: User) -> dict:
    return {**job_brief(job), "can_manage": _can_manage(job, role, user)}


@router.get("/jobs")
def list_jobs(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    kind: Annotated[str | None, Query()] = None,
    state: Annotated[str | None, Query()] = None,
    slide_id: Annotated[str | None, Query()] = None,
    active_only: Annotated[bool, Query()] = False,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    _, role = require_project_access(project_id, db, user)
    stmt = select(Job).where(Job.project_id == project_id)
    if kind:
        stmt = stmt.where(Job.kind == kind)
    if state:
        stmt = stmt.where(Job.state == state)
    if active_only:
        stmt = stmt.where(Job.state.in_([WAITING, 'queued', 'running', 'cancel_requested']))
    if slide_id:
        stmt = stmt.where(Job.slide_id == slide_id)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    jobs = list(db.scalars(stmt.order_by(Job.created_at.desc()).offset(offset).limit(limit)))
    identities = version_identities(db, (job.model_version_id for job in jobs))
    return {
        "items": [{**_project_brief(job, role, user), "model_identity": identities.get(job.model_version_id), "kind_label": KIND_LABELS.get(job.kind, job.kind)} for job in jobs],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@router.post("/slides/{slide_id}/jobs", status_code=202)
def create_job(
    project_id: str,
    slide_id: str,
    payload: JobCreate,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    slide = db.get(Slide, slide_id)
    if not slide or slide.project_id != project_id:
        raise AppError("NOT_FOUND", "切片不存在", 404)
    if slide.state != "ready":
        raise AppError("SLIDE_NOT_READY", "切片尚未就绪或已归档", 409)
    if payload.kind not in KIND_LABELS:
        raise AppError("INVALID_PARAMETER", f"不支持的任务类型：{payload.kind}", 422)

    from app.services.model_releases import resolve_release_version,SUPPORTED
    environment=payload.params.get('model_environment','production')
    if environment not in {'portal_demo','production'}:raise AppError('INVALID_ENVIRONMENT','模型环境无效',422)
    release_info=None
    if payload.kind in SUPPORTED or payload.model_version_id:
        # Explicit legacy models remain usable; versioned training must pass release review.
        from app.models.entities import ModelVersion
        requested=db.get(ModelVersion,payload.model_version_id) if payload.model_version_id else None
        version_id,release_info=resolve_release_version(db,payload.kind,environment,payload.model_version_id)
        if not payload.model_version_id:payload.model_version_id=version_id

    scope = _resolve_scope(db, slide, payload.scope)
    from app.services.analysis.semantic_grid import SAMPLED
    from app.services.analysis.overview import DIRECT, DIRECT_KINDS
    direct = (payload.kind in DIRECT_KINDS and "partition_count" in payload.params
              and payload.params.get("partition_mode", DIRECT) == DIRECT
              and not payload.params.get("nuclei_adaptive"))
    sampled = payload.kind in NEEDS_CLASSIFIER and payload.params.get("partition_mode") == SAMPLED
    if "partition_mode" in payload.params and ((not sampled and not direct) or "partition_count" not in payload.params
            or payload.params.get("nuclei_adaptive") or payload.params.get("lung_adaptive")):
        raise AppError("INVALID_PARAMETER", "分片模式不可用，请刷新页面后重新选择识别方式", 422)
    adaptive_nuclei = payload.params.pop("nuclei_adaptive", False)
    if type(adaptive_nuclei) is not bool or (adaptive_nuclei and (
            payload.kind != "nuclei_segmentation" or "partition_count" not in payload.params)):
        raise AppError("INVALID_PARAMETER", "细胞核特征下采样仅适用于自定义整片分片", 422)
    from app.services.wsi_streaming import lung_options, shg_scale, direct_shg_plan
    payload.params.pop("shg_direct", None)
    shg_count = None
    scale = shg_scale(payload.kind, settings.wsi_streaming_enabled and scope["type"] == "whole_slide", payload.params)
    if "partition_count" in payload.params:
        stream_kinds = {"virtual_shg", "virtual_her2", "nuclei_segmentation", "fine_tissue", "lung_segmentation"}
        if ((payload.kind not in NEEDS_CLASSIFIER and
             (payload.kind not in stream_kinds or not settings.wsi_streaming_enabled))
                or scope["type"] != "whole_slide"
                or "patch_size" in payload.params or "max_cells" in payload.params):
            raise AppError("INVALID_PARAMETER", "仅支持整片识别时设置分片数量，不能同时更改分类尺度", 422)
        if type(payload.params["partition_count"]) is not int or payload.params["partition_count"] < 1:
            raise AppError("INVALID_PARAMETER", "分片数量须为正整数", 422)
        if direct:
            payload.params["partition_mode"] = DIRECT
            if payload.params["partition_count"] > min(slide.width0*slide.height0,65536) and payload.kind != "virtual_her2":
                raise AppError("INVALID_PARAMETER", "分片数超过可用范围", 422)
        if payload.kind == "virtual_shg":
            shg_count = payload.params["partition_count"]
            scale = direct_shg_plan(slide.width0,slide.height0,shg_count,payload.params.get("shg_downsample"))["downsample"]
            payload.params["shg_direct"] = True
            if scale > 1:
                payload.params["shg_downsample"] = scale
    if scale == 1:
        payload.params.pop("shg_downsample", None)
    lung_params = lung_options(payload.kind, settings.wsi_streaming_enabled and scope["type"] == "whole_slide", payload.params)
    for key in ("lung_tile_size", "lung_adaptive"):
        payload.params.pop(key, None)
    payload.params.update(lung_params)
    # Round outwards exactly as the worker does. Keep the original slide geometry
    # in the request, but budget and schedule only the requested rectangle.
    rect = scope.get("roi_type") == "rectangle"
    width, height = slide.width0, slide.height0
    if rect:
        from app.services.analysis.base import roi_bounds
        x0, y0, x1, y1 = roi_bounds({"type":"rectangle","geometry":scope["geometry"]}, width, height)
        width, height = x1-x0, y1-y0
        if min(width, height) <= 0:
            raise AppError("INVALID_SCOPE", "选区无效，请重新框选", 422)
    streaming_plan=None
    admission_state='queued'
    storage_snapshot=None
    if payload.kind in {"virtual_her2", "lung_segmentation", "virtual_shg", "fine_tissue"}:
        provider = {"virtual_her2": virtual_stain, "lung_segmentation": lung, "virtual_shg": shg, "fine_tissue": fine_tissue}[payload.kind]
        if not provider.available():
            raise AppError("MODEL_UNAVAILABLE", "尚未启用对应研究模型或缺少已校验的真实权重", 503)
        if scope.get("roi_type") == "polygon":
            raise AppError("INVALID_SCOPE", "该模型目前支持整图与矩形 ROI", 422)
        maximum = {"virtual_her2": settings.virtual_stain_max_pixels,
                   "lung_segmentation": settings.lung_max_pixels, "virtual_shg": settings.shg_max_pixels,
                   "fine_tissue": settings.fine_tissue_max_pixels}[payload.kind]
        requested = width * height
        whole_stream = not rect and (scale > 1 or 'partition_count' in payload.params or lung_params
                                     or payload.kind=='fine_tissue' or payload.params.get('whole_slide_streaming') is True)
        if settings.wsi_streaming_enabled and (whole_stream or requested > maximum):
            from app.services.wsi_streaming import plan
            from app.services.wsi_storage import lock_storage
            try:patch=fine_tissue.patch_size(slide.mpp_x,slide.mpp_y)[0] if payload.kind=='fine_tissue' else None
            except RuntimeError as exc:raise AppError('INVALID_CALIBRATION',str(exc),422) from exc
            lock_storage(db)
            streaming_plan=plan(payload.kind,width,height,patch_size=patch,lung_params=lung_params,shg_downsample=scale,shg_count=shg_count)
        elif requested > maximum:
            raise AppError("SCOPE_TOO_LARGE", f"模型分析区域 {requested:,} 像素，超过单次上限 {maximum:,} 像素；请缩小 ROI。没有启动新任务，也没有截取部分区域代替分析。", 422,
                           {"requested_pixels": requested, "max_region_pixels": maximum})
    if (payload.kind == "nuclei_segmentation" and (scope["type"] == "whole_slide" or rect)
            and settings.wsi_streaming_enabled and settings.research_models_enabled
            and settings.hovernext_base_url and settings.hovernext_profile in hovernext.CONTRACTS):
        from app.services.wsi_streaming import plan
        from app.services.wsi_storage import lock_storage
        tiled = not rect
        if rect:
            try:
                hovernext.validate_region(width, height, slide.mpp_x, slide.mpp_y, settings.hovernext_profile, settings.hovernext_max_pixels)
            except ValueError:
                tiled = True
        if tiled:
            lock_storage(db)
            streaming_plan = plan(payload.kind, width, height)
    if "partition_count" in payload.params and payload.kind not in NEEDS_CLASSIFIER:
        if not streaming_plan:
            raise AppError("INVALID_PARAMETER", "当前模型未启用整片分块识别", 422)
        from app.services.analysis import partition_grid
        if payload.kind == 'fine_tissue':
            cell = streaming_plan['patch_size']
            step = cell * streaming_plan['block_cells']
        else:
            if payload.kind == 'nuclei_segmentation':
                try:
                    step, _ = partition_grid.nucleus_geometry(slide.mpp_x, slide.mpp_y,
                        settings.hovernext_profile, settings.hovernext_max_pixels)
                except ValueError as exc:
                    raise AppError("INVALID_CALIBRATION", str(exc), 422) from exc
            else:
                step = streaming_plan['chunk_size']
            cell = partition_grid.unit(payload.kind, step)
        recommended, maximum = partition_grid.limits(streaming_plan['width'], streaming_plan['height'], step, cell)
        if adaptive_nuclei:
            if payload.params["partition_count"] >= recommended:
                raise AppError("INVALID_PARAMETER", "当前分片无需下采样，请使用原尺度", 422)
            payload.params["nuclei_adaptive"] = True
            streaming_plan.update(feature_downsample=2, feature_mode="hovernext-deep-v1")
        if payload.params["partition_count"] > maximum:
            raise AppError("INVALID_PARAMETER", f"当前图片最多可分为 {maximum} 片", 422)
        if direct and payload.kind == "virtual_her2":
            from app.services.wsi_streaming import direct_stain_plan
            streaming_plan = direct_stain_plan(payload.kind,width,height,payload.params["partition_count"])
        if direct and payload.kind == "nuclei_segmentation":
            n = payload.params["partition_count"]
            # One compressed vector block per 224px retained center, plus index and scratch.
            streaming_plan.update(inference_mode=DIRECT, partition_count=n, chunks=n,
                                  estimated_disk_bytes=128*1024**2+n*256*1024)
        if payload.params["partition_count"] == recommended and shg_count is None and not direct:
            payload.params.pop("partition_count")
    device = choose_device(payload.kind, bool(streaming_plan))
    input_json = {
        "scope": scope,
        "roi": None if scope.get("type") == "whole_slide" else {
            "type": scope.get("roi_type", "rectangle"),
            "geometry": scope.get("geometry"),
        },
        "params": payload.params,
        "slide": {
            "id": slide.id,
            "sha256": slide.source_sha256,
            "width": slide.width0,
            "height": slide.height0,
        },
        "app_version": settings.app_version,
        "model_release":release_info,
        "streaming_plan":streaming_plan,
    }
    if (slide.source_path or "").endswith(".gdc.json"):
        input_json["slide"]["provenance"] = get_reader(slide.source_path).metadata().extra
    elif Path(slide.source_path or '').name=='source-rgb.tiff':
        provenance=Path(slide.source_path).parent/'raster-source.json'
        if provenance.is_file():
            info=json.loads(provenance.read_text(encoding='utf-8'))
            if info.get('analysis_sha256')==slide.source_sha256:input_json['slide']['provenance']=info

    if payload.kind in NEEDS_CLASSIFIER and not payload.model_version_id:
        from app.services.inference import active_deployment

        # The default classifier is a versioned set of weights. A remote
        # GPU worker loads the same weights as the configured CPU deployment.
        deployment = active_deployment(db,device="cpu") if device=="cuda" else None
        deployment = deployment or active_deployment(db,device=device)
        if deployment is None:
            raise AppError("MODEL_NOT_DEPLOYED", "尚无已部署的分类模型，请先在模型管理中部署", 503)
        payload.model_version_id=deployment.model_version_id

    if "partition_count" in payload.params and payload.kind in NEEDS_CLASSIFIER:
        from app.services.analysis.semantic_grid import choose_downsample, dimensions, limits
        version = db.get(ModelVersion, payload.model_version_id)
        if not version:
            raise AppError("MODEL_NOT_DEPLOYED", "分类模型版本不可用", 422)
        ds = choose_downsample(slide.width0, slide.height0, patch_size=(version.params_json or {}).get("patch_size_level0"))
        recommended, maximum = limits(*dimensions(slide.width0, slide.height0, ds))
        count = payload.params["partition_count"]
        if count > maximum:
            raise AppError("INVALID_PARAMETER", f"当前图片最多可分为 {maximum} 片", 422)
        if sampled and count >= recommended:
            raise AppError("INVALID_PARAMETER", "多点采样仅用于少于推荐片数的整片分析", 422)
        if count == recommended and not direct:
            # Preserve old request hashes and the default block layout.
            payload.params.pop("partition_count")

    if payload.kind == "nuclei_segmentation" and not streaming_plan:
        area = _roi_pixel_area(scope) or slide.width0 * slide.height0
        if settings.research_models_enabled and settings.hovernext_base_url:
            if scope.get("roi_type") == "polygon":
                raise AppError("INVALID_SCOPE", "细胞研究模型目前支持整图与矩形 ROI", 422)
            geom = scope.get("geometry") or {}
            width = math.ceil(geom["max_x"]) - math.floor(geom["min_x"]) if "min_x" in geom else slide.width0
            height = math.ceil(geom["max_y"]) - math.floor(geom["min_y"]) if "min_y" in geom else slide.height0
            try:
                hovernext.validate_region(width, height, slide.mpp_x, slide.mpp_y, settings.hovernext_profile, settings.hovernext_max_pixels)
            except ValueError as exc:
                raise AppError("SCOPE_TOO_LARGE", str(exc), 422) from exc
        elif area > 4_000_000:
            raise AppError("SCOPE_TOO_LARGE", "细胞核分割请选择不超过 400 万像素的区域", 422)

    if payload.kind == "tissue_mask":
        zmax = dzi_max_level(slide.width0, slide.height0)
        a = max(0, zmax - 4)
        ds = 2 ** (zmax - a)
        cells = int(slide.width0 / ds + 1) * int(slide.height0 / ds + 1)
        if cells > settings.max_analysis_cells:
            raise AppError("SCOPE_TOO_LARGE", "分析网格过大，请选择较小的区域", 422)

    if payload.kind == "similar_patches" and not payload.params.get("index_job_id"):
        latest = db.scalar(
            select(Job)
            .where(Job.slide_id == slide.id, Job.kind == "patch_index", Job.state == "succeeded")
            .order_by(Job.created_at.desc())
            .limit(1)
        )
        if latest is None:
            raise AppError("INDEX_NOT_FOUND", "请先构建图块嵌入索引", 409)
        input_json["index_job_id"] = latest.id

    # Retrying the same auto request must not conflict when worker health changes.
    def request_digest(params):
        request = {"kind": payload.kind, "input": params, "device": payload.device or "auto"}
        return hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest()

    request_hash = request_digest(input_json)
    if idempotency_key:
        existing = db.scalar(
            select(IdempotencyKey).where(
                IdempotencyKey.user_id == user.id,
                IdempotencyKey.project_id == project_id,
                IdempotencyKey.operation == f"job.create:{slide_id}",
                IdempotencyKey.key == idempotency_key,
            ).with_for_update()
        )
        if existing:
            valid_hashes = {request_hash}
            if not rect and streaming_plan and payload.kind in {"virtual_shg", "virtual_her2"}:
                # An idempotent repeat across the writer upgrade has the same
                # request except for the old two-copy reservation.
                from app.services.wsi_streaming import stain_budget
                old = stain_budget(payload.kind, slide.width0, slide.height0, streaming_plan['chunk_size'], legacy=True)
                previous = {**input_json, "streaming_plan": {**streaming_plan, "estimated_disk_bytes": old}}
                valid_hashes.add(request_digest(previous))
            if existing.request_hash not in valid_hashes:
                raise AppError("IDEMPOTENCY_CONFLICT", "同一幂等键的请求内容不一致", 409)
            job = db.get(Job, existing.resource_id)
            if job:
                return {**_brief_with_storage(db, job, user, role), "idempotent": True}

    # Pin any source selected for reuse until the dependent job is committed.
    if payload.reuse_existing and not idempotency_key:
        from app.services.analysis_reuse import reusable_job
        saved = reusable_job(db, project_id, slide_id, payload.kind, payload.model_version_id, input_json)
        if saved and _published_lock(db, saved.id):
            return {**_project_brief(saved, role, user), "kind_label": KIND_LABELS.get(saved.kind, saved.kind), "reused": True}

        if rect and settings.wsi_streaming_enabled and payload.kind in {"virtual_shg", "virtual_her2"}:
            source = reusable_job(db, project_id, slide_id, payload.kind, payload.model_version_id, input_json, covering=True)
            if source and _published_lock(db, source.id):
                from app.services.wsi_streaming import plan
                input_json["stain_source_id"] = source.id
                streaming_plan = input_json["streaming_plan"] = plan(payload.kind, width, height)

    if streaming_plan:
        # A repeated accepted request returns its existing job even if free space
        # has since fallen. Only new jobs need another admission decision.
        from app.services.wsi_streaming import preflight
        checked=preflight(db,settings,payload.kind,width,height,device,
                          patch_size=streaming_plan.get('patch_size'),allow_wait=True,lung_params=lung_params,
                          overview=streaming_plan if direct else None, shg_downsample=scale,shg_count=shg_count)
        admission_state=checked.pop('_admission_state')
        storage_snapshot=checked.pop('_capacity')
    job = Job(
        project_id=project_id,
        slide_id=slide.id,
        created_by=user.id,
        kind=payload.kind,
        algorithm_version="1.0.0",
        model_version_id=payload.model_version_id,
        input_json=input_json,
        requested_device=device,
        state=admission_state,
        phase=admission_state,
    )
    db.add(job)
    db.flush()
    if idempotency_key:
        db.add(
            IdempotencyKey(
                user_id=user.id,
                project_id=project_id,
                operation=f"job.create:{slide_id}",
                key=idempotency_key,
                request_hash=request_hash,
                resource_id=job.id,
            )
        )
    record_audit(
        db,
        actor_id=user.id,
        action="job.create",
        project_id=project_id,
        resource_type="job",
        resource_id=job.id,
        detail={"kind": job.kind, "device": device},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {**_project_brief(job, role, user), "kind_label": KIND_LABELS.get(job.kind, job.kind),
            **({'storage_status':public_status(storage_snapshot,project_id,user.is_superuser)} if job.state==WAITING else {})}


def _published_lock(db, job_id):
    return db.scalar(select(Job.id).where(Job.id == job_id, Job.state == "succeeded")
                     .with_for_update(read=True))


def _get_job(db: Session, project_id: str, job_id: str) -> Job:
    job = db.get(Job, job_id, with_for_update={"read": True}, populate_existing=True)
    if not job or job.project_id != project_id:
        raise AppError("NOT_FOUND", "任务不存在", 404)
    return job


def _brief_with_storage(db, job, user, role):
    result=_project_brief(job, role, user)
    plan=(job.input_json or {}).get('streaming_plan')
    if job.state==WAITING and plan:
        result['storage_status']=public_status(capacity(db,settings,plan,exclude_job=job.id),job.project_id,user.is_superuser)
    return result


@router.get("/jobs/{job_id}")
def get_job(
    project_id: str,
    job_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    _, role = require_project_access(project_id, db, user)
    job = _get_job(db, project_id, job_id)
    payload = _brief_with_storage(db, job, user, role)
    payload["model_identity"] = version_identities(db, [job.model_version_id]).get(job.model_version_id)
    payload["kind_label"] = KIND_LABELS.get(job.kind, job.kind)
    if job.state == "succeeded":
        payload["result_url"] = f"{settings.api_prefix}/projects/{project_id}/jobs/{job.id}/result"
    return payload


@router.post("/jobs/{job_id}/cancel")
def cancel_job(
    project_id: str,
    job_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    job=db.scalar(select(Job).where(Job.id==job_id,Job.project_id==project_id).with_for_update())
    if not job:raise AppError('NOT_FOUND','任务不存在',404)
    if not _can_manage(job, role, user):
        raise AppError("FORBIDDEN", "只能取消自己创建的任务", 403)
    if job.state == "canceled":
        return _project_brief(job, role, user)
    if job.state not in {WAITING, "queued", "running", "cancel_requested"}:
        raise AppError("INVALID_STATE", "任务已结束", 409)
    from app.services.job_cancellation import request_cancellation
    request_cancellation(db, job)
    record_audit(
        db,
        actor_id=user.id,
        action="job.cancel",
        project_id=project_id,
        resource_type="job",
        resource_id=job.id,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return _project_brief(job, role, user)


@router.post("/jobs/{job_id}/retry", status_code=202)
def retry_job(
    project_id: str,
    job_id: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    job = _get_job(db, project_id, job_id)
    if not _can_manage(job, role, user):
        raise AppError("FORBIDDEN", "只能重试自己创建的任务", 403)
    if job.state not in {"failed", "canceled"}:
        raise AppError("INVALID_STATE", "只有失败或已取消的任务可以重试", 409)
    if _uses_retired_overview(job):
        raise AppError("INVALID_PARAMETER", "该识别方式已停用，请在阅片工作台重新发起识别", 422)
    admission_state='queued'
    device = choose_device(job.kind, bool((job.input_json or {}).get("streaming_plan")))
    if (job.input_json or {}).get('streaming_plan'):
        from app.services.wsi_streaming import preflight
        size=job.input_json['streaming_plan']
        checked=preflight(db,settings,job.kind,size.get('source_width',size['width']),size.get('source_height',size['height']),device,
                          overview=size if size.get("inference_mode") in ("her2-direct-v1","direct-input-v1") else None,
                          shg_downsample=job.input_json.get("params", {}).get("shg_downsample", 1),
                          shg_count=size.get("partition_count") if size.get("inference_mode") == "shg-direct-v1" else None,
                          patch_size=size.get('patch_size'),allow_wait=True,
                          lung_params=job.input_json.get("params") if job.kind == "lung_segmentation" else None)
        admission_state=checked.pop('_admission_state')
        checked.pop('_capacity')
    source_id = (job.input_json or {}).get("stain_source_id")
    if source_id and not _published_lock(db, source_id):
        raise AppError("SOURCE_REMOVED", "原识别结果已删除，请重新发起识别", 409)
    retry = Job(
        project_id=project_id,
        slide_id=job.slide_id,
        created_by=user.id,
        kind=job.kind,
        algorithm_version=job.algorithm_version,
        model_version_id=job.model_version_id,
        input_json={**job.input_json, 'streaming_plan': checked} if (job.input_json or {}).get('streaming_plan') else job.input_json,
        requested_device=device,
        state=admission_state,
        phase=admission_state,
        retry_of=job.id,
    )
    db.add(retry)
    db.flush()
    record_audit(
        db,
        actor_id=user.id,
        action="job.retry",
        project_id=project_id,
        resource_type="job",
        resource_id=retry.id,
        detail={"retry_of": job.id},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {**_brief_with_storage(db, retry, user, role), "retry_of": job.id}


@router.get("/jobs/{job_id}/result-storage")
def result_storage(project_id: str, job_id: str, db: Annotated[Session, Depends(get_db)],
                   user: Annotated[User, Depends(get_current_user)]) -> dict:
    from app.services.result_removal import storage_info
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    job = _get_job(db, project_id, job_id)
    if not _can_manage(job, role, user):
        raise AppError("FORBIDDEN", "只能管理自己的识别结果", 403)
    return storage_info(db, job)


@router.delete("/jobs/{job_id}/result")
def delete_result(project_id: str, job_id: str, db: Annotated[Session, Depends(get_db)],
                  user: Annotated[User, Depends(get_current_user)]) -> dict:
    from app.services.result_removal import remove
    # End the authentication read snapshot. Lock this one result before the
    # first consistent read so newly committed dependencies cannot be missed.
    if db.get_bind().dialect.name == "mysql":
        db.rollback()
    job = db.scalar(select(Job).where(Job.id == job_id, Job.project_id == project_id)
                    .with_for_update().execution_options(populate_existing=True))
    _, role = require_project_access(project_id, db, user, min_role="researcher")
    if not job:
        raise AppError("NOT_FOUND", "任务不存在", 404)
    if not _can_manage(job, role, user):
        raise AppError("FORBIDDEN", "只能删除自己的识别结果", 403)
    return remove(db, job, user.id)


@router.get("/jobs/{job_id}/result")
def get_result(
    project_id: str,
    job_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user)
    job = _get_job(db, project_id, job_id)
    if job.state != "succeeded":
        raise AppError("RESULT_NOT_READY", "任务尚未成功发布结果", 409)
    payload = job_result(job, db)
    payload["model_identity"] = version_identities(db, [job.model_version_id]).get(job.model_version_id)
    payload["artifact_dir"] = None
    payload["overlay_url"] = (
        f"{settings.api_prefix}/projects/{project_id}/jobs/{job.id}/overlay/{{z}}/{{x}}_{{y}}.png"
        if payload.get("overlay")
        else None
    )
    payload["vector_url"] = (
        f"{settings.api_prefix}/projects/{project_id}/jobs/{job.id}/vector" if payload.get("vector") else None
    )
    payload["export_url"] = f"{settings.api_prefix}/projects/{project_id}/jobs/{job.id}/export"
    return payload


@router.get("/jobs/{job_id}/overlay/{z}/{x}_{y}.png")
def get_overlay(
    project_id: str,
    job_id: str,
    z: int,
    x: int,
    y: int,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    classes: Annotated[str | None, Query()] = None,
    intensity_min: Annotated[int | None, Query(ge=0, le=255)] = None,
    intensity_max: Annotated[int | None, Query(ge=0, le=255)] = None,
) -> Response:
    require_project_access(project_id, db, user)
    job = _get_job(db, project_id, job_id)
    if job.state != "succeeded" or not job.artifact_dir:
        raise AppError("RESULT_NOT_READY", "任务尚未成功发布结果", 409)
    manifest = tiles.load_manifest(job.artifact_dir)
    overlay = manifest.get("overlay")
    if not overlay:
        raise AppError("NOT_FOUND", "该结果没有叠加层", 404)
    data = tiles.render_overlay_tile(
        job.artifact_dir,
        overlay,
        z,
        x,
        y,
        [c for c in classes.split(",") if c] if classes else None,
        tiles.validate_intensity_range(intensity_min, intensity_max),
    )
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "private, no-store"})


@router.get("/jobs/{job_id}/vector")
def get_vector(
    project_id: str,
    job_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    box: str | None = None,
) -> dict:
    require_project_access(project_id, db, user)
    job = _get_job(db, project_id, job_id)
    from app.services.analysis.tiled_nuclei import viewport
    if job.state != "succeeded":
        raise AppError("NOT_FOUND", "识别结果不可用", 404)
    payload = viewport(job, read_vector(job), box)
    if payload is None:
        raise AppError("NOT_FOUND", "该结果没有矢量产物", 404)
    return payload


def _metrics_csv(summary: dict) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["metric", "value"])
    for key in ("kind", "algorithm_version", "coverage", "tissue_pixels", "valid_pixels", "total_nuclei"):
        if key in summary:
            writer.writerow([key, summary[key]])
    for row in summary.get("distribution", []) or []:
        writer.writerow([f"class:{row['label']}:cells", row["cells"]])
        writer.writerow([f"class:{row['label']}:percent", row["percent"]])
    for row in summary.get("counts", []) or []:
        writer.writerow([f"nuclei:{row['label']}:count", row["count"]])
    for row in summary.get("nuclei_area_distribution", []) or []:
        for metric in ("area_px", "area_um2", "percent"):
            writer.writerow([f"nuclei:{row['label']}:instance_mask_{metric}", row.get(metric)])
    if summary.get("nuclear_area_sampling"):
        writer.writerow(["nuclei:area_definition", summary["nuclear_area_sampling"]["note"]])
    return buffer.getvalue()


@router.get("/jobs/{job_id}/export")
def export_job(
    project_id: str,
    job_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> Response:
    require_project_access(project_id, db, user)
    job = _get_job(db, project_id, job_id)
    if job.state != "succeeded" or not job.artifact_dir:
        raise AppError("RESULT_NOT_READY", "任务尚未成功发布结果", 409)
    root = Path(job.artifact_dir)
    from tempfile import SpooledTemporaryFile
    buffer = SpooledTemporaryFile(max_size=8*1024**2)
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        summary = job_result(job, db)["summary"] or {}
        zf.writestr("summary.json", json.dumps(summary, ensure_ascii=False, indent=2))
        zf.writestr("metrics.csv", _metrics_csv(summary))
        manifest_path = root / "manifest.json"
        if manifest_path.exists():
            zf.writestr("manifest.json", manifest_path.read_text(encoding="utf-8"))
        streaming=bool(summary.get('streaming'))
        if streaming:
            zf.writestr('NATIVE-TIFF.txt','完整原分辨率结果通过 /prediction-ticket → /prediction 下载。此 ZIP 仅含摘要、清单与预览。\n')
        for extra in (("preview.png",) if streaming else ("nuclei.json", "similar.json", "virtual-her2.png", "lung-mask.png", "virtual-shg.png", "virtual-shg-raw.tiff", "fine-tissue-labels.png", "fine-tissue-confidence.npy")):
            path = root / extra
            if path.exists():
                zf.writestr(extra, path.read_bytes())
        if job.kind == "nuclei_segmentation" and summary.get("tiling"):
            for block in sorted((root / "blocks").glob("*.json.gz")):
                zf.write(block,"blocks/"+block.name,compress_type=zipfile.ZIP_STORED)
        overlay_dir = root / "overlay"
        if overlay_dir.exists() and not streaming:
            for level_dir in sorted(overlay_dir.iterdir(), key=lambda p: int(p.name), reverse=True):
                if level_dir.name != str(tiles.load_manifest(str(root)).get("overlay", {}).get("max_level", "")):
                    continue
                for tile in sorted(level_dir.glob("*.png")):
                    zf.write(tile, f"overlay/{level_dir.name}/{tile.name}")
        zf.writestr(
            "README.txt",
            "本压缩包仅包含任务产物，不含原始切片图像。\n"
            "coordinate_space: level0_px\n仅供科研使用。\n",
        )
    record_audit(
        db,
        actor_id=user.id,
        action="job.export",
        project_id=project_id,
        resource_type="job",
        resource_id=job.id,
    )
    db.commit()
    from fastapi.responses import StreamingResponse
    def download():
        with buffer:
            buffer.seek(0)
            while chunk := buffer.read(1024*1024):
                yield chunk
    return StreamingResponse(
        download(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="lamina-job-{job.id[:8]}.zip"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post('/jobs/{job_id}/prediction-ticket')
def prediction_ticket(project_id:str,job_id:str,db:Annotated[Session,Depends(get_db)],user:Annotated[User,Depends(get_current_user)]):
    from app.services.prediction_download import signature,prediction_path
    require_project_access(project_id,db,user)
    job=_get_job(db,project_id,job_id);path=prediction_path(job);expires=int(time.time())+300
    grant=signature(project_id,job_id,user.id,expires)
    record_audit(db,actor_id=user.id,action='job.prediction.download',project_id=project_id,resource_type='job',resource_id=job_id)
    db.commit()
    return {'url':f'{settings.api_prefix}/projects/{project_id}/jobs/{job_id}/prediction?user_id={user.id}&expires={expires}&grant={grant}','bytes':path.stat().st_size,'filename':path.name}


@router.get('/jobs/{job_id}/prediction')
def download_prediction(project_id:str,job_id:str,user_id:str,expires:int,grant:str,db:Annotated[Session,Depends(get_db)]):
    from app.services.prediction_download import verify,prediction_path
    verify(project_id,job_id,user_id,expires,grant)
    user=db.get(User,user_id)
    if not user or not user.is_active:raise AppError('FORBIDDEN','下载用户不可用',403)
    require_project_access(project_id,db,user)
    path=prediction_path(_get_job(db,project_id,job_id))
    return FileResponse(path,filename=path.name,media_type='image/tiff',headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'})


@router.post("/slides/{slide_id}/interpret")
def interpret_slide(
    project_id: str,
    slide_id: str,
    payload: InterpretRequest,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
) -> dict:
    require_project_access(project_id, db, user)
    slide = db.get(Slide, slide_id)
    if not slide or slide.project_id != project_id:
        raise AppError("NOT_FOUND", "切片不存在", 404)
    stmt = select(Job).where(Job.slide_id == slide.id, Job.state == "succeeded")
    if payload.job_ids:
        stmt = stmt.where(Job.id.in_(payload.job_ids))
    jobs = list(db.scalars(stmt.order_by(Job.created_at).with_for_update(read=True)))
    scope = normalize_scope(payload.scope, slide.width0, slide.height0)
    return generate(
        slide_context(slide),
        scoped_summaries(jobs, slide, scope, db),
        scope,
    )


@router.post("/slides/{slide_id}/statistics")
def slide_statistics(project_id: str, slide_id: str, payload: InterpretRequest,
                     db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)]) -> dict:
    require_project_access(project_id, db, user)
    slide = db.get(Slide, slide_id)
    if not slide or slide.project_id != project_id:
        raise AppError("NOT_FOUND", "切片不存在", 404)
    jobs = list(db.scalars(select(Job).where(Job.slide_id == slide_id, Job.state == "succeeded").with_for_update(read=True)))
    if payload.job_ids:
        wanted = set(payload.job_ids)
        jobs = [job for job in jobs if job.id in wanted]
        if {job.id for job in jobs} != wanted:
            raise AppError("NOT_FOUND", "所选结果不属于当前切片", 404)
    scope = normalize_scope(payload.scope, slide.width0, slide.height0)
    return {"scope": scope, "items": scoped_summaries(jobs, slide, scope, db)}


@router.get("/kinds")
def list_kinds(
    project_id: str,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    model_environment: Annotated[str | None, Query(pattern="^(production|portal_demo)$")] = None,
    slide_id: str | None = None,
) -> dict:
    require_project_access(project_id, db, user)
    from app.services.model_releases import analysis_options
    options = analysis_options(db, model_environment) if model_environment else {}
    recommendations = {}
    if slide_id:
        from app.services.wsi_storage import recommendation_budget, stain_recommendation
        dimensions = db.execute(select(Slide.width0, Slide.height0).where(
            Slide.id == slide_id, Slide.project_id == project_id)).first()
        if dimensions and all(dimensions):
            budget = recommendation_budget(db, settings)
            if budget is not None:
                for key in ("virtual_shg", "virtual_her2"):
                    recommendations[key] = stain_recommendation(key, *dimensions, budget)
                recommendations["nuclei_segmentation"] = max(0, (budget - 128*1024**2) // (256*1024))
    from app.models.entities import ModelVersion
    choices = [v for key in NEEDS_CLASSIFIER for v in options.get(key, {}).get("model_versions", [])]
    if choices:
        sizes = {vid: params or {} for vid, params in db.execute(
            select(ModelVersion.id, ModelVersion.params_json).where(
                ModelVersion.id.in_([v["model_version_id"] for v in choices])))}
        for item in choices:
            specs = sizes.get(item["model_version_id"], {})
            item["patch_size_level0"] = specs.get("patch_size_level0")
            item["input_size"] = specs.get("input_size") or 224
    routes = gpu_routes(db)
    scope_notes = {
        "tissue_semantic": "当前为已部署图块分类器，不能等同于跨器官18类逐像素分割；需按训练标签解释。",
        "tumor_heatmap": "当前为已部署分类器的肿瘤概率网格，不等同于TCGACancerMaps专用癌种模型。",
        "virtual_her2": "BCI乳腺研究权重用于虚拟预测，不能替代真实HER2免疫组化；其他器官未经验证。",
        "virtual_shg": "H&E-to-SHG研究模型输出虚拟信号，不能等同于真实SHG检测；请核对训练域与倍率。",
        "lung_segmentation": "仅为肺腺癌研究基线，已有真实样例漏检记录；不适用于膀胱等器官。",
        "fine_tissue": "PathMNIST九类模型的训练范围为结直肠组织，不能代表其他器官分类能力。",
        "nuclei_segmentation": ("Lizard七类细胞模型的训练范围为结直肠；其他器官属于未验证域。"
                                  if settings.hovernext_profile == "lizard-mitosis" else
                                  "细胞类别由当前实际权重决定；请核对结果中的模型来源、类别与像素尺度。"),
    }
    if active_classifier_training_data(db)["demo_only"]:
        for kind in ("tissue_semantic", "tumor_heatmap"):
            scope_notes[kind] += " " + DEMO_WARNING
    return {
        "items": [
            {
                **options.get(kind, {}),
                "kind": kind,
                "label": label,
                "suggested_limit": recommendations.get(kind),
                "needs_classifier": kind in NEEDS_CLASSIFIER,
                "supports_roi": kind in ROI_KINDS,
                "supports_roi_streaming": bool(settings.wsi_streaming_enabled and (
                    kind in {'virtual_shg', 'virtual_her2', 'fine_tissue', 'lung_segmentation'} or (
                        kind == 'nuclei_segmentation' and settings.research_models_enabled
                        and settings.hovernext_base_url and settings.hovernext_profile in hovernext.CONTRACTS))),
                "available_devices": ["cuda"] if (kind,False) in routes else [],
                "streaming_devices": ["cuda"] if (kind,True) in routes else [],
                "scope_note": scope_notes.get(kind),
                "supports_whole_slide_streaming": bool(settings.wsi_streaming_enabled and (
                    kind in {'virtual_shg','virtual_her2','fine_tissue','lung_segmentation'} or (
                        kind == 'nuclei_segmentation' and settings.research_models_enabled
                        and settings.hovernext_base_url and settings.hovernext_profile in hovernext.CONTRACTS))),
                "max_region_pixels": {
                    "virtual_shg": settings.shg_max_pixels,
                    "virtual_her2": settings.virtual_stain_max_pixels,
                    "lung_segmentation": settings.lung_max_pixels,
                    "fine_tissue": settings.fine_tissue_max_pixels,
                    "nuclei_segmentation": (min(hovernext.CONTRACTS.get(settings.hovernext_profile, (None, None, 4_000_000, 4_000_000))[2], settings.hovernext_max_pixels)
                                             if settings.research_models_enabled and settings.hovernext_base_url else 4_000_000),
                }.get(kind),
                "target_mpp": (hovernext.CONTRACTS.get(settings.hovernext_profile, (None, None))[1]
                               if kind == "nuclei_segmentation" and settings.research_models_enabled and settings.hovernext_base_url else None),
                "max_inference_pixels": (hovernext.CONTRACTS.get(settings.hovernext_profile, (None, None, None, None))[3]
                                         if kind == "nuclei_segmentation" and settings.research_models_enabled and settings.hovernext_base_url else None),
            }
            for kind, label in KIND_LABELS.items()
            if kind != "virtual_her2" or virtual_stain.available()
            if kind != "lung_segmentation" or lung.available()
            if kind != "virtual_shg" or shg.available()
            if kind != "fine_tissue" or fine_tissue.available()
        ]
    }


def new_request_id() -> str:
    return str(uuid.uuid4())
