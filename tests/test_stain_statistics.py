"""Constructed pixels test the statistics protocol; production images are checked separately."""
import json
from datetime import datetime
from types import SimpleNamespace

import numpy as np
import pytest
from PIL import Image

from app.services.analysis.virtual_stain import write_rgb_pyramid
from app.services.intensity import image_intensity_statistics, intensity_statistics
from app.services.scoped_results import summarize_job


def test_all_256_values_have_exact_nonoverlapping_band_denominators():
    pixels = np.repeat(np.arange(256, dtype=np.uint8)[None, :, None], 4, axis=2)
    pixels[..., 3] = 255
    image = Image.fromarray(pixels, "RGBA")
    summary = image_intensity_statistics(image)
    assert summary["intensity_histogram"]["counts"] == [1] * 256
    assert [row["pixels"] for row in summary["intensity_distribution"]] == [51, 51, 51, 51, 52]
    assert sum(row["percent"] for row in summary["intensity_distribution"]) == 100
    assert summary["intensity_mean"] == 127.5


def test_rgb_luminance_excludes_transparency_but_includes_real_black():
    image = Image.fromarray(np.array([[[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255],
                                      [0, 0, 0, 255], [255, 255, 255, 0]]], dtype=np.uint8), "RGBA")
    summary = image_intensity_statistics(image)
    hist = summary["intensity_histogram"]["counts"]
    assert summary["intensity_sampled_pixels"] == 4
    assert all(hist[value] == 1 for value in [0, 29, 76, 150])
    assert hist[255] == 0 and "positive_fraction" not in summary and "distribution" not in summary


def legacy_job(tmp_path, kind="virtual_shg"):
    arr = np.zeros((257, 511, 4), dtype=np.uint8)
    ramp = np.arange(256, dtype=np.uint8)
    arr[20:22, 250:506, :3] = ramp[None, :, None]
    arr[20:22, 250:506, 3] = 255
    overlay = write_rgb_pyramid(tmp_path, Image.fromarray(arr, "RGBA"), 9)
    overlay.update(type="image", source_bounds={"x": 250, "y": 20, "width": 256, "height": 2})
    (tmp_path / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    region = {"x": 250, "y": 20, "width": 256, "height": 2}
    job = SimpleNamespace(id="job", kind=kind, created_at=datetime(2026, 1, 1), artifact_dir=str(tmp_path),
        input_json={"scope": {"type": "rect", "geometry": {"min_x": 250, "min_y": 20, "max_x": 506, "max_y": 22}}},
        result_json={"region": region, "kind": kind, "output_pixels": 512})
    return job, SimpleNamespace(width0=511, height0=257)


@pytest.mark.parametrize("kind", ["virtual_shg", "virtual_her2"])
def test_legacy_canvas_uses_only_prediction_and_recomputes_roi(tmp_path, kind):
    job, slide = legacy_job(tmp_path, kind)
    before = json.dumps(job.result_json)
    whole = summarize_job(job, slide)
    assert whole["partial_coverage"] and not whole.get("statistics_unavailable")
    assert whole["intensity_sampled_pixels"] == 512
    assert [row["pixels"] for row in whole["intensity_distribution"]] == [102, 102, 102, 102, 104]
    roi = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 250, "min_y": 20, "max_x": 301, "max_y": 21}})
    assert roi["intensity_sampled_pixels"] == 51
    assert [row["pixels"] for row in roi["intensity_distribution"]] == [51, 0, 0, 0, 0]
    outside = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 20, "max_y": 20}})
    assert outside["intensity_sampled_pixels"] == 0 and outside["intensity_mean"] is None
    assert json.dumps(job.result_json) == before


def test_missing_tile_is_disclosed_and_never_becomes_black(tmp_path):
    job, slide = legacy_job(tmp_path)
    (tmp_path / "overlay" / "9" / "1_0.png").unlink()
    summary = summarize_job(job, slide)
    assert summary["intensity_sampled_pixels"] == 8  # Four pixels on each row remain in tile 0.
    assert summary["sampling"]["missing_pixels"] == 504
    assert any("缺失" in item for item in summary["warnings"])


@pytest.mark.parametrize("value", [[0] * 255, [-1] + [0] * 255])
def test_invalid_histogram_is_rejected(value):
    with pytest.raises(ValueError):
        intensity_statistics(value)


@pytest.mark.parametrize("kind", ["virtual_shg", "virtual_her2"])
def test_whole_stain_reuses_native_counts_but_roi_and_invalid_counts_read_tiles(tmp_path, kind, monkeypatch):
    image = Image.fromarray(np.tile(np.arange(256, dtype=np.uint8), (4, 1))).convert("RGB")
    overlay = write_rgb_pyramid(tmp_path, image, 8)
    overlay.update(type="rgb", downsample=1, width=256, height=4)
    (tmp_path / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    slide = SimpleNamespace(width0=256, height0=4)
    result = dict(kind=kind, region=dict(x=0, y=0, width=256, height=4),
                  output_pixels=1024, streaming={"coverage": 1}, **image_intensity_statistics(image))
    job = SimpleNamespace(id="job", kind=kind, artifact_dir=str(tmp_path), input_json={}, result_json=result)
    with monkeypatch.context() as m:
        m.setattr(Image, "open", lambda *_: pytest.fail("unexpected tile read"))
        whole = summarize_job(job, slide)
    assert whole["sampling"]["source"] == "saved_streaming_histogram"
    assert whole["intensity_histogram"]["counts"] == [4] * 256
    roi = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 51, "max_y": 1}})
    assert roi["intensity_sampled_pixels"] == 51
    assert roi["intensity_histogram"]["counts"] == [1] * 51 + [0] * 205
    result["intensity_histogram"]["counts"][1] = -1
    rescanned = summarize_job(job, slide)
    assert rescanned["intensity_histogram"] == whole["intensity_histogram"]
    assert rescanned["intensity_distribution"] == whole["intensity_distribution"]
    assert rescanned["sampling"]["missing_pixels"] == 0


def test_public_statistics_api_reads_persisted_jobs_and_validates_scope(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from app.core.db import Base, get_db
    from app.core.errors import install_error_handlers
    from app.models.entities import Project, Slide, DemoSlide, Job
    from app.routers import portal

    artifact, _ = legacy_job(tmp_path, "virtual_her2")
    engine = create_engine("sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        db.add(Project(id="project", name="Test"))
        db.add(Slide(id="slide", project_id="project", name="Protocol image", state="ready", width0=511, height0=257))
        db.add(DemoSlide(slide_id="slide", title="Protocol image", visible=True))
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": "slide", "jobs": {"virtual_her2": "job"}}))
        db.add(Job(id="job", project_id="project", slide_id="slide", kind="virtual_her2", state="succeeded",
                   artifact_dir=str(tmp_path), input_json=artifact.input_json, result_json=artifact.result_json))
        db.commit()
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(portal.router, prefix="/api/v1")
    def session():
        with sessions() as db:
            yield db
    app.dependency_overrides[get_db] = session
    client = TestClient(app)
    url = "/api/v1/portal/demo/slides/slide/statistics"
    response = client.post(url, json={"job_ids": ["job"]})
    assert response.status_code == 200
    item = response.json()["items"][0]
    assert item["job_id"] == "job" and item["intensity_sampled_pixels"] == 512
    assert sum(item["intensity_histogram"]["counts"]) == 512
    assert client.post(url, json={"job_ids": ["private-job"]}).status_code == 404
    assert client.post(url, json={"scope": {"type": "roi", "geometry": {"min_x": -1, "min_y": 0, "max_x": 10, "max_y": 10}}}).status_code == 422
    engine.dispose()
