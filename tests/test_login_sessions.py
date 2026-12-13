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
from app.models.entities import RevokedSession, User, utcnow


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


def test_signed_out_access(session_api):
    client, _, credentials = session_api
    for path in ("portal", "portal/model-cards", "portal/demo/slides", "portal/demo/slides/demo/thumbnail",
                 "portal/demo/slides/demo/tiles/0/0_0.jpg", "portal/demo/jobs/demo/vector",
                 "portal/demo/jobs/demo/overlay/0/0_0.png", "reports/demo", "lifecycle/portal-models",
                 "auth/me", "projects"):
        assert client.get(path).status_code == 401, path
    assert client.post("portal/demo/slides/demo/statistics", json={}).status_code == 401
    assert client.post("auth/login", json={**credentials, "password": "incorrect"}).status_code == 401
    assert client.get("portal", headers={"Authorization": "Bearer invalid"}).status_code == 401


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
    for path in ("auth/me", "portal", "portal/demo/slides", "projects"):
        assert client.get(path, headers=auth).status_code == 401
    assert client.get("portal/demo/slides", params={"access_token": first}).status_code == 401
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
    assert client.get("portal", headers={"Authorization": "Bearer " + token}).status_code == 401
    assert client.post("auth/login", json=credentials).status_code == 401
