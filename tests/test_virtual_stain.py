"""Image protocol tests use constructed pixels; optional model tests use real weights."""
from io import BytesIO
import json
import os
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from PIL import Image
import pytest

from app.core.config import get_settings
from app.services.analysis import virtual_stain
from app.services.analysis.base import AnalysisContext
from app.services.scoped_results import summarize_job
from app.services.tiles import render_overlay_tile


def test_rgb_pyramid_retains_color_channels_and_native_registration(tmp_path):
    image = Image.new("RGBA", (511, 257), (210, 33, 71, 255))
    overlay = virtual_stain.write_rgb_pyramid(tmp_path, image, 9)
    assert overlay["width"] == 511 and overlay["height"] == 257
    tile = Image.open(BytesIO(render_overlay_tile(str(tmp_path), overlay, 9, 2, 1)))
    assert tile.size == (3, 3) and tile.getpixel((0, 0)) == (210, 33, 71, 255)


def test_virtual_stain_colors_never_become_class_counts(tmp_path):
    overlay = virtual_stain.write_rgb_pyramid(tmp_path, Image.new("RGBA", (32, 32), (200, 50, 80, 255)), 5)
    (tmp_path / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    job = SimpleNamespace(id="test", kind="virtual_her2", artifact_dir=str(tmp_path), input_json={},
        result_json={"kind": "virtual_her2", "warnings": [virtual_stain.NOTE]})
    summary = summarize_job(job, SimpleNamespace(width0=32, height0=32), {"type": "whole_slide"})
    assert "distribution" not in summary and summary["intensity_sampled_pixels"] == 1024
    assert summary["warnings"] == [virtual_stain.NOTE]
    from app.services.interpretation import generate
    report = generate({"id": "slide"}, [summary])
    assert report["findings"][0]["value"] == "已生成"
    assert "不是免疫组化" in report["findings"][0]["detail"]


def test_missing_weight_or_research_opt_in_fails_without_fake_output(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "research_models_enabled", False)
    assert not virtual_stain.available()
    with pytest.raises(RuntimeError, match="BCI"):
        virtual_stain.run(AnalysisContext("job", "slide", tmp_path / "missing.tif", 32, 32, 5, None, None, tmp_path))
    assert not list(tmp_path.glob("*.png"))


def test_bad_checkpoint_hash_is_rejected_before_loading(tmp_path):
    pytest.importorskip("torch")
    path = tmp_path / "wrong.pth"
    path.write_bytes(b"wrong checkpoint")
    with pytest.raises(RuntimeError, match="校验"):
        virtual_stain.load_generator(str(path), "cpu")


def test_real_bci_checkpoint_and_prediction_contract():
    """Opt-in integration test; not an accuracy claim or a random-weight substitute."""
    path = os.environ.get("LAMINA_TEST_BCI_WEIGHTS")
    if not path:
        pytest.skip("Set LAMINA_TEST_BCI_WEIGHTS to the official pinned checkpoint")
    torch = pytest.importorskip("torch")
    torch.set_num_threads(2)
    model = virtual_stain.load_generator(path, "cpu")
    rgb = np.full((57, 75, 3), [210, 155, 190], dtype=np.uint8)
    output = virtual_stain.predict(model, rgb, "cpu")
    assert output.shape == rgb.shape and output.dtype == np.uint8
    assert not np.array_equal(output, rgb)
    # The gradient-enabled path retains the original two passes. Inference
    # must use the exact same checkpoint tensors and skip the duplicate pass.
    tensor = torch.rand(1, 3, 64, 96)
    from app.services.bci_network import Attention_UnetSkipConnectionBlock
    block = next(layer for layer in model.modules() if isinstance(layer, Attention_UnetSkipConnectionBlock))
    counts = []
    handle = block.gating[1].register_forward_hook(lambda *_: counts.append(1))
    try:
        with torch.enable_grad():
            reference = model(tensor).detach()
        assert len(counts) == 2
        counts.clear()
        with torch.inference_mode():
            fast = model(tensor)
        assert len(counts) == 1
        torch.testing.assert_close(fast, reference, rtol=0, atol=0)
    finally:
        handle.remove()


@pytest.mark.parametrize("kind", ["virtual_her2", "lung_segmentation", "virtual_shg", "fine_tissue"])
def test_job_api_checks_availability_scope_and_persists_real_queue(tmp_path, monkeypatch, kind):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from app.core.db import Base, get_db
    from app.core.deps import get_current_user
    from app.core.errors import install_error_handlers
    from app.models.entities import Project, Slide, User, Job
    from app.routers import jobs
    from app.services.analysis import lung, shg, fine_tissue

    engine = create_engine("sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        db.add(Project(id="project", name="Research"))
        db.add(Slide(id="slide", project_id="project", name="Real sample", state="ready", width0=6000, height0=4000))
        db.commit()
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(jobs.router, prefix="/api/v1")
    def session():
        with sessions() as db:
            yield db
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current_user] = lambda: User(id="user", username="test", password_hash="unused", is_superuser=True)
    client = TestClient(app)
    url = "/api/v1/projects/project/slides/slide/jobs"
    provider = {"virtual_her2": virtual_stain, "lung_segmentation": lung, "virtual_shg": shg, "fine_tissue": fine_tissue}[kind]
    monkeypatch.setattr(provider, "available", lambda: False)
    assert client.post(url, json={"kind": kind}).status_code == 503
    monkeypatch.setattr(provider, "available", lambda: True)
    assert client.post(url, json={"kind": kind}).status_code == 422
    body = {"kind": kind, "scope": {"type": "rect", "geometry": {"min_x": 100, "min_y": 200, "max_x": 1124, "max_y": 1224}}}
    response = client.post(url, json=body)
    assert response.status_code == 202
    with sessions() as db:
        job = db.get(Job, response.json()["id"])
        assert job.state == "queued" and job.input_json["roi"]["geometry"]["min_x"] == 100
    if kind == "lung_segmentation":
        monkeypatch.setattr(jobs.settings, "wsi_streaming_enabled", True)
        monkeypatch.setattr(jobs.settings, "data_root", tmp_path)
        jobs.settings.results_path.mkdir(parents=True, exist_ok=True)
        from types import SimpleNamespace
        from app.services import wsi_storage
        monkeypatch.setattr(wsi_storage.shutil, "disk_usage", lambda path: SimpleNamespace(free=42 * 1024**3))
        with sessions() as db:
            slide = db.get(Slide, "slide")
            slide.width0, slide.height0 = 101184, 74432
            db.commit()
        item = next(k for k in client.get("/api/v1/projects/project/kinds").json()["items"] if k["kind"] == kind)
        assert item["supports_whole_slide_streaming"]
        reply = client.post(url, json={"kind": kind, "scope": {"type": "whole_slide"}})
        assert reply.status_code == 202, reply.text
        with sessions() as db:
            job = db.get(Job, reply.json()["id"])
            plan = job.input_json["streaming_plan"]
            assert job.requested_device == "cuda" and not job.input_json["roi"]
            assert plan["output_pixels"] == 7531327488 and plan["chunks"] == 1850
            assert plan["estimated_disk_bytes"] < 32 * 1024**3
            job.state = "canceled"
            db.commit()
        for invalid in (0, True, 511, 513, 4096, "1024", 1536.0, None):
            assert client.post(url, json={"kind": kind, "params": {"lung_tile_size": invalid}}).status_code == 422
        params = {"lung_tile_size": 1024, "lung_adaptive": True}
        assert client.post(url, json={**body, "params": params}).status_code == 422
        assert client.post(url, json={"kind": "virtual_shg", "params": params}).status_code == 422
        assert client.post(url, json={"kind": kind, "params": {"lung_adaptive": "true"}}).status_code == 422
        created = client.post(url, json={"kind": kind, "params": params})
        assert created.status_code == 202, created.text
        with sessions() as db:
            job = db.get(Job, created.json()["id"])
            spec = job.input_json["streaming_plan"]
            assert spec["chunks"] == 99 * 73 and spec["chunk_size"] == 1024
            assert spec["feature_downsample"] == 2 and spec["inference_window"] == 256
            assert spec["estimated_disk_bytes"] != plan["estimated_disk_bytes"]
            job.state = "failed"
            db.commit()
        retry = client.post(f"/api/v1/projects/project/jobs/{job.id}/retry")
        assert retry.status_code == 202, retry.text
        with sessions() as db:
            assert db.get(Job, retry.json()["id"]).input_json["streaming_plan"] == spec
        body["scope"]["geometry"].update(max_x=6000, max_y=6000)
        large = client.post(url, json=body)
        assert large.status_code == 202, large.text
        with sessions() as db:
            tiled = db.get(Job, large.json()["id"])
            assert tiled.requested_device == "cuda" and tiled.state == "queued"
            assert tiled.input_json["roi"]["geometry"] == body["scope"]["geometry"]
            region = tiled.input_json["streaming_plan"]
            assert (region["width"], region["height"]) == (5900, 5800)
            assert region["output_pixels"] == 5900 * 5800 and region["chunks"] > 1
        # Without streaming, retain the single-pass limit instead of silently cropping.
        monkeypatch.setattr(jobs.settings, "wsi_streaming_enabled", False)
        assert client.post(url, json=body).status_code == 422
    engine.dispose()
