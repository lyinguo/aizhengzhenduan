"""Hardware, actual loading and a finite smoke prediction are distinct checks."""
import numpy as np
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.models.entities import MLModel, ModelVersion, Deployment, Worker, utcnow
from app.services import inference, execution_devices


def fixture(tmp_path):
    engine=create_engine("sqlite://");Base.metadata.create_all(engine)
    db=Session(engine)
    model=MLModel(key="test",name="test",task="classification",trainable=True)
    db.add(model);db.flush()
    weights=tmp_path/"test.pt";weights.write_bytes(b"invalid-but-existing")
    version=ModelVersion(model_id=model.id,version="test",source="trained",weights_path=str(weights),params_json={"labels":["a","b"]})
    db.add(version);db.flush()
    dep=Deployment(model_version_id=version.id,name="test",device="cpu",state="healthy",endpoint="unused")
    db.add(dep);db.commit()
    return db,dep


def test_existing_cuda_file_is_not_healthy_on_cpu_runtime(tmp_path,monkeypatch):
    db,dep=fixture(tmp_path);dep.device="cuda"
    db.add(Worker(name="fake-old-claim",kind="analysis",device="cuda",state="ready",last_heartbeat_at=utcnow()));db.commit()
    monkeypatch.setattr(execution_devices,"runtime_supports",lambda device:device=="cpu")
    monkeypatch.setattr(inference,"load_bundle",lambda *a:(_ for _ in ()).throw(AssertionError("must not load unsupported device")))
    health=inference.check_deployment(db,dep)
    assert not health["healthy"] and not health["checks"]["device"] and "CUDA" in health["reason"]
    assert inference.active_deployment(db) is None
    db.close()


def test_existing_corrupt_weights_fail_loading(tmp_path):
    db,dep=fixture(tmp_path)
    health=inference.check_deployment(db,dep)
    assert not health["healthy"] and health["checks"]["weights"] and not health["checks"]["load"]
    db.close()


def test_smoke_inference_must_be_finite_and_probability_shaped(tmp_path,monkeypatch):
    db,dep=fixture(tmp_path)
    class Bundle:
        def predict_proba(self,images):return np.array([[np.nan,0.]])
    monkeypatch.setattr(inference,"load_bundle",lambda *a:(Bundle(),["a","b"],{}))
    health=inference.check_deployment(db,dep)
    assert not health["healthy"] and health["checks"]["load"] and not health["checks"]["inference"]
    db.close()


def test_health_passes_only_after_actual_smoke_call(tmp_path,monkeypatch):
    db,dep=fixture(tmp_path);calls=[]
    class Bundle:
        def predict_proba(self,images):calls.append(images[0].shape);return np.array([[.3,.7]])
    monkeypatch.setattr(inference,"load_bundle",lambda *a:(Bundle(),["a","b"],{}))
    health=inference.check_deployment(db,dep)
    assert health["healthy"] and all(health["checks"].values()) and calls==[(224,224,3)]
    assert health["schema_version"]==2
    db.close()
