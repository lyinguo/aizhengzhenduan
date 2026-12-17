"""后台 worker：从 MySQL 队列领取分析任务与训练任务，执行并发布产物。

数据库是队列与状态的唯一权威：
- 领取：SELECT ... FOR UPDATE SKIP LOCKED 原子更新状态、尝试编号与租约
- 续租：每 10 秒续租，租约 45 秒到期
- 发布：成功时写 artifact_sets 并把状态置为 succeeded
"""
from __future__ import annotations

import argparse
import os
import platform
import shutil
import socket
import threading
import time
import traceback
from datetime import datetime, timedelta
from pathlib import Path

from sqlalchemy import select,or_,and_,func,case
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.core.security import new_token, sha256_file
from app.models.entities import (
    ArtifactSet,
    AnalysisReport,
    Dataset,
    MLModel,
    DatasetItem,
    Job,
    JobAttempt,
    ModelVersion,
    Slide,
    TrainingRun,
    Worker,
    utcnow,
)
from app.services.analysis import nuclei, semantic, similar, tissue_mask, virtual_stain, lung, shg, fine_tissue
from app.services.classifier_provenance import dataset_snapshot
from app.services.runtime_registry import bind_result_version
from app.services import gpu_admission
from app.services.training_contract import require_training_target
from app.core.errors import AppError
from app.services.analysis.base import AnalysisContext, write_json
from app.services.inference import load_bundle, resolve_classifier
from app.services.model_zoo import model_status
from app.services.training import TrainConfig, train_classifier

settings = get_settings()

ANALYSIS_KINDS = {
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


class LeaseKeeper(threading.Thread):
    """后台续租，并在取消请求时设置事件。"""

    def __init__(self, worker_name: str, job_id: str, token: str):
        super().__init__(daemon=True)
        self.worker_name = worker_name
        self.job_id = job_id
        self.token = token
        self.stop_event = threading.Event()
        self.cancel_event = threading.Event()

    def run(self) -> None:
        while not self.stop_event.wait(10):
            with SessionLocal() as db:
                job = db.get(Job, self.job_id)
                if not job:
                    return
                if job.cancel_requested_at is not None:
                    self.cancel_event.set()
                if job.lease_token != self.token or job.state != "running":
                    return
                job.lease_until = utcnow() + timedelta(seconds=settings.job_lease_seconds)
                worker=db.scalar(select(Worker).where(Worker.name==self.worker_name))
                if worker:worker.last_heartbeat_at=utcnow()
                db.commit()

    def stop(self) -> None:
        self.stop_event.set()


class WorkerLoop:
    def __init__(self, name: str, device: str, kinds: list[str] | None = None, poll: float = 2.0, streaming_only: bool = False, max_region_pixels: int | None = None, mixed_scopes: bool = False):
        self.name = name
        self.device = device
        self.kinds = (kinds or list(ANALYSIS_KINDS)) if device == "cuda" else []
        self.poll = poll
        self.stop = False
        if mixed_scopes and (streaming_only or device != "cuda" or max_region_pixels is not None):
            raise ValueError("mixed scopes require a dedicated GPU worker")
        self.mixed_scopes = mixed_scopes
        self.streaming_only = streaming_only
        self.max_region_pixels = max_region_pixels

    # ------------------------------------------------------------ 基础设施
    def register(self, db: Session) -> None:
        worker = db.scalar(select(Worker).where(Worker.name == self.name))
        if self.device=="cuda":
            from app.services.analysis_devices import probe
            self.accelerator = probe()
        role = "analysis" if self.device == "cuda" else "support"
        capabilities = {
            "accelerator":getattr(self, "accelerator", None),
            "host_job_limit": gpu_admission.host_limit() if self.device == "cuda" else None,
            "kinds": self.kinds,
            "streaming_only": self.streaming_only,
            "mixed_scopes": self.mixed_scopes,
            "max_region_pixels": self.max_region_pixels,
            "models": model_status(),
            "python": platform.python_version(),
            "host": socket.gethostname(),
        }
        if worker is None:
            worker = Worker(
                name=self.name,
                kind=role,
                device=self.device,
                capabilities_json=capabilities,
                version=settings.app_version,
                state="ready",
                last_heartbeat_at=utcnow(),
            )
            db.add(worker)
        else:
            worker.kind = role
            worker.device = self.device
            worker.capabilities_json = capabilities
            worker.state = "ready"
            worker.last_heartbeat_at = utcnow()
        db.commit()

    def heartbeat(self, db: Session) -> None:
        worker = db.scalar(select(Worker).where(Worker.name == self.name))
        if worker:
            worker.last_heartbeat_at = utcnow()
            db.commit()

    # ------------------------------------------------------------ 领取
    def claim_job(self, db: Session) -> Job | None:
        # Even a legacy queued CPU row must never start on a report worker.
        if self.device != "cuda":
            return None
        from app.services.analysis_devices import gpu_ready
        if not gpu_ready():
            return None
        stmt = (
            select(Job)
            .where(
                Job.state == "queued",
                Job.kind.in_(self.kinds),
                Job.requested_device == self.device,
            )
            .order_by(Job.created_at, Job.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not self.mixed_scopes:
            mode = func.coalesce(Job.input_json["streaming_plan"]["mode"].as_string(), "")
            streamed = mode.in_(("native-streaming-v1", "scaled-shg-v1", "scaled-her2-v1"))
            stmt = stmt.where(streamed if self.streaming_only else ~streamed)
        if self.max_region_pixels is not None:
            whole=Job.input_json['slide']['width'].as_integer()*Job.input_json['slide']['height'].as_integer()
            geometry=Job.input_json['roi']['geometry']
            rect=(geometry['max_x'].as_float()-geometry['min_x'].as_float())*(geometry['max_y'].as_float()-geometry['min_y'].as_float())
            area=case((Job.input_json['scope']['type'].as_string()=='whole_slide',whole),else_=rect)
            stmt=stmt.where(area>0,area<=self.max_region_pixels)
        if not gpu_admission.can_claim(db):
            return None
        job = db.scalar(stmt)
        if job is None:
            return None
        job.state = "running"
        job.attempt += 1
        if getattr(self,'accelerator',None):
            job.actual_device_json={**self.accelerator,"worker":self.name}
        job.lease_token = new_token("lease-")
        job.lease_until = utcnow() + timedelta(seconds=settings.job_lease_seconds)
        job.started_at = utcnow()
        job.phase = "decode"
        job.done_units = 0
        job.total_units = 0
        db.add(
            JobAttempt(
                job_id=job.id,
                attempt=job.attempt,
                worker_id=self.name,
                device_json=getattr(self,"accelerator",None) or {"type": self.device},
            )
        )
        db.commit()
        return job

    def claim_training(self, db: Session) -> TrainingRun | None:
        stmt = (
            select(TrainingRun)
            .where(TrainingRun.state == "queued",
                   or_(TrainingRun.config_json['device'].as_string()==self.device,
                       and_(TrainingRun.config_json['device'].as_string().is_(None),self.device=='cpu')))
            .order_by(TrainingRun.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        run = db.scalar(stmt)
        if run is None:
            return None
        run.state = "running"
        run.phase = "train"
        run.started_at = utcnow()
        db.commit()
        return run

    # ------------------------------------------------------------ 执行
    def run_job(self, job_id: str) -> None:
        if self.device != "cuda":
            raise RuntimeError("GPU_REQUIRED_FOR_ANALYSIS")
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            if not job:
                return
            if job.requested_device != "cuda":
                raise RuntimeError("GPU_REQUIRED_FOR_ANALYSIS")
            token = job.lease_token
            attempt = job.attempt
            kind = job.kind
            slide_id = job.slide_id
            input_json = dict(job.input_json or {})
            params = dict(input_json.get("params") or {})
            params['_whole_slide_streaming']=bool(input_json.get('streaming_plan'))
            model_version_id = job.model_version_id
            slide = db.get(Slide, slide_id) if slide_id else None

        keeper = LeaseKeeper(self.name, job_id, token or "")
        keeper.start()
        artifact_root = settings.results_path / job_id
        work_dir = artifact_root / f"attempt-{attempt}"
        if work_dir.exists():
            shutil.rmtree(work_dir)
        work_dir.mkdir(parents=True, exist_ok=True)

        last_progress = [0.0]

        def progress(phase: str, done: int, total: int) -> None:
            now = time.monotonic()
            if now - last_progress[0] < 0.8 and done != total:
                return
            last_progress[0] = now
            with SessionLocal() as sdb:
                row = sdb.get(Job, job_id)
                if row and row.lease_token == token:
                    row.phase = phase
                    row.done_units = done
                    row.total_units = total
                    sdb.commit()

        try:
            if slide is None:
                raise RuntimeError("SLIDE_NOT_FOUND")
            from app.services.slide_io import dzi_max_level, get_reader

            reader = get_reader(slide.source_path or "")
            meta = reader.metadata()
            ctx = AnalysisContext(
                job_id=job_id,
                slide_id=slide.id,
                slide_path=Path(slide.source_path or ""),
                width0=meta.width0,
                height0=meta.height0,
                zmax=dzi_max_level(meta.width0, meta.height0),
                mpp_x=meta.mpp_x,
                mpp_y=meta.mpp_y,
                artifact_dir=work_dir,
                device=self.device,
                roi=input_json.get("roi"),
                params=params,
                progress=progress,
                is_cancelled=lambda: keeper.cancel_event.is_set(),
                log=lambda msg: print(f"[{self.name}] {msg}", flush=True),
            )

            ctx.worker_name = self.name
            with SessionLocal() as db:
                if kind in {"virtual_shg", "virtual_her2", "nuclei_segmentation"}:
                    from app.services.local_presets import selected_path
                    ctx.local_weights = selected_path(db, kind, model_version_id)
                    if kind in {"virtual_shg", "virtual_her2"} and input_json.get("stain_source_id"):
                        from app.services.analysis_reuse import reusable_job
                        source = reusable_job(db, slide.project_id, slide_id, kind, model_version_id, input_json, covering=True)
                        if source and source.id == input_json["stain_source_id"]:
                            info = source.result_json
                            ctx.stain_source = (source.id, Path(source.artifact_dir)/info["streaming"]["raw_file"],
                                                info["region"], info["streaming"]["raw_sha256"])
                if kind in {"tissue_semantic", "tumor_heatmap"}:
                    bundle, labels, info = resolve_classifier(db, model_version_id, self.device, kind=kind)
                    ctx.params["_classifier"] = bundle
                    ctx.params["_labels"] = labels
                    ctx.params["_model_info"] = info
                    ctx.params.setdefault("positive_label", params.get("positive_label", "tumor"))
                elif kind == 'fine_tissue' and model_version_id and not (input_json.get('model_release') or {}).get('origin')=='installed':
                    bundle,labels,info=resolve_classifier(db,model_version_id,self.device)
                    if labels!=fine_tissue.LABELS:raise RuntimeError('FINE_TISSUE_LABELS_MISMATCH')
                    ctx.params.update(_classifier=bundle,_model_info=info)
                elif kind == 'lung_segmentation' and model_version_id and not (input_json.get('model_release') or {}).get('origin')=='installed':
                    from app.models.lifecycle import ModelProfile
                    from app.services.lifecycle_training import load_trained
                    from app.models.entities import ModelVersion
                    version=db.get(ModelVersion,model_version_id);profile=db.get(ModelProfile,version.model_id)
                    model,labels=load_trained(version,profile,self.device)
                    ctx.params.update(_lung_model=model,_model_info={'version_id':version.id,'version':version.version,'weights_sha256':version.weights_sha256,'source':(version.params_json or {}).get('training_data')})
                elif kind == "similar_patches":
                    index_job_id = input_json.get("index_job_id")
                    if not index_job_id:
                        latest = db.scalar(
                            select(Job)
                            .where(
                                Job.slide_id == slide.id,
                                Job.kind == "patch_index",
                                Job.state == "succeeded",
                            )
                            .order_by(Job.created_at.desc())
                            .limit(1)
                        )
                        if latest is None:
                            raise RuntimeError("INDEX_NOT_FOUND")
                        index_job_id = latest.id
                    index_job = db.get(Job, index_job_id)
                    if not index_job or not index_job.artifact_dir:
                        raise RuntimeError("INDEX_NOT_FOUND")
                    ctx.params["_index_dir"] = index_job.artifact_dir

            from app.services.analysis import overview
            if ((params.get("partition_mode") == overview.MODE and kind != "nuclei_segmentation")
                    or (params.get("partition_mode") == overview.DIRECT and kind in ("tissue_semantic", "tumor_heatmap"))):
                result = overview.run(ctx, kind)
            elif kind == "tissue_mask":
                result = tissue_mask.run(ctx)
            elif kind == "tissue_semantic":
                result = semantic.run(ctx, mode="classes")
            elif kind == "tumor_heatmap":
                result = semantic.run(ctx, mode="heatmap")
            elif kind == "nuclei_segmentation":
                result = nuclei.run(ctx)
            elif kind == "virtual_her2":
                result = virtual_stain.run(ctx)
            elif kind == "lung_segmentation":
                result = lung.run(ctx)
            elif kind == "virtual_shg":
                result = shg.run(ctx)
            elif kind == "fine_tissue":
                result = fine_tissue.run(ctx)
            elif kind == "patch_index":
                result = similar.build_index(ctx)
            elif kind == "similar_patches":
                result = similar.query_similar(ctx)
            else:
                raise RuntimeError(f"UNSUPPORTED_KIND:{kind}")

            if (result.device_info or {}).get("type") != "cuda":
                raise RuntimeError("GPU_RESULT_DEVICE_MISMATCH")
            info = {**result.device_info, **self.accelerator, "worker": self.name}
            if result.summary.get("gpu_blocks"):
                info["workers"] = sorted(result.summary["gpu_blocks"])
            result.device_info = info
            result.summary["device"] = info
            write_json(work_dir / "summary.json", result.summary)
            source = getattr(reader, "source_provenance", None)
            if source:
                result.summary["source"] = source
                write_json(work_dir / "summary.json", result.summary)

            published = artifact_root / "published"
            if published.exists():
                shutil.rmtree(published)
            work_dir.rename(published)
            manifest_path = published / "manifest.json"
            manifest_sha = sha256_file(str(manifest_path)) if manifest_path.exists() else None

            with SessionLocal() as db:
                row = db.get(Job, job_id)
                if row is None:
                    return
                if row.cancel_requested_at is not None:
                    row.state = "canceled"
                    row.finished_at = utcnow()
                    row.phase = None
                    db.commit()
                    shutil.rmtree(published, ignore_errors=True)
                    return
                if row.lease_token != token:
                    return
                row.state = "succeeded"
                row.phase = None
                row.finished_at = utcnow()
                bind_result_version(db, row, result.summary)
                row.result_json = result.summary
                row.algorithm_version = result.summary.get("algorithm_version") or row.algorithm_version
                row.artifact_dir = str(published)
                row.actual_device_json = result.device_info or {"type": self.device}
                db.add(
                    ArtifactSet(
                        job_id=job_id,
                        attempt=attempt,
                        root_dir=str(published),
                        manifest_sha256=manifest_sha,
                    )
                )
                attempt_row = db.scalar(
                    select(JobAttempt).where(JobAttempt.job_id == job_id, JobAttempt.attempt == attempt)
                )
                if attempt_row:
                    attempt_row.finished_at = utcnow()
                    attempt_row.exit_reason = "succeeded"
                db.commit()
        except AppError as exc:
            traceback.print_exc()
            self._fail(job_id, attempt, token, f"{exc.code}:{exc.message}")
        except RuntimeError as exc:
            code = str(exc)
            self._fail(job_id, attempt, token, code)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._fail(job_id, attempt, token, f"INTERNAL_ERROR:{exc}")
        finally:
            keeper.stop()

    def _fail(self, job_id: str, attempt: int, token: str | None, code: str) -> None:
        with SessionLocal() as db:
            row = db.get(Job, job_id)
            if not row:
                return
            canceled = code == "CANCELLED" or row.cancel_requested_at is not None
            row.state = "canceled" if canceled else "failed"
            row.error_code = "CANCELED" if canceled else code.split(":")[0]
            row.error_message = None if canceled else code
            row.finished_at = utcnow()
            row.phase = None
            attempt_row = db.scalar(
                select(JobAttempt).where(JobAttempt.job_id == job_id, JobAttempt.attempt == attempt)
            )
            if attempt_row:
                attempt_row.finished_at = utcnow()
                attempt_row.exit_reason = row.error_code
            db.commit()

    # ------------------------------------------------------------ 训练
    def run_training(self, run_id: str) -> None:
        with SessionLocal() as db:
            versioned=db.get(TrainingRun,run_id)
            if versioned and versioned.model_version_id:return
            if versioned and (versioned.config_json or {}).get('dataset_revision_id'):
                from app.services.lifecycle_training import run_versioned_training
                run_versioned_training(run_id,self.heartbeat)
                return
        with SessionLocal() as db:
            run = db.get(TrainingRun, run_id)
            if not run:
                return
            dataset_id = run.dataset_id
            model_id = run.model_id
            config_json = dict(run.config_json or {})
            try:
                require_training_target(db.get(MLModel, model_id), db.get(Dataset, dataset_id), config_json.get("arch", "resnet18"))
            except AppError as exc:
                run.state = "failed"
                run.phase = None
                run.error_message = f"{exc.code}: {exc.message}"
                run.finished_at = utcnow()
                db.commit()
                return
            items = [
                {
                    "image_path": item.image_path,
                    "label": item.label,
                    "split": item.split,
                }
                for item in db.scalars(select(DatasetItem).where(DatasetItem.dataset_id == dataset_id))
            ]
            patch_sizes = [
                item.patch_size
                for item in db.scalars(select(DatasetItem).where(DatasetItem.dataset_id == dataset_id))
                if item.patch_size
            ]
            patch_size_level0 = max(set(patch_sizes), key=patch_sizes.count) if patch_sizes else None
            labels = sorted({item["label"] for item in items})

        artifact_dir = settings.models_path / "runs" / run_id
        artifact_dir.mkdir(parents=True, exist_ok=True)
        cfg = TrainConfig(
            arch=config_json.get("arch", "resnet18"),
            epochs=int(config_json.get("epochs", 8)),
            batch_size=int(config_json.get("batch_size", 16)),
            learning_rate=float(config_json.get("learning_rate", 3e-4)),
            weight_decay=float(config_json.get("weight_decay", 1e-4)),
            input_size=int(config_json.get("input_size", 224)),
            pretrained=bool(config_json.get("pretrained", True)),
            freeze_backbone=bool(config_json.get("freeze_backbone", False)),
            device=config_json.get("device", self.device),
            augment=bool(config_json.get("augment", True)),
        )
        logs: list[str] = []

        def on_epoch(entry: dict) -> None:
            with SessionLocal() as db:
                row = db.get(TrainingRun, run_id)
                if not row:
                    return
                history = list(row.history_json or [])
                history.append(entry)
                row.history_json = history
                row.epoch = entry["epoch"]
                row.progress = round(entry["epoch"] / max(1, cfg.epochs), 4)
                logs.append(
                    f"epoch {entry['epoch']}/{cfg.epochs} "
                    f"loss={entry['train_loss']} acc={entry['train_accuracy']} "
                    f"val_acc={entry['val_accuracy']}"
                )
                row.logs = "\n".join(logs[-200:])
                db.commit()

        def should_cancel() -> bool:
            with SessionLocal() as db:
                row = db.get(TrainingRun, run_id)
                return bool(row and row.cancel_requested)

        try:
            result = train_classifier(
                items,
                labels,
                cfg,
                artifact_dir,
                on_epoch=on_epoch,
                should_cancel=should_cancel,
                log=lambda msg: logs.append(msg),
            )
            with SessionLocal() as db:
                row = db.get(TrainingRun, run_id)
                if not row:
                    return
                from app.services.model_editions import for_completion
                edition = for_completion(db, row)
                version = ModelVersion(
                    model_id=model_id,
                    version=edition.number,
                    source="trained",
                    weights_path=result["weights_path"],
                    weights_sha256=sha256_file(result["weights_path"]),
                    params_json={
                        "arch": cfg.arch,
                        "input_size": cfg.input_size,
                        "labels": labels,
                        "patch_size_level0": patch_size_level0,
                        "train_config": cfg.__dict__,
                        "training_data": dataset_snapshot(db.get(Dataset,dataset_id)),
                    },
                    metrics_json=result["metrics"],
                    dataset_id=dataset_id,
                    training_run_id=run_id,
                    status="ready",
                    notes=f"由训练台任务 {row.name} 产出",
                )
                db.add(version)
                db.flush()
                edition.version_id = version.id
                row.model_version_id = version.id
                row.state = "succeeded"
                row.phase = None
                row.progress = 1.0
                row.metrics_json = result["metrics"]
                row.history_json = result["history"]
                row.artifact_dir = str(artifact_dir)
                row.finished_at = utcnow()
                row.logs = "\n".join(logs[-200:])
                db.commit()
        except RuntimeError as exc:
            self._fail_training(run_id, str(exc))
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._fail_training(run_id, f"INTERNAL_ERROR:{exc}")

    def _fail_training(self, run_id: str, code: str) -> None:
        with SessionLocal() as db:
            row = db.get(TrainingRun, run_id)
            if not row:
                return
            canceled = code == "CANCELLED" or row.cancel_requested
            row.state = "canceled" if canceled else "failed"
            row.error_message = None if canceled else code
            row.finished_at = utcnow()
            db.commit()

    # ------------------------------------------------------------ 主循环
    def serve(self) -> None:
        with SessionLocal() as db:
            self.register(db)
        print(f"[{self.name}] worker 启动，device={self.device} kinds={self.kinds}", flush=True)
        last_heartbeat = time.monotonic()
        while not self.stop:
            try:
                if self.device == "cuda":
                    with SessionLocal() as db:
                        self.heartbeat(db)
                        job=self.claim_job(db)
                        job_id=job.id if job else None
                        if job is None:
                            db.rollback()  # Release the admission lock before looking for helper work.
                        from app.services.analysis import cooperative
                        target = cooperative.idle_target(db, self.kinds, settings) if not job and self.mixed_scopes else None
                    if job_id:
                        self.run_job(job_id)
                    elif target:
                        try:
                            cooperative.assist(self, target, SessionLocal, settings)
                        except RuntimeError as exc:
                            if str(exc) != "CANCELLED":
                                raise
                        time.sleep(.25)
                    else:
                        time.sleep(self.poll)
                    continue
                with SessionLocal() as db:
                    report_id = db.scalar(select(AnalysisReport.id).where(AnalysisReport.state == "queued")
                                          .order_by(AnalysisReport.created_at).limit(1))
                if report_id:
                    from app.services.reports import process_report
                    if process_report(report_id) is False:
                        if time.monotonic() - last_heartbeat > 10:
                            with SessionLocal() as db:
                                self.heartbeat(db)
                            last_heartbeat = time.monotonic()
                        time.sleep(self.poll)
                    continue
                from app.services.lifecycle_evaluation import process_next_evaluation
                from app.services import training_queue
                if not training_queue.enabled() and process_next_evaluation(self.device):
                    continue
                with SessionLocal() as db:
                    run = None if training_queue.enabled() else self.claim_training(db)
                    run_id = run.id if run else None
                if run_id:
                    self.run_training(run_id)
                    continue
                if time.monotonic() - last_heartbeat > 10:
                    with SessionLocal() as db:
                        self.heartbeat(db)
                    last_heartbeat = time.monotonic()
                time.sleep(self.poll)
            except KeyboardInterrupt:
                self.stop = True
            except Exception:  # noqa: BLE001
                traceback.print_exc()
                time.sleep(self.poll)


def main() -> None:
    parser = argparse.ArgumentParser(description="层析阅片台 worker")
    parser.add_argument("--device", default=settings.analysis_default_device, choices=["cpu", "cuda"])
    parser.add_argument("--name", default=f"worker-{os.getpid()}")
    parser.add_argument("--kinds", default=",".join(ANALYSIS_KINDS.keys()))
    parser.add_argument("--poll", type=float, default=2.0)
    parser.add_argument("--mixed-scopes", action="store_true")
    parser.add_argument("--streaming-only", action="store_true")
    parser.add_argument("--max-region-pixels", type=int, default=None, help="Dedicated bounded analysis queue; no training or reports")
    args = parser.parse_args()
    loop = WorkerLoop(
        name=args.name,
        device=args.device,
        kinds=[k for k in args.kinds.split(",") if k],
        poll=args.poll,
        streaming_only=args.streaming_only,
        mixed_scopes=args.mixed_scopes,
        max_region_pixels=args.max_region_pixels,
    )
    loop.serve()


if __name__ == "__main__":
    main()
