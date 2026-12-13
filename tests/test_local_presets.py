"""Exercise real CPU inference separately from the deployed checkpoint acceptance."""
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
import torch

from app.core.db import Base, get_db
from app.core.deps import get_current_user
from app.core.security import sha256_file
from app.main import app
from app.models.entities import MLModel, ModelVersion, Deployment
from app.models.lifecycle import LocalPreset
from app.services import local_presets as local, model_zoo
from app.services.inference import resolve_classifier


@pytest.fixture()
def api(tmp_path, monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    monkeypatch.setattr(local, "root", lambda: tmp_path / "presets")
    weights = tmp_path / "classifier.pt"
    # Random initialization for control-flow testing only. No accuracy claims.
    torch.save(model_zoo.build_classifier("mobilenet_v3_small", 2, False).state_dict(), weights)
    sample = tmp_path / "sample.png"
    Image.new("RGB", (256, 256), (160, 110, 150)).save(sample)
    user = SimpleNamespace(id="admin", is_superuser=True)

    def session():
        with Session(engine) as db:
            yield db

    with Session(engine) as db:
        model = MLModel(key="classifier", name="classifier", task="classification")
        db.add(model)
        db.flush()
        version = ModelVersion(model_id=model.id, version="test-v1", source="trained",
                               weights_path=str(weights), weights_sha256=sha256_file(weights),
                               params_json={"labels": ["normal", "tumor"], "arch": "mobilenet_v3_small"})
        db.add(version)
        db.flush()
        db.add(Deployment(model_version_id=version.id, name="local", endpoint="test", state="healthy"))
        db.commit()
        for kind in local.CLASSIFICATION:
            local.prepare(db, kind, weights, sample)
        version_id = version.id

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current_user] = lambda: user
    client = TestClient(app, base_url="http://testserver/api/v1/lifecycle/local-presets/")
    try:
        yield client, engine, version_id, user
    finally:
        client.close()
        for key in (get_db, get_current_user):
            app.dependency_overrides.pop(key)
        engine.dispose()


def test_independent_load_worker_and_failure_rollback(api):
    client, engine, version_id, user = api
    assert client.post("http://testserver/api/v1/models/open-source/download", json={"target": "all"}).status_code == 410
    for kind in local.CLASSIFICATION:
        directory = client.get(kind).json()["directory"]
        payload = {"version_id": version_id, "directory": directory}
        result = client.post(kind + "/load", json=payload)
        assert result.status_code == 200, result.text
        evidence = result.json()["evidence"]
        assert evidence["real_forward_pass"] and evidence["shape"] == ([1] if kind == "tumor_heatmap" else [1, 2])
        assert client.get(kind).json()["evidence"] == evidence
        assert client.post(kind + "/load", json={**payload, "version_id": "old"}).status_code == 409
        invalid = client.post(kind + "/load", json={**payload, "directory": str(local.root() / "missing")})
        assert invalid.status_code == 422 and "不存在" in invalid.text
        assert client.get(kind).json()["directory"] == directory
        with Session(engine) as db:
            assert db.get(LocalPreset, kind).directory == directory
            assert local.selected_path(db, kind, "other") is None
            assert local.selected_path(db, kind, version_id) == str(Path(directory) / local.WEIGHT)
            assert resolve_classifier(db, version_id, kind=kind)[2]["weights_sha256"] == evidence["weights_sha256"]
    user.is_superuser = False
    assert client.get("tumor_heatmap").status_code == 403
    assert client.post("tumor_heatmap/load", json=payload).status_code == 403


def test_invalid_packages_never_activate(api):
    client, engine, vid, _ = api
    folder = local.root() / "tissue_semantic"
    def reject(path, reason):
        r = client.post("tissue_semantic/load", json={"version_id": vid, "directory": str(path)})
        assert r.status_code == 422 and reason in r.text, r.text
    for value in ("https://huggingface.co/model", "/etc", folder / "../other"):
        reject(value, "本地目录")
    alias = local.root() / "alias"
    alias.symlink_to(folder, target_is_directory=True)
    reject(alias, "符号链接")
    reject(local.root() / "tumor_heatmap", "kind")
    missing = local.root() / "empty"
    missing.mkdir()
    for filename in ("config.yaml", "test.sh", "deploy.sh", "pretrained/model.pth", "test.png"):
        reject(missing, filename)
    config = folder / "config.yaml"
    config.chmod(0)
    reject(folder, "读取权限")
    config.chmod(0o644)
    original = json.loads(config.read_text())
    config.write_text(json.dumps({**original, "dependencies": ["not-installed-test-package", "torch>=999"]}))
    reject(folder, "缺少本地依赖")
    reject(folder, "依赖版本")
    config.write_text(json.dumps(original))
    script = folder / "test.sh"
    script.write_text("#!/bin/sh\nexit 0\n")
    reject(folder, "模板")
    script.write_text(local.template("test"))
    (folder / local.SAMPLE).write_bytes(b"invalid")
    reject(folder, "test.png")
    (folder / local.WEIGHT).write_bytes(b"invalid")
    reject(folder, "SHA-256")
    with Session(engine) as db:
        assert db.get(LocalPreset, "tissue_semantic") is None


def test_offline_only(monkeypatch, tmp_path):
    monkeypatch.setattr(model_zoo, "torch_cache_dir", lambda: tmp_path)
    monkeypatch.setattr(torch.hub, "download_url_to_file", lambda *a, **kw: pytest.fail("online download"))
    with pytest.raises(model_zoo.ModelNotAvailable, match="resnet18-f37072fd"):
        model_zoo.build_classifier("resnet18", 2, True)
    with pytest.raises(model_zoo.ModelNotAvailable, match="本地分类权重"):
        model_zoo.load_classifier(None, ["normal"])
