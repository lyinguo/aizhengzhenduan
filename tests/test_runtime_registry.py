"""Runtime registration is idempotent, hash-bound, and distinct from deployment health."""
import hashlib
from types import SimpleNamespace
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from app.core.db import Base
from app.models.entities import MLModel,ModelVersion,Job,Deployment
from app.services import runtime_registry as registry


def test_registry_preserves_versions_and_binds_only_matching_actual_results(monkeypatch,tmp_path):
    engine=create_engine("sqlite://");Base.metadata.create_all(engine)
    path=tmp_path/"weights";path.write_bytes(b"checkpoint-for-contract-test")
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    item={"key":"pathmnist-test","name":"actual model","task":"classification","kind":"fine_tissue","algorithm":"actual-v1","path":str(path),"sha":digest,"source":"https://example.test/model","license":"CC BY 4.0","note":"test"}
    monkeypatch.setattr(registry,"get_settings",lambda:SimpleNamespace(research_models_enabled=True))
    monkeypatch.setattr(registry,"contracts",lambda _: [item])
    with Session(engine) as db:
        model=MLModel(key=item["key"],name="old",task="classification",trainable=True);db.add(model);db.flush()
        old=ModelVersion(model_id=model.id,version="old",source="pretrained");db.add(old)
        summary={"algorithm_version":"actual-v1","model":{"weights_sha256":digest}}
        evidence=Job(project_id="unit-project",kind="fine_tissue",state="succeeded",result_json=summary);db.add(evidence);db.commit()
        first=registry.sync_runtime_registry(db);db.commit()
        assert registry.sync_runtime_registry(db)==first
        assert len(list(db.scalars(select(MLModel))))==1 and len(list(db.scalars(select(ModelVersion))))==2
        version=db.get(ModelVersion,first[0]);runtime=version.params_json["runtime"]
        assert not model.trainable and version.weights_sha256==digest and runtime["available"]
        assert runtime["last_inference_job"]==evidence.id and not runtime["clinical_validation"]
        assert not list(db.scalars(select(Deployment)))
        new=Job(project_id="unit-project",kind="fine_tissue",state="succeeded")
        registry.bind_result_version(db,new,summary);assert new.model_version_id==version.id
        wrong=Job(project_id="unit-project",kind="virtual_shg",state="succeeded")
        registry.bind_result_version(db,wrong,summary);assert wrong.model_version_id is None
        item["sha"]="0"*64;registry.sync_runtime_registry(db)
        assert version.status=="unavailable" and not version.params_json["runtime"]["available"]
        assert version.weights_sha256 is None and db.get(ModelVersion,old.id)


def test_current_contracts_cover_five_real_research_backends():
    from app.core.config import get_settings
    settings=get_settings().model_copy(update={"hovernext_profile":"lizard-mitosis","hovernext_base_url":"http://unit-service"})
    contracts=registry.contracts(settings)
    assert {x["kind"] for x in contracts}=={"virtual_shg","virtual_her2","nuclei_segmentation","lung_segmentation","fine_tissue"}
    hover=next(x for x in contracts if x["kind"]=="nuclei_segmentation")
    assert hover["algorithm"]=="hovernext-lizard-mitosis-tiny@cpu256-center224-v1"
    assert hover["sha"].startswith("606f3f99")


def test_disabled_research_scope_creates_no_registry_entries(monkeypatch):
    monkeypatch.setattr(registry,"get_settings",lambda:SimpleNamespace(research_models_enabled=False))
    assert registry.sync_runtime_registry(None)==[]
