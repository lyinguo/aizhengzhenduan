"""Expose training origin without changing predictions or inventing validation."""
from copy import deepcopy
from sqlalchemy import select
from app.models.entities import Dataset, TrainingRun, ModelVersion, Deployment, MLModel

DEMO_WARNING="该分类器由样例数据训练，仅用于演示流程，不能作为真实病理识别能力已验证的证据。"


def dataset_snapshot(dataset):
    if not dataset:return {"source":"unknown","name":None,"demo_only":False,"synthetic":None,"pathology_validation":"not_recorded"}
    return {"dataset_id":dataset.id,"source":dataset.source,"name":dataset.name,"demo_only":dataset.source=="sample","synthetic":True if dataset.source=="sample" and "合成" in (dataset.name or "") else None,"pathology_validation":"not_recorded"}


def training_data(db, version):
    if not version:return dataset_snapshot(None)
    snapshot=(version.params_json or {}).get("training_data")
    if isinstance(snapshot, dict) and snapshot:
        # Frozen lifecycle manifests store source information, not the legacy
        # dataset snapshot. Keep their original fields and never mutate JSON.
        origin = {**dataset_snapshot(None), **deepcopy(snapshot)}
        origin["demo_only"] = bool(origin["demo_only"] or origin["source"] == "sample"
                                   or origin["synthetic"] is True)
        return origin
    dataset_id=version.dataset_id
    if not dataset_id and version.training_run_id:
        run=db.get(TrainingRun,version.training_run_id)
        dataset_id=run.dataset_id if run else None
    return dataset_snapshot(db.get(Dataset,dataset_id) if dataset_id else None)


def annotate_summary(db,job,summary):
    if job.kind not in {"tissue_semantic","tumor_heatmap"}:return summary
    info=summary.get("model") or {}
    vid=info.get("version_id") or getattr(job,"model_version_id",None)
    origin=training_data(db,db.get(ModelVersion,vid) if vid else None)
    summary["model"]={**info,"training_data":origin}
    if origin["demo_only"]:
        summary["warnings"]=list(dict.fromkeys([*(summary.get("warnings") or []),DEMO_WARNING]))
    return summary


def active_classifier_training_data(db):
    for dep in db.scalars(select(Deployment).where(Deployment.state=="healthy",Deployment.device=="cpu")):
        version=db.get(ModelVersion,dep.model_version_id)
        model=db.get(MLModel,version.model_id) if version else None
        if model and model.task=="classification":return training_data(db,version)
    return dataset_snapshot(None)
