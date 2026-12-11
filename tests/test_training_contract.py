"""Reject incompatible training at both API and worker, without launching it."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool
from app.core.db import Base, get_db
from app.core.deps import get_current_user_optional
from app.core.errors import install_error_handlers
from app.models.entities import Dataset, DatasetItem, MLModel, ModelVersion, TrainingRun, User
from app.routers import models


def fixtures():
    engine = create_engine("sqlite://", connect_args={"check_same_thread":False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    return engine


def test_api_rejects_nontrainable_and_nonclassification_targets():
    engine = fixtures()
    with Session(engine) as db:
        user = User(username="test",password_hash="unused")
        data = Dataset(name="test",task_type="classification",item_count=2)
        db.add_all([user,data]);db.flush()
        db.add_all([DatasetItem(dataset_id=data.id,image_path="unused",label=x) for x in ["a","b"]]);db.commit()
        app=FastAPI();install_error_handlers(app);app.include_router(models.router)
        app.dependency_overrides[get_db]=lambda:db
        app.dependency_overrides[get_current_user_optional]=lambda:user
        with TestClient(app) as client:
            for task,trainable in [("instance",False),("segmentation",True),("embedding",True),("classification",False)]:
                model=MLModel(key=task+str(trainable),name=task,task=task,trainable=trainable)
                db.add(model);db.commit()
                body={"name":"bad","model_id":model.id,"dataset_id":data.id}
                response=client.post("/models/training-runs",json=body)
                assert response.status_code==422 and response.json()["error"]["code"]=="MODEL_NOT_TRAINABLE"
                assert list(db.scalars(select(TrainingRun)))==[]
            model=MLModel(key="valid",name="valid",task="classification",trainable=True);db.add(model);db.commit()
            body={"name":"valid","model_id":model.id,"dataset_id":data.id,"config":{"arch":"resnet18"}}
            data.task_type="segmentation";db.commit()
            assert client.post("/models/training-runs",json=body).json()["error"]["code"]=="DATASET_TASK_MISMATCH"
            data.task_type="classification";db.commit()
            body["config"]["arch"]="sam"
            assert client.post("/models/training-runs",json=body).status_code==422
            body["config"]["arch"]="resnet18"
            response=client.post("/models/training-runs",json=body)
            assert response.status_code==202
            saved=db.get(TrainingRun,response.json()["id"])
            assert saved.model_id==model.id and saved.state=="queued"
            assert list(db.scalars(select(ModelVersion)))==[]


def test_worker_rejects_old_or_bypassed_bad_queue_without_publishing(monkeypatch,tmp_path):
    from app import worker
    engine=fixtures();sessions=sessionmaker(engine)
    with sessions() as db:
        model=MLModel(key="sam",name="SAM",task="instance",trainable=False)
        data=Dataset(name="test",task_type="classification",item_count=2)
        db.add_all([model,data]);db.flush()
        run=TrainingRun(name="old invalid queue",model_id=model.id,dataset_id=data.id,state="running",config_json={"arch":"resnet18"})
        db.add(run);db.commit();rid=run.id
    monkeypatch.setattr(worker,"SessionLocal",sessions)
    monkeypatch.setattr(worker,"train_classifier",lambda *a,**k:(_ for _ in ()).throw(AssertionError("must not start training")))
    worker.WorkerLoop("test","cpu").run_training(rid)
    with sessions() as db:
        saved=db.get(TrainingRun,rid)
        assert saved.state=="failed" and "MODEL_NOT_TRAINABLE" in saved.error_message
        assert saved.artifact_dir is None and list(db.scalars(select(ModelVersion)))==[]
