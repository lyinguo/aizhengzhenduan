"""Public entry resolves existing access only; API tests do not imply inference accuracy."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.db import Base, get_db
from app.core.deps import get_current_user_optional
from app.core.errors import install_error_handlers
from app.models.entities import DemoSlide, Job, Membership, Project, Slide, User
from app.routers import jobs, portal


def test_public_analysis_context_preserves_project_permissions_and_persists_real_queue(monkeypatch):
    for provider in (jobs.virtual_stain, jobs.lung, jobs.shg, jobs.fine_tissue):
        monkeypatch.setattr(provider, "available", lambda: False)
    monkeypatch.setattr(portal.tiles, "slide_levels", lambda _: {})
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        owner = User(username="researcher", password_hash="test-unused")
        outsider = User(username="outsider", password_hash="test-unused")
        project = Project(name="Public research")
        db.add_all([owner, outsider, project]); db.flush()
        member = Membership(project_id=project.id, user_id=owner.id, role="researcher")
        slide = Slide(project_id=project.id, name="test", state="ready", width0=256, height0=256)
        db.add_all([member, slide]); db.flush()
        demo = DemoSlide(slide_id=slide.id, title="test", visible=True)
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        setting = SiteSetting(key=KEY, value_json={"slide_id": slide.id, "jobs": {}})
        db.add_all([demo, setting]); db.commit()
        app = FastAPI(); install_error_handlers(app)
        app.include_router(portal.router); app.include_router(jobs.router)
        app.dependency_overrides[get_db] = lambda: db
        actor = {"user": None}
        app.dependency_overrides[get_current_user_optional] = lambda: actor["user"]
        base = f"/portal/demo/slides/{slide.id}/analysis-context"
        with TestClient(app) as client:
            assert client.get(base).status_code == 401
            actor["user"] = outsider
            assert client.get(base).status_code == 404
            actor["user"] = owner
            member.role = "observer"; db.commit()
            assert client.get(base).status_code == 403
            member.role = "researcher"; db.commit()
            context = client.get(base)
            assert context.status_code == 200
            assert context.json()["project_id"] == project.id
            assert "virtual_shg" not in {row["kind"] for row in context.json()["items"]}
            heat = next(row for row in context.json()["items"] if row["kind"] == "tumor_heatmap")
            assert "TCGACancerMaps" in heat["scope_note"]
            endpoint = f"/projects/{project.id}/slides/{slide.id}/jobs"
            body = {"kind": "tissue_mask", "device": "cpu", "scope": {"type": "rect", "geometry": {
                "min_x": 16, "min_y": 32, "max_x": 128, "max_y": 160}}}
            response = client.post(endpoint, json=body, headers={"Idempotency-Key": "one-public-entry"})
            assert response.status_code == 202
            saved = db.get(Job, response.json()["id"])
            assert saved.requested_device == "cuda"
            assert saved.slide_id == slide.id and saved.created_by == owner.id and saved.state == "queued"
            assert saved.input_json["scope"]["geometry"] == body["scope"]["geometry"]
            assert client.post(endpoint, json=body, headers={"Idempotency-Key": "one-public-entry"}).json()["id"] == saved.id
            assert len(list(db.scalars(select(Job)))) == 1
            assert client.get('/portal').json()['demo_slides'][0]['result_kinds'] == []
            saved.state = 'succeeded'; db.commit()
            assert client.get('/portal').json()['demo_slides'][0]['result_kinds'] == []
            assert client.get(f'/portal/demo/slides/{slide.id}').json()['results'] == []
            setting.value_json = {"slide_id": slide.id, "jobs": {"tissue_mask": saved.id}}
            db.commit()
            assert client.get('/portal').json()['demo_slides'][0]['result_kinds'] == ['tissue_mask']
            assert client.get(f'/portal/demo/slides/{slide.id}').json()['results'][0]['created_at'].endswith('Z')
            body["scope"]["geometry"]["max_x"] = 300
            assert client.post(endpoint, json=body).status_code == 422
            actor["user"] = None
            assert client.post(endpoint, json=body).status_code == 401
            actor["user"] = owner
            demo.visible = False; db.commit()
            assert client.get(base).status_code == 404
            demo.visible = True; slide.state = "archived"; db.commit()
            assert client.get(base).status_code == 404



def test_shg_limits_are_disclosed_and_reject_without_silent_partial_jobs(monkeypatch):
    monkeypatch.setattr(jobs.shg, "available", lambda: True)
    monkeypatch.setattr(jobs, "_device_available", lambda *_: True)
    monkeypatch.setattr(jobs.settings, "shg_max_pixels", 16_000_000)
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        owner = User(username="researcher", password_hash="test-unused")
        project = Project(name="Research limits")
        db.add_all([owner, project]); db.flush()
        db.add(Membership(project_id=project.id, user_id=owner.id, role="researcher"))
        slide = Slide(project_id=project.id, name="huge", state="ready", width0=87647, height0=74788)
        db.add(slide); db.commit()
        app = FastAPI(); install_error_handlers(app); app.include_router(jobs.router)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user_optional] = lambda: owner
        with TestClient(app) as client:
            metadata = client.get(f"/projects/{project.id}/kinds").json()["items"]
            assert next(row for row in metadata if row["kind"] == "virtual_shg")["max_region_pixels"] == 16_000_000
            endpoint = f"/projects/{project.id}/slides/{slide.id}/jobs"
            response = client.post(endpoint, json={"kind":"virtual_shg", "device":"cpu", "scope":{"type":"whole_slide"}})
            assert response.status_code == 422
            assert response.json()["error"]["details"] == {"max_region_pixels":16_000_000,"requested_pixels":87647*74788}
            assert list(db.scalars(select(Job))) == []
            body = {"kind":"virtual_shg", "device":"cpu", "scope":{"type":"rect", "geometry":{"min_x":100, "min_y":200, "max_x":2600, "max_y":2700}}}
            accepted = client.post(endpoint, json=body)
            assert accepted.status_code == 202
            saved = db.get(Job, accepted.json()["id"])
            assert saved.state == "queued" and saved.input_json["scope"]["geometry"] == body["scope"]["geometry"]
            body["scope"]["geometry"]["max_x"] = 87647
            response = client.post(endpoint, json=body)
            assert response.status_code == 422 and len(list(db.scalars(select(Job)))) == 1
