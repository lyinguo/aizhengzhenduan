"""Exercise the assembled API without running the production startup hooks."""
from datetime import timedelta
import secrets

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.db import Base, get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.entities import DemoSlide, Job, RevokedSession, SiteSetting, Slide, User, utcnow


@pytest.fixture
def session_api():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    password = secrets.token_urlsafe(18)
    with Session(engine) as db:
        db.add(User(username="reader", password_hash=hash_password(password)))
        db.commit()

    def get_test_db():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = get_test_db
    client = TestClient(app, base_url="http://testserver/api/v1/")
    try:
        yield client, engine, {"username": "reader", "password": password}
    finally:
        client.close()
        app.dependency_overrides.pop(get_db)
        engine.dispose()


def test_admin_results_disk(session_api, tmp_path, monkeypatch):
    from types import SimpleNamespace
    from app.core.config import get_settings
    from app.routers import admin

    client, engine, credentials = session_api
    assert client.get("admin/overview").status_code == 401
    with Session(engine) as db:
        db.scalar(select(User)).is_superuser = True
        db.commit()
    token = client.post("auth/login", json=credentials).json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    settings = get_settings()
    monkeypatch.setattr(settings, "data_root", tmp_path)
    monkeypatch.setattr(settings, "results_dir", "analysis")
    monkeypatch.setattr(settings, "wsi_streaming_disk_reserve_bytes", 10)
    settings.results_path.mkdir()
    usage = admin.shutil.disk_usage(settings.results_path)
    snapshot = client.get("admin/overview").json()["results_disk"]
    assert snapshot["total_bytes"] == usage.total and snapshot["free_bytes"] > 0

    def measure(path):
        assert path == tmp_path / "analysis"
        return SimpleNamespace(total=100, used=75, free=20)

    monkeypatch.setattr(admin.shutil, "disk_usage", measure)
    assert client.get("admin/overview").json()["results_disk"] == {
        "total_bytes": 100, "used_bytes": 75, "free_bytes": 20,
        "system_reserved_bytes": 5, "safety_reserve_bytes": 10,
    }

    def unavailable(path):
        raise OSError("unavailable")

    monkeypatch.setattr(admin.shutil, "disk_usage", unavailable)
    overview = client.get("admin/overview").json()
    assert overview["results_disk"] is None and overview["users"] == 1


def test_signed_out_access(session_api):
    client, _, credentials = session_api
    for path in ("portal", "portal/model-cards", "portal/demo/slides"):
        assert client.get(path).status_code == 200, path
    for path in ("reports/demo", "lifecycle/portal-models", "lifecycle/training-options",
                 "portal/demo/slides/demo/analysis-context", "notifications/jobs", "auth/me", "projects"):
        assert client.get(path).status_code == 401, path
    for path in ("portal/demo/slides/demo/interpret", "translations", "lifecycle/training",
                 "projects/p/slides/demo/jobs", "lifecycle/releases"):
        assert client.post(path, json={}).status_code == 401, path
    assert client.post("portal/demo/slides/demo/statistics", json={}).status_code == 404
    assert client.post("auth/login", json={**credentials, "password": "incorrect"}).status_code == 401
    assert client.get("portal", headers={"Authorization": "Bearer invalid"}).status_code == 200


def test_only_visible_ready_demo_media_and_saved_results(session_api, tmp_path, monkeypatch):
    import numpy as np
    import tifffile
    from app.services import tiles

    client, engine, _ = session_api
    monkeypatch.setattr(tiles.settings, "data_root", tmp_path)
    source = tmp_path / "public.tiff"
    tifffile.imwrite(source, np.zeros((64, 64, 3), dtype=np.uint8), photometric="rgb")
    with Session(engine) as db:
        db.add(SiteSetting(key="internal", value_json={"note": "not public"}))
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": "visible", "jobs": {"tissue_semantic": "visible"}}))
        for sid in ("visible", "hidden", "archived", "private"):
            db.add(Slide(id=sid, name=sid, project_id="p", source_path=str(source),
                         width0=64, height0=64, state="archived" if sid == "archived" else "ready"))
            if sid != "private":
                db.add(DemoSlide(slide_id=sid, title=sid, visible=sid != "hidden"))
            db.add(Job(id=sid, project_id="p", slide_id=sid, kind="tissue_semantic", state="succeeded",
                       result_json={"model": {"weights_path": "/internal/weights.pth"}}))
        db.add(Job(id="index", project_id="p", slide_id="visible", kind="patch_index", state="succeeded"))
        db.add(Job(id="pending", project_id="p", slide_id="visible", kind="virtual_shg", state="running"))
        db.add(Job(id="workbench", project_id="p", slide_id="visible", kind="tissue_semantic", state="succeeded"))
        db.commit()
    assert "internal" not in client.get("portal").json()["settings"]
    assert [s["id"] for s in client.get("portal/demo/slides").json()["items"]] == ["visible"]
    base = "portal/demo/slides/visible"
    detail = client.get(base).json()
    assert [r["job_id"] for r in detail["results"]] == ["visible"]
    assert str(source) not in str(detail)
    assert "weights_path" not in str(detail)
    stats = client.post(base + "/statistics", json={"job_ids": ["visible"]})
    assert stats.status_code == 200 and "weights_path" not in stats.text
    for suffix in ("/thumbnail", "/tiles/0/0_0.jpg"):
        assert client.get(base + suffix).content.startswith(b"\xff\xd8")
    for sid in ("hidden", "archived", "private"):
        for suffix in ("", "/thumbnail", "/tiles/0/0_0.jpg", "/dzi"):
            assert client.get("portal/demo/slides/" + sid + suffix).status_code == 404
        assert client.post(base + "/statistics", json={"job_ids": [sid]}).status_code == 404
    assert client.post(base + "/statistics", json={"job_ids": ["workbench"]}).status_code == 404
    for jid in ("hidden", "archived", "private", "index", "pending", "workbench"):
        for suffix in ("/vector", "/overlay/0/0_0.png"):
            assert client.get("portal/demo/jobs/" + jid + suffix).status_code == 404


def test_static_overview_only_contains_published_synthetic_result(session_api, tmp_path, monkeypatch):
    import json
    import numpy as np
    import tifffile
    from app.services import demo_snapshot as snapshot, tiles, portal_demo
    from app.services.dataset_versions import sha

    client, engine, _ = session_api
    monkeypatch.setattr(tiles.settings, "data_root", tmp_path)
    source = tmp_path / "test.tif"
    tifffile.imwrite(source, np.zeros((64, 64, 3), dtype=np.uint8), photometric="rgb")
    digest = sha(source)
    target = tmp_path / "public"
    target.mkdir()
    monkeypatch.setattr(snapshot, "ROOT", target)
    monkeypatch.setattr(snapshot, "SessionLocal", lambda: Session(engine))
    monkeypatch.setenv("DEMO_STATIC_SHA256", digest)
    monkeypatch.setattr(snapshot, "schedule", lambda: None)
    index = target / "index.json"
    with Session(engine) as db:
        db.add(SiteSetting(key=portal_demo.KEY, value_json={"slide_id":"example","jobs":{"tissue_semantic":"public"}}))
        slide = Slide(id="example", name="example", project_id="p", source_path=str(source), source_sha256=digest,
                      width0=64, height0=64, state="ready", is_demo=False)
        db.add(slide)
        db.add(DemoSlide(slide_id="example", title="Example", visible=True))
        for name in ("public", "unpublished"):
            db.add(Job(id=name, project_id="p", slide_id="example", kind="tissue_semantic",
                       state="succeeded", result_json={"weights_path":"/private/path"}))
        db.commit()
        snapshot.refresh()
        assert not index.exists()
        slide.is_demo = True
        db.commit()
        assert snapshot.build(db, "bad-digest", target) is None
        stale = target / "contours.json"
        stale.write_text("old generation")
        snapshot.refresh()
        assert not stale.exists()
        content = index.read_text(encoding="utf-8")
        data = json.loads(content)
        assert [r["job_id"] for r in data["detail"]["results"]] == ["public"]
        assert data["assets"]["base/0/0_0"].startswith("data:image/jpeg;base64,")
        assert "/private/path" not in content and str(source) not in content and "unpublished" not in content
        monkeypatch.delenv("DEMO_STATIC_SHA256")
        snapshot.startup()
        assert not index.exists()
        monkeypatch.setenv("DEMO_STATIC_SHA256", digest)
        snapshot.refresh()
        assert index.exists()
        db.get(SiteSetting, portal_demo.KEY).value_json = {}
        snapshot.commit_change(db)
        assert not index.exists()
        snapshot.refresh()
        assert not index.exists()


def test_menu_publication_authorization_validation_and_visibility(session_api):
    from app.services.portal_menu import _LEGACY

    client, engine, credentials = session_api
    path = "admin/portal/settings/nav"
    login = client.post("auth/login", json=credentials).json()
    headers = {"Authorization": "Bearer " + login["access_token"]}
    assert client.put(path, json={"value": []}).status_code == 401
    assert client.put(path, headers=headers, json={"value": []}).status_code == 403
    with Session(engine) as db:
        db.query(User).one().is_superuser = True
        db.add(SiteSetting(key="nav", value_json=_LEGACY))
        db.commit()

    def live():
        return client.get("portal").json()["settings"]["nav"]

    def save(value):
        return client.put(path, headers=headers, json={"value": value})

    assert [r["href"] for r in live()] == ["#models", "#coverage", "/console"]
    menu = [{"label": "标注", "href": "#annotations", "visible": True},
            {"label": "管理", "href": "/console", "visible": False},
            {"label": "帮助", "href": "https://example.org/help", "visible": True}]
    assert save(menu).status_code == 200
    assert live() == [menu[0], menu[2]]
    assert client.get("admin/portal", headers=headers).json()["raw"]["settings"]["nav"] == menu
    for invalid in ({}, [{"label": " ", "href": "/"}], [menu[0], menu[0]],
                    [{**menu[0], "visible": "false"}], [None]):
        assert save(invalid).status_code == 422
    for bad in ("javascript:alert(1)", "//example.org", "https://user@example.org", "https://bad:abc",
                "data:text/html,x", "https:///nohost", "/#unknown", "https://x\\path"):
        assert save([{"label":"链接", "href":bad}]).status_code == 422
    assert live() == [menu[0], menu[2]]
    assert save([]).status_code == 200 and live() == []
    assert save(_LEGACY).status_code == 200 and len(live()) == 5


def test_logout_revokes_only_this_session(session_api):
    client, engine, credentials = session_api
    first, second = [client.post("auth/login", json=credentials).json()["access_token"] for _ in range(2)]
    assert first != second
    auth = {"Authorization": "Bearer " + first}
    assert client.get("auth/me", headers=auth).json()["user"]["username"] == "reader"
    catalog = client.get("portal/demo/slides", headers=auth)
    assert catalog.status_code == 200 and "no-store" in catalog.headers["cache-control"]
    assert client.get("portal/demo/slides", params={"access_token": first}).status_code == 200
    assert client.post("auth/logout", headers=auth).status_code == 200
    for path in ("auth/me", "projects", "reports/demo"):
        assert client.get(path, headers=auth).status_code == 401
    assert client.get("auth/me", params={"access_token": first}).status_code == 401
    assert client.get("portal/demo/slides", headers=auth).status_code == 200
    assert client.get("auth/me", headers={"Authorization": "Bearer " + second}).status_code == 200
    with Session(engine) as db:
        revoked = db.scalars(select(RevokedSession)).one()
        assert len(revoked.fingerprint) == 64 and revoked.expires_at > utcnow()


def test_expiry_and_disabled_user(session_api):
    client, engine, credentials = session_api
    with Session(engine) as db:
        user = db.scalars(select(User)).one()
        expired = create_access_token(user.id, {"exp": 1})
        assert client.get("auth/me", headers={"Authorization": "Bearer " + expired}).status_code == 401
        db.add(RevokedSession(fingerprint="expired", expires_at=utcnow() - timedelta(days=1)))
        db.commit()
        token = client.post("auth/login", json=credentials).json()["access_token"]
        assert db.get(RevokedSession, "expired") is None
        user.is_active = False
        db.commit()
    assert client.get("auth/me", headers={"Authorization": "Bearer " + token}).status_code == 401
    assert client.post("auth/login", json=credentials).status_code == 401


@pytest.mark.parametrize("role,own,other", [
    ("observer", False, False), ("researcher", True, False), ("admin", True, True),
])
def test_project_controls_follow_role_and_job_owner(session_api, role, own, other):
    from app.models.entities import Membership, Project

    client, engine, credentials = session_api
    with Session(engine) as db:
        user = db.scalar(select(User).where(User.username == "reader"))
        db.add(Project(id="p", name="test"))
        db.add(Membership(project_id="p", user_id=user.id, role=role))
        db.add(Slide(id="s", project_id="p", name="slide", state="pending"))
        for jid, creator in (("own", user.id), ("other", "different-user")):
            db.add(Job(id=jid, project_id="p", slide_id="s", kind="tissue_semantic",
                       state="queued", created_by=creator))
        db.commit()
    token = client.post("auth/login", json=credentials).json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    assert client.get("projects/p/slides/s").json()["project_role"] == role
    rows = client.get("projects/p/jobs").json()["items"]
    assert {r["id"]: r["can_manage"] for r in rows} == {"own": own, "other": other}
    for jid, allowed in (("own", own), ("other", other)):
        path = f"projects/p/jobs/{jid}"
        assert client.get(path).json()["can_manage"] is allowed
        if not allowed:
            assert client.post(path + "/cancel").status_code == 403
    # A project administrator still cannot use platform management.
    assert client.get("admin/overview").status_code == 403
    assert client.get("lifecycle/model-cards").status_code == 403
