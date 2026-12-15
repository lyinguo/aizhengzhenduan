"""Catalog selection uses persisted metadata. These tests run no inference."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, func
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.db import Base, get_db
from app.models.entities import DemoSlide, Deployment, Job, ModelVersion, SiteSetting, Slide
from app.routers import portal
from app.services import portal_cards


def test_five_cards_keep_history_separate_and_never_submit(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    kind = "tissue_semantic"
    current = {"model_version_id": "v1", "version": "reviewed", "state": "installed"}
    monkeypatch.setattr(portal_cards, "public_bindings", lambda db, env: {
        "items": [{"kind": kind, "current": current},
                  {"kind": "virtual_her2", "current": {"model_version_id": "v2", "version": "new"}},
                  {"kind": "fine_tissue", "current": current}],
    })
    with Session(engine) as db:
        db.add(ModelVersion(id="v1", model_id="classifier", version="reviewed"))
        db.add(Deployment(name="CPU", endpoint="local", model_version_id="v1", state="healthy",
                          health_json={"version_id": "v1", "healthy": True,
                                       "checks": {"load": True, "inference": True}}))
        db.add(SiteSetting(key="model_indications", value_json={
            kind: {"v1": "confirmed"}, "virtual_her2": {"v1": "previous indication"}}))
        for i, sid in enumerate(["hidden", "archived", "first", "second"]):
            db.add(Slide(id=sid, name=sid, project_id="p", state="archived" if sid == "archived" else "ready"))
            db.add(DemoSlide(slide_id=sid, order_index=i, title=sid, visible=sid != "hidden"))

        def result(id, sid, version, task=kind, scope="whole_slide", state="succeeded"):
            db.add(Job(id=id, project_id="p", slide_id=sid, kind=task, state=state,
                       model_version_id=version, input_json={"scope": {"type": scope}}))

        result("hidden", "hidden", "v1")
        result("archived", "archived", "v1")
        result("other", "first", "old")
        result("current-roi", "first", "v1", scope="rect")
        result("current-whole", "second", "v1")
        result("newer-roi", "second", "v1", scope="rect")
        result("unversioned", "first", None, "virtual_her2")
        result("failed", "first", "v2", "virtual_her2", state="failed")
        result("different", "first", "v1", "fine_tissue")
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": "second", "jobs": {kind: "current-whole"}}))
        db.commit()
        api = FastAPI()
        api.include_router(portal.router)
        api.dependency_overrides[get_db] = lambda: db
        with TestClient(api) as client:
            response = client.get("/portal/model-cards")
            assert response.status_code == 200
            cards = response.json()["items"]
        assert [item["kind"] for item in cards] == [
            kind, "virtual_shg", "nuclei_segmentation", "virtual_her2", "tumor_heatmap"]
        assert cards[0]["version"] == "reviewed" and cards[0]["model_id"] == "classifier"
        assert cards[0]["status"] == "load_verified" and cards[0]["indication"] == "confirmed"
        assert [item["job_id"] for item in cards[0]["examples"]] == ["current-whole"]
        assert all(item["current"] for item in cards[0]["examples"])
        assert cards[1]["status"] == "not_loaded" and not cards[1]["examples"]
        assert cards[3]["indication"] is None and cards[3]["status"] == "on_demand"
        assert cards[3]["examples"] == []
        assert db.scalar(select(func.count(Job.id))) == 9
        result("workbench-newer", "second", "v1")
        db.commit()
        assert portal_cards.model_cards(db)["items"][0]["examples"] == cards[0]["examples"]
        import pytest
        from app.core.errors import AppError
        from app.routers.admin import put_setting
        for task, jid in [(kind, "current-roi"), ("virtual_her2", "current-whole"), (kind, "missing")]:
            with pytest.raises(AppError):
                put_setting(KEY, None, db, {"slide_id": "second", "jobs": {task: jid}})
        assert portal_cards.model_cards(db)["items"][0]["examples"] == cards[0]["examples"]
        db.get(Job, "current-whole").state = "failed"
        db.commit()
        assert not portal_cards.model_cards(db)["items"][0]["examples"]
        put_setting(KEY, None, db, {"slide_id": "second", "jobs": {kind: "workbench-newer"}})
        assert portal_cards.model_cards(db)["items"][0]["examples"][0]["job_id"] == "workbench-newer"
        put_setting(KEY, None, db, {})
        assert not portal_cards.model_cards(db)["items"][0]["examples"]


def test_status_does_not_treat_weights_as_a_loaded_model():
    status = portal_cards._status
    current = {"model_version_id": "v", "verification": "weights-sha256"}
    assert status(current, None) == "on_demand"
    assert status(current, Deployment(state="error")) == "error"
    assert status(current, Deployment(state="healthy", health_json={"checks": {"weights": True}})) == "on_demand"
    assert status({"verification": "service-identity"}, None) == "online"
    assert status({"state": "published"}, None) == "published"
