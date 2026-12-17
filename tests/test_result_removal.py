from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.deps import get_current_user
from app.models.entities import (AnalysisReport, ArtifactSet, AuditEvent, Job,
                                 Membership, SiteSetting, Slide)
from app.routers import jobs
from app.services import portal_demo, result_removal
from test_reports import report_app


@pytest.fixture
def saved(report_app, tmp_path, monkeypatch):
    app, sessions, sid, demo_id = report_app
    app.include_router(jobs.router, prefix="/api/v1")
    user = SimpleNamespace(id="owner", is_superuser=False)
    app.dependency_overrides[get_current_user] = lambda: user
    monkeypatch.setattr(get_settings(), "results_dir", "results")
    jid = str(uuid4())
    folder = tmp_path / "results" / jid
    output = folder / "published"
    output.mkdir(parents=True)
    (output / "manifest.json").write_text("{}")
    (output / "prediction.png").write_bytes(b"test output")
    (folder / "stream-cache").mkdir()
    (folder / "stream-cache" / "tile.npy").write_bytes(b"chunk")
    with sessions() as db:
        project = db.get(Slide, sid).project_id
        db.add(Membership(project_id=project, user_id=user.id, role="researcher"))
        db.add(Job(id=jid, kind="nuclei_segmentation", state="succeeded", attempt=1,
                   artifact_dir=str(output), result_json={"kind":"nuclei_segmentation"},
                   slide_id=sid, project_id=project, created_by=user.id))
        db.flush()
        db.add(ArtifactSet(job_id=jid, attempt=1, root_dir=str(output)))
        db.commit()
    url = f"/api/v1/projects/{project}/jobs/{jid}/result"
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, sessions=sessions, project=project, sid=sid,
                              demo_id=demo_id, tmp_path=tmp_path, jid=jid, folder=folder,
                              output=output, url=url)


def test_delete_exactly_one_result_and_repeat(saved):
    s = saved
    files = [s.tmp_path / name for name in ("model.pt", "sample.tiff", "dataset.csv")]
    for f in files:
        if not f.exists():
            f.write_bytes(b"protected")
    before = [f.read_bytes() for f in files]
    response = s.client.get(s.url + "-storage")
    assert response.status_code == 200, response.text
    size = response.json()["bytes"]
    assert size > 0
    response = s.client.delete(s.url)
    assert response.status_code == 200, response.text
    assert response.json()["bytes"] == size and not s.folder.exists()
    assert [f.read_bytes() for f in files] == before
    assert s.client.delete(s.url).json()["already_deleted"]
    assert s.client.get(s.url).status_code == 409
    assert s.client.get(s.url.replace("/result", "/export")).status_code == 409
    history = s.client.get(s.url.split("/jobs/")[0] + "/jobs?state=succeeded").json()
    assert [j["id"] for j in history["items"]] == [s.demo_id]
    with s.sessions() as db:
        j = db.get(Job, s.jid)
        assert j.state == "result_deleted" and not j.result_json and not j.artifact_dir
        assert db.query(ArtifactSet).filter_by(job_id=s.jid).count() == 0
        assert db.query(AuditEvent).filter_by(action="job.result.deleted").count() == 1


@pytest.mark.parametrize("case", ["observer", "other", "running", "demo", "report",
                                  "consumer", "path", "wrong-kind", "unregistered", "extra"])
def test_protection(saved, case):
    s = saved
    with s.sessions() as db:
        j = db.get(Job, s.jid)
        if case == "observer":
            db.query(Membership).one().role = "observer"
        elif case == "other":
            j.created_by = "someone-else"
        elif case == "running":
            j.state = "running"
        elif case == "demo":
            db.get(SiteSetting, portal_demo.KEY).value_json = {"slide_id":s.sid, "jobs":{j.kind:j.id}}
        elif case == "report":
            from datetime import datetime
            db.add(AnalysisReport(slide_id=s.sid, project_id=s.project, job_ids_json=[s.jid],
                                  owner_key="owner", expires_at=datetime(9999, 1, 1)))
        elif case == "consumer":
            db.add(Job(kind=j.kind, project_id=s.project, slide_id=s.sid, state="queued",
                       input_json={"stain_source_id":s.jid}))
        elif case == "path":
            j.artifact_dir = str(s.tmp_path / "models")
        elif case == "wrong-kind":
            j.kind = "patch_index"
        elif case == "unregistered":
            db.query(ArtifactSet).delete()
        elif case == "extra":
            (s.folder / "model.pt").write_bytes(b"weight")
        db.commit()
    resp = s.client.delete(s.url)
    assert resp.status_code == (403 if case in ("observer", "other") else 409), resp.text
    assert (s.output / "prediction.png").exists()
    if case in ("report", "demo", "consumer", "unregistered"):
        assert s.client.get(s.url + "-storage").json()["blocked"]


def test_shared_raw_prediction_counted_once(saved):
    s = saved
    # Virtual stains store the same tensor in the checkpoint and published trees.
    before = s.client.get(s.url + "-storage").json()["bytes"]
    (s.output / "raw.npy").hardlink_to(s.folder / "stream-cache" / "tile.npy")
    assert s.client.get(s.url + "-storage").json()["bytes"] == before
    assert s.client.delete(s.url).json()["bytes"] == before
    assert not s.folder.exists()


def test_external_hardlink_is_protected(saved):
    s = saved
    outside = s.tmp_path / "model.bin"
    outside.write_bytes(b"protected")
    (s.output / "unexpected").hardlink_to(outside)
    assert s.client.delete(s.url).status_code == 409
    assert s.folder.exists() and outside.read_bytes() == b"protected"


def test_partial_io_failure_can_resume(saved, monkeypatch):
    s = saved
    def interrupted(path):
        (path / "published" / "prediction.png").unlink()
        raise OSError("interrupted")
    with monkeypatch.context() as patch:
        patch.setattr(result_removal.shutil, "rmtree", interrupted)
        assert s.client.delete(s.url).status_code == 503
    with s.sessions() as db:
        assert db.get(Job, s.jid).state == "result_deleting"
    assert s.client.delete(s.url).status_code == 200
    assert not s.folder.exists()
