"""Constructed pixels verify legacy rendering; they are not pathology model validation."""
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.db import Base, get_db
from app.models.entities import DemoSlide, Job, Project, Slide
from app.routers.portal import router
from app.services.tiles import render_overlay_tile


def raster_tile(root: Path):
    directory = root / "overlay" / "2"
    directory.mkdir(parents=True)
    pixels = np.array([[[210, 50, 75, 255], [15, 100, 200, 128]],
                       [[0, 0, 0, 0], [230, 180, 100, 255]]], dtype=np.uint8)
    path = directory / "0_0.png"
    Image.fromarray(pixels).save(path)
    return path, pixels


@pytest.mark.parametrize("kind", ["image", "rgb"])
def test_raster_tiles_keep_exact_colors_and_alpha_without_class_filters(tmp_path, kind):
    path, pixels = raster_tile(tmp_path)
    encoded = render_overlay_tile(str(tmp_path), {"type": kind}, 2, 0, 0, ["1"])
    assert encoded == path.read_bytes()
    assert np.array_equal(np.asarray(Image.open(BytesIO(encoded))), pixels)


def test_label_masks_still_apply_palette_and_selected_classes(tmp_path):
    directory = tmp_path / "overlay" / "2"
    directory.mkdir(parents=True)
    Image.fromarray(np.array([[0, 1], [2, 1]], dtype=np.uint8)).save(directory / "0_0.png")
    overlay = {"type": "classes", "palette": {"1": "#ff0000", "2": "#00ff00"}}
    result = Image.open(BytesIO(render_overlay_tile(str(tmp_path), overlay, 2, 0, 0, ["1"])))
    assert result.getpixel((1, 0)) == (255, 0, 0, 255)
    assert result.getpixel((0, 1))[3] == 0


def test_public_legacy_raster_api_returns_saved_png_and_preserves_manifest(tmp_path):
    import json
    path, _ = raster_tile(tmp_path)
    manifest = {"overlay": {"type": "image", "width": 6001, "height": 4503,
                "source_bounds": {"x": 1800, "y": 1400, "width": 512, "height": 512}}}
    file = tmp_path / "manifest.json"
    file.write_text(json.dumps(manifest))
    before = file.read_bytes()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Project(id="project", name="Rendering test"))
        db.add(Slide(id="slide", project_id="project", name="Constructed test image", state="ready"))
        db.add(DemoSlide(slide_id="slide", title="Rendering test", visible=True))
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": "slide", "jobs": {"virtual_shg": "legacy"}}))
        db.add(Job(id="legacy", project_id="project", slide_id="slide", kind="virtual_shg", state="succeeded", artifact_dir=str(tmp_path)))
        db.commit()
        app = FastAPI(); app.include_router(router, prefix="/api/v1")
        app.dependency_overrides[get_db] = lambda: db
        with TestClient(app) as client:
            response = client.get("/api/v1/portal/demo/jobs/legacy/overlay/2/0_0.png?render=rgba-v2")
        assert response.status_code == 200 and response.headers["content-type"] == "image/png"
        assert response.content == path.read_bytes()
        assert file.read_bytes() == before
