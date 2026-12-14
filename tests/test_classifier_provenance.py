"""Training-source warnings are preserved without editing historical prediction values."""
from copy import deepcopy
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.models.entities import Dataset,MLModel,ModelVersion,Job
from app.services.classifier_provenance import training_data,dataset_snapshot,DEMO_WARNING
from app.services.jobview import job_result
from app.services.interpretation import generate


def test_historical_synthetic_training_is_exposed_to_viewer_and_report_without_mutation():
    engine=create_engine("sqlite://");Base.metadata.create_all(engine)
    with Session(engine) as db:
        data=Dataset(name="合成组织六分类样例集",source="sample")
        model=MLModel(key="classifier",name="classifier",task="classification",trainable=True)
        db.add_all([data,model]);db.flush()
        version=ModelVersion(model_id=model.id,version="test",source="trained",dataset_id=data.id)
        db.add(version);db.flush()
        raw={"kind":"tumor_heatmap","positive_fraction":.9,"valid_cells":10,"tissue_cells":10,"model":{"version_id":version.id}}
        before=deepcopy(raw)
        job=Job(project_id="unit",kind="tumor_heatmap",state="succeeded",result_json=raw)
        view=job_result(job,db)["summary"]
        assert view["model"]["training_data"]["synthetic"] is True
        assert view["model"]["training_data"]["name"]==data.name
        assert view["positive_fraction"]==.9 and raw==before
        assert DEMO_WARNING in view["warnings"]
        interpretation=generate({"id":"slide","name":"real slide","is_synthetic":False},[view])
        assert DEMO_WARNING in interpretation["limitations"]


def test_training_snapshot_retains_source_and_never_invents_pathology_validation():
    engine=create_engine("sqlite://");Base.metadata.create_all(engine)
    with Session(engine) as db:
        data=Dataset(name="合成样例",source="sample");model=MLModel(key="test",name="test",task="classification",trainable=True)
        db.add_all([data,model]);db.flush()
        snapshot=dataset_snapshot(data)
        version=ModelVersion(model_id=model.id,version="test",source="trained",dataset_id=data.id,params_json={"training_data":snapshot})
        db.add(version);db.flush();data.name="renamed";data.source="upload"
        assert training_data(db,version)["demo_only"] is True
        assert training_data(db,version)["pathology_validation"]=="not_recorded"
        assert training_data(db,None)["source"]=="unknown"


def test_lifecycle_manifest_without_demo_flag_can_open_saved_results():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        model = MLModel(key="v6", name="classifier", task="classification")
        db.add(model)
        db.flush()
        for source, demo in [({"source": "upload", "license": "CC BY 4.0"}, False),
                             ({"synthetic": True}, True), ({"source": "sample"}, True)]:
            before = deepcopy(source)
            version = ModelVersion(model_id=model.id, version="V6", params_json={"training_data": source})
            db.add(version)
            db.flush()
            for kind in ("tissue_semantic", "tumor_heatmap"):
                job = Job(kind=kind, state="succeeded", model_version_id=version.id,
                          result_json={"model": {"version_id": version.id}, "valid_cells": 12})
                summary = job_result(job, db)["summary"]
                origin = summary["model"]["training_data"]
                assert origin["demo_only"] is demo
                assert origin["pathology_validation"] == "not_recorded"
                assert (DEMO_WARNING in summary.get("warnings", [])) is demo
                assert summary["valid_cells"] == 12
                assert version.params_json["training_data"] == before
