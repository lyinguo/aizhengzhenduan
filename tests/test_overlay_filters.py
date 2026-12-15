"""Display-only filters preserve prediction bytes and unfiltered statistics."""
from io import BytesIO
import json

import numpy as np
from PIL import Image
import pytest

from app.core.errors import AppError
from app.services.analysis.base import OverlayWriter
from app.services.analysis.virtual_stain import write_rgb_pyramid
from app.services.tiles import render_overlay_tile, validate_intensity_range


@pytest.mark.parametrize("kind", ["image", "rgb"])
def test_luminance_filter_changes_alpha_only_and_preserves_saved_prediction(tmp_path, kind):
    array = np.array([[[10, 10, 10, 255], [80, 80, 80, 255], [200, 200, 200, 128], [220, 220, 220, 0]]], dtype=np.uint8)
    overlay = write_rgb_pyramid(tmp_path, Image.fromarray(array, "RGBA"), 2)
    overlay["type"] = kind
    saved = (tmp_path / "overlay/2/0_0.png").read_bytes()
    filtered = np.asarray(Image.open(BytesIO(render_overlay_tile(str(tmp_path), overlay, 2, 0, 0, intensity_range=(51, 101)))))
    assert filtered[..., 3].tolist() == [[0, 255, 0, 0]]
    assert np.array_equal(filtered[..., :3], array[..., :3])
    assert render_overlay_tile(str(tmp_path), overlay, 2, 0, 0) == saved
    assert (tmp_path / "overlay/2/0_0.png").read_bytes() == saved


def test_heatmap_filter_uses_raw_values_not_rendered_colors(tmp_path):
    values = np.array([[0, 50, 51, 101, 102, 152, 153, 203, 204, 255]], dtype=np.uint8)
    writer = OverlayWriter(tmp_path, 10, 1, 0)
    writer.write_level(0, values)
    overlay = writer.manifest({"type": "heatmap", "ramp": [[0, "#00ff00"], [255, "#ff0000"]]})
    image = Image.open(BytesIO(render_overlay_tile(str(tmp_path), overlay, 0, 0, 0, intensity_range=(51, 101))))
    assert np.asarray(image)[..., 3].tolist() == [[0, 0, 255, 255, 0, 0, 0, 0, 0, 0]]


def test_class_filter_remains_a_native_label_selection(tmp_path):
    writer = OverlayWriter(tmp_path, 3, 1, 0)
    writer.write_level(0, np.array([[1, 2, 0]], dtype=np.uint8))
    overlay = writer.manifest({"type": "classes", "palette": {"1": "#ff0000", "2": "#0000ff"}})
    image = np.asarray(Image.open(BytesIO(render_overlay_tile(str(tmp_path), overlay, 0, 0, 0, classes=["2"]))))
    assert image[..., 3].tolist() == [[0, 255, 0]]
    with pytest.raises(AppError):
        render_overlay_tile(str(tmp_path), overlay, 0, 0, 0, intensity_range=(0, 50))


@pytest.mark.parametrize("values", [(0, None), (None, 50), (101, 51), (-1, 20), (0, 256), (True, 50)])
def test_invalid_range_is_explicitly_rejected(values):
    with pytest.raises(AppError):
        validate_intensity_range(*values)


def test_public_and_private_api_filters_and_validation(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from app.core.db import Base, get_db
    from app.core.deps import get_current_user
    from app.core.errors import install_error_handlers
    from app.models.entities import Project, Slide, DemoSlide, Job, User
    from app.routers import portal, jobs

    array = np.repeat(np.arange(256, dtype=np.uint8)[None, :, None], 3, axis=2)
    overlay = write_rgb_pyramid(tmp_path, Image.fromarray(array, "RGB"), 8)
    (tmp_path / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    original = (tmp_path / "overlay/8/0_0.png").read_bytes()
    engine = create_engine("sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        for scope in ["public", "private"]:
            db.add(Project(id=scope, name=scope))
            db.add(Slide(id=scope, project_id=scope, name="Protocol image", state="ready", width0=256, height0=1))
            db.add(Job(id=scope, project_id=scope, slide_id=scope, kind="virtual_her2", state="succeeded", artifact_dir=str(tmp_path), result_json={}))
        db.add(DemoSlide(slide_id="public", title="Protocol image", visible=True))
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": "public", "jobs": {"virtual_her2": "public"}}))
        db.commit()
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(portal.router, prefix="/api/v1")
    app.include_router(jobs.router, prefix="/api/v1")
    def session():
        with sessions() as db:
            yield db
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current_user] = lambda: User(id="test", username="test", password_hash="unused", is_superuser=True)
    client = TestClient(app)
    public = "/api/v1/portal/demo/jobs/public/overlay/8/0_0.png"
    for path in [public, "/api/v1/projects/private/jobs/private/overlay/8/0_0.png"]:
        response = client.get(path + "?intensity_min=0&intensity_max=50")
        assert response.status_code == 200
        assert int((np.asarray(Image.open(BytesIO(response.content)))[..., 3] > 0).sum()) == 51
        for query in ["intensity_min=0", "intensity_min=50&intensity_max=0", "intensity_min=0&intensity_max=256"]:
            assert client.get(path + "?" + query).status_code == 422
    assert client.get("/api/v1/portal/demo/jobs/private/overlay/8/0_0.png").status_code == 404
    assert client.get(public).content == original
    summary = client.post("/api/v1/portal/demo/slides/public/statistics", json={"job_ids": ["public"]}).json()["items"][0]
    assert summary["intensity_sampled_pixels"] == 256
    assert (tmp_path / "overlay/8/0_0.png").read_bytes() == original
    engine.dispose()
