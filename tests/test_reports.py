"""API regressions for report ownership, scope, persistence and export formats."""
from datetime import timedelta
import json
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import numpy as np
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
import tifffile

from app.core.db import Base, get_db
from app.core.errors import install_error_handlers
from app.models.entities import AnalysisReport, DemoSlide, Job, Project, Slide, utcnow
from app.routers import portal, reports as report_routes
from app.services import reports as report_service
from app.services.analysis.base import OverlayWriter
from app.core.config import get_settings


@pytest.fixture
def report_app(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "data_root", tmp_path)
    monkeypatch.setattr(settings, "report_llm_base_url", "")
    monkeypatch.setattr(settings, "report_llm_model", "")
    engine = create_engine("sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(report_service, "SessionLocal", sessions)
    slide_id, project_id, job_id = [str(uuid4()) for _ in range(3)]
    image = np.full((20, 40, 3), [210, 140, 180], dtype=np.uint8)
    image[:, 20:] = [140, 150, 210]
    path = tmp_path / "sample.tiff"
    tifffile.imwrite(path, image, photometric="rgb")
    artifact = tmp_path / "result"
    writer = OverlayWriter(artifact, 4, 2, 0)
    writer.build_from_top(np.array([[1, 1, 2, 2], [1, 1, 2, 2]], dtype=np.uint8))
    overlay = writer.manifest({"type": "classes", "downsample": 10,
                               "palette": {"1": "#ff0000", "2": "#0000ff"},
                               "legend": [{"key": "1", "label": "A", "color": "#ff0000"}, {"key": "2", "label": "B", "color": "#0000ff"}]})
    (artifact / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    with sessions() as db:
        db.add(Project(id=project_id, name="test project", is_demo=True))
        db.add(Slide(id=slide_id, project_id=project_id, name="测试切片", state="ready", width0=40, height0=20,
                     source_path=str(path), mpp_x=0.25, mpp_y=0.25, tags=[]))
        db.add(DemoSlide(slide_id=slide_id, title="Demo A", organ_code="lung", visible=True))
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": slide_id, "jobs": {"tissue_semantic": job_id}}))
        db.add(Job(id=job_id, project_id=project_id, slide_id=slide_id, kind="tissue_semantic", state="succeeded",
                   artifact_dir=str(artifact), input_json={}, result_json={"kind": "tissue_semantic"}))
        db.commit()
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(report_routes.router, prefix="/api/v1")
    app.include_router(portal.router, prefix="/api/v1")
    def get_session():
        with sessions() as db:
            yield db
    app.dependency_overrides[get_db] = get_session
    yield app, sessions, slide_id, job_id
    engine.dispose()


def create(client, slide_id, job_id, **extra):
    return client.post("/api/v1/reports", json={"slide_id": slide_id, "job_ids": [job_id], **extra})


def test_localized_report_api_and_exports_keep_the_original_record(report_app, monkeypatch):
    from copy import deepcopy
    app, sessions, slide_id, job_id = report_app
    client = TestClient(app)
    report_id = create(client, slide_id, job_id).json()["id"]
    report_service.process_report(report_id)
    with sessions() as db:
        original = deepcopy(db.get(AnalysisReport, report_id).result_json)
    def localize(db, owner, data, language):
        result = deepcopy(data)
        result.update(language=language, title="Research report", narrative="Saved model evidence requires review.",
                      disclaimer="Research use only.", clinical_context="")
        for evidence in result["evidence"]:
            evidence["caption"] = "Saved model evidence"
            if evidence.get("selection"):
                evidence["selection"].update(description="Selected native window", limitation="Predictions require review")
        return result
    monkeypatch.setattr(report_routes, "localize_report", localize)
    localized = client.get(f"/api/v1/reports/{report_id}", params={"language": "en"})
    assert localized.status_code == 200 and localized.json()["result"]["title"] == "Research report"
    for format, magic in [("md", b"# Research report"), ("html", b"<!doctype html>"), ("pdf", b"%PDF-")]:
        response = client.get(f"/api/v1/reports/{report_id}/export", params={"format": format, "language": "en"})
        assert response.status_code == 200 and response.content.startswith(magic)
        if format == "html": assert b'lang="en"' in response.content
    with sessions() as db:
        assert db.get(AnalysisReport, report_id).result_json == original
    assert client.get(f"/api/v1/reports/{report_id}").json()["result"]["title"] == original["title"]


def test_report_queue_evidence_and_all_exports(report_app):
    app, sessions, slide_id, job_id = report_app
    client = TestClient(app)
    scope = {"type": "roi", "geometry": {"min_x": 20, "min_y": 0, "max_x": 40, "max_y": 20}}
    response = create(client, slide_id, job_id, scope=scope, clinical_context="<script>alert(1)</script> 示例资料")
    assert response.status_code == 202
    report_id = response.json()["id"]
    assert response.json()["state"] == "queued"
    assert "lamina_report_session" in client.cookies
    report_service.process_report(report_id)
    detail = client.get(f"/api/v1/reports/{report_id}").json()
    assert detail["state"] == "succeeded", detail
    result = detail["result"]
    assert result["engine"] == "rule-based-v1"
    assert result["scope"] == scope
    assert result["interpretation"]["findings"][0]["detail"].endswith("B 100.0%")
    assert result["evidence"][0]["geometry"] == scope["geometry"]
    assert result["evidence"][0]["selection"]["source_job_id"] == job_id
    assert result["evidence"][0]["selection"]["method"] == "native_prediction_window_max_v1"
    evidence = client.get(f"/api/v1/reports/{report_id}/evidence/0.png")
    assert evidence.status_code == 200 and evidence.content.startswith(b"\x89PNG")
    for extension, magic in (("pdf", b"%PDF"), ("html", b"<!doctype html>"), ("md", "# 科研辅助分析报告".encode())):
        exported = client.get(f"/api/v1/reports/{report_id}/export", params={"format": extension})
        assert exported.status_code == 200
        assert exported.content.startswith(magic)
        assert f".{extension}" in exported.headers["content-disposition"]
        if extension == "html":
            assert b"<script>alert(1)</script>" not in exported.content
            assert b"&lt;script&gt;" in exported.content
            assert b"data:image/png;base64," in exported.content
            assert job_id.encode() in exported.content
    assert client.get("/api/v1/reports", params={"slide_id": slide_id}).json()["items"][0]["id"] == report_id
    with sessions() as db:
        assert db.get(AnalysisReport, report_id).state == "succeeded"


def test_report_progress_visible_between_phases_without_publishing_drafts(report_app, monkeypatch):
    app, _, slide_id, job_id = report_app
    client = TestClient(app)
    created = create(client, slide_id, job_id).json()
    url = f"/api/v1/reports/{created['id']}"
    assert created["state"] == "queued" and created["progress"] is None
    seen = []

    def observe(name):
        original = getattr(report_service, name)

        def run(*args, **kwargs):
            current = client.get(url).json()
            assert current["state"] == "running" and current["result"] is None
            assert current["elapsed_seconds"] >= 0
            seen.append(current["progress"])
            return original(*args, **kwargs)

        monkeypatch.setattr(report_service, name, run)

    for name in ("scoped_summaries", "select_evidence", "measurement_rows"):
        observe(name)
    report_service.process_report(created["id"])
    detail = client.get(url).json()
    assert detail["state"] == "succeeded" and detail["progress"] is None
    assert "progress" not in detail["result"]
    assert [step["stage"] for step in seen] == ["statistics", "evidence", "saving"]
    assert seen[1] == {"stage": "evidence", "done": 0, "total": 1}


def test_other_browser_cannot_read_or_export_reports(report_app):
    app, _, slide_id, job_id = report_app
    first, second = TestClient(app), TestClient(app)
    report_id = create(first, slide_id, job_id).json()["id"]
    report_service.process_report(report_id)
    assert second.get(f"/api/v1/reports/{report_id}").status_code == 404
    assert second.get(f"/api/v1/reports/{report_id}/export").status_code == 404
    assert second.get(f"/api/v1/reports/{report_id}/evidence/0.png").status_code == 404
    assert second.get("/api/v1/reports", params={"slide_id": slide_id}).json()["items"] == []


def test_local_generation_defers_before_loading_when_host_memory_is_low(report_app, monkeypatch):
    from types import SimpleNamespace
    app, _, slide_id, job_id = report_app
    client = TestClient(app)
    report_id = create(client, slide_id, job_id).json()["id"]
    url = f"/api/v1/reports/{report_id}"
    settings = get_settings()
    monkeypatch.setattr(settings, "report_llm_local", True)
    monkeypatch.setattr(settings, "report_llm_model", "qa")
    monkeypatch.setattr(settings, "report_llm_base_url", "http://local-model")
    monkeypatch.setattr(settings, "report_llm_min_available_mib", 3584)
    ram = SimpleNamespace(available=2700 * 1024**2)
    monkeypatch.setattr(report_service.psutil, "virtual_memory", lambda: ram)
    assert report_service.process_report(report_id) is False
    waiting = client.get(url).json()
    assert waiting["state"] == "queued" and waiting["progress"]["stage"] == "memory"
    assert waiting["result"] is None
    ram.available = 4000 * 1024**2
    calls = []
    def check_invocation(*args, **kwargs):
        calls.append(client.get(url).json()["progress"]["stage"])
        raise report_service.ReportGenerationError("test termination")
    monkeypatch.setattr(report_service, "generate_report", check_invocation)
    report_service.process_report(report_id)
    assert calls == ["narrative"]


def test_old_report_retained_until_owner_deletes_it(report_app):
    app, sessions, slide_id, job_id = report_app
    client = TestClient(app)
    report_id = create(client, slide_id, job_id).json()["id"]
    url = f"/api/v1/reports/{report_id}"
    assert client.delete(url).status_code == 409
    with sessions() as db:
        row = db.get(AnalysisReport, report_id)
        row.created_at = utcnow() - timedelta(days=30)
        row.expires_at = utcnow() - timedelta(days=29)
        db.commit()
    report_service.process_report(report_id)
    assert TestClient(app).delete(url).status_code == 404
    assert client.get(url).json()["expires_at"] is None
    assert client.get(url + "/export").status_code == 200
    assert client.get(url + "/evidence/0.png").status_code == 200
    assert client.get("/api/v1/reports", params={"slide_id": slide_id}).json()["items"][0]["id"] == report_id
    assert client.delete(url).status_code == 200
    assert not report_service.report_directory(report_id).exists()
    assert client.delete(url).status_code == 404
    assert client.get(f"/api/v1/reports/{report_id}").status_code == 404
    assert client.get(f"/api/v1/reports/{report_id}/export").status_code == 404
    assert client.get("/api/v1/reports", params={"slide_id": slide_id}).json()["items"] == []


def test_report_history_pagination_and_deletion_preserve_budget(report_app, monkeypatch):
    app, sessions, slide_id, job_id = report_app
    client = TestClient(app)
    monkeypatch.setattr(get_settings(), "report_max_per_hour", 2)
    first, second = [create(client, slide_id, job_id, clinical_context="private").json()["id"] for _ in range(2)]
    params = {"slide_id": slide_id, "limit": 1}
    page = client.get("/api/v1/reports", params=params).json()
    assert page["next_offset"] == 1 and page["retention_hours"] is None
    last = client.get("/api/v1/reports", params={**params, "offset": 1}).json()
    assert last["next_offset"] is None
    assert {page["items"][0]["id"], last["items"][0]["id"]} == {first, second}
    report_service.process_report(second)
    url = f"/api/v1/reports/{second}"
    assert client.delete(url).status_code == 200
    assert client.get(url).status_code == 404
    assert create(client, slide_id, job_id).status_code == 429
    with sessions() as db:
        marker = db.get(AnalysisReport, second)
        assert not (marker.slide_id or marker.job_ids_json or marker.result_json or marker.clinical_context)
        assert db.get(Job, job_id).state == "succeeded"


def test_unpublished_slide_loses_public_report_access(report_app):
    app, sessions, slide_id, job_id = report_app
    client = TestClient(app)
    report_id = create(client, slide_id, job_id).json()["id"]
    with sessions() as db:
        demo = db.query(DemoSlide).filter_by(slide_id=slide_id).one()
        demo.visible = False
        db.commit()
    assert client.get(f"/api/v1/reports/{report_id}").status_code in (401, 404)


def test_invalid_foreign_results_and_scopes_are_rejected(report_app):
    app, _, slide_id, job_id = report_app
    client = TestClient(app)
    assert create(client, slide_id, str(uuid4())).status_code == 404
    assert create(client, slide_id, job_id, scope={"type": "roi", "geometry": {}}).status_code == 422
    assert client.post(f"/api/v1/portal/demo/slides/{slide_id}/statistics", json={"job_ids": [str(uuid4())]}).status_code == 404


def test_real_saved_nuclear_area_is_returned_by_public_detail_and_roi_api(report_app):
    from pathlib import Path
    app, sessions, slide_id, job_id = report_app
    with sessions() as db:
        job = db.get(Job, job_id)
        job.kind = "nuclei_segmentation"
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        db.get(SiteSetting, KEY).value_json = {"slide_id": slide_id, "jobs": {job.kind: job_id}}
        root = Path(job.artifact_dir)
        (root / "manifest.json").write_text(json.dumps({"vector": "nuclei.json"}))
        (root / "nuclei.json").write_text(json.dumps({"types": [{"key": "a", "label": "A"}, {"key": "b", "label": "B"}],
            "instances": [{"type": "a", "area_px": 10, "centroid": [5, 5]}, {"type": "b", "area_px": 90, "centroid": [30, 5]}]}))
        db.commit()
    client = TestClient(app)
    detail = client.get(f"/api/v1/portal/demo/slides/{slide_id}")
    assert detail.status_code == 200
    assert detail.json()["results"][0]["summary"]["total_nuclear_area_px"] == 100
    response = client.post(f"/api/v1/portal/demo/slides/{slide_id}/statistics", json={"job_ids": [job_id],
        "scope": {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 20, "max_y": 20}}})
    assert response.status_code == 200
    nuclear = response.json()["items"][0]
    assert nuclear["total_nuclear_area_px"] == 10
    assert nuclear["nuclei_area_distribution"][0]["percent"] == 100


def test_reports_do_not_adopt_later_workbench_jobs(report_app):
    app, sessions, slide_id, job_id = report_app
    client = TestClient(app)
    with sessions() as db:
        other = str(uuid4())
        db.add(Job(id=other, project_id=db.get(Job, job_id).project_id, slide_id=slide_id,
                   kind="tissue_semantic", state="succeeded"))
        db.commit()
    assert create(client, slide_id, other).status_code == 404
    report_id = client.post("/api/v1/reports", json={"slide_id": slide_id}).json()["id"]
    with sessions() as db:
        assert db.get(AnalysisReport, report_id).job_ids_json == [job_id]


def test_catalog_search_organ_filter_and_roi_statistics_api(report_app):
    app, _, slide_id, job_id = report_app
    client = TestClient(app)
    assert client.get("/api/v1/portal/demo/slides", params={"q": "DEMO", "organ": "lung"}).json()["total"] == 1
    assert client.get("/api/v1/portal/demo/slides", params={"q": "missing"}).json()["total"] == 0
    assert client.get("/api/v1/portal/demo/slides", params={"organ": "breast"}).json()["total"] == 0
    response = client.post(f"/api/v1/portal/demo/slides/{slide_id}/statistics", json={"job_ids": [job_id],
        "scope": {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 20, "max_y": 20}}})
    assert response.status_code == 200
    assert response.json()["items"][0]["distribution"][0]["label"] == "A"


def test_missing_native_result_does_not_silently_insert_a_center_crop(report_app):
    from pathlib import Path
    app, sessions, slide_id, job_id = report_app
    with sessions() as db:
        artifact = Path(db.get(Job, job_id).artifact_dir)
        manifest = json.loads((artifact / "manifest.json").read_text())
        (artifact / "overlay" / str(manifest["overlay"]["max_level"]) / "0_0.png").unlink()
    client = TestClient(app)
    report_id = create(client, slide_id, job_id).json()["id"]
    report_service.process_report(report_id)
    result = client.get(f"/api/v1/reports/{report_id}").json()
    assert result["state"] == "succeeded"
    assert result["result"]["evidence"] == []
    assert result["result"]["evidence_notes"][0]["job_id"] == job_id
