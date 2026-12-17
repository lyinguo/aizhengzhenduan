"""Selection and integrity checks on a disposable published-result fixture."""
import hashlib
import json
from copy import deepcopy

import pytest
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.db import Base
from app.models.entities import ArtifactSet, Job
from app.services.analysis_reuse import reusable_job


@pytest.fixture
def publication(tmp_path):
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    digest = "a" * 64
    inputs = {
        "slide": {"id": "s", "sha256": "b" * 64, "width": 256, "height": 256},
        "app_version": "1",
        "params": {"model_environment": "production"},
        "scope": {"type": "rect", "geometry": {"min_x": 0, "min_y": 0, "max_x": 64, "max_y": 64}},
        "model_release": {"weights_sha256": digest},
    }
    manifest = json.dumps({"overlay": {"type": "heatmap"}}).encode()
    (tmp_path / "manifest.json").write_bytes(manifest)
    (tmp_path / "summary.json").write_text("{}")
    (tmp_path / "overlay/0").mkdir(parents=True)
    Image.new("L", (1, 1)).save(tmp_path / "overlay/0/0_0.png")
    with Session(engine) as db:
        db.add(Job(id="ready", project_id="p", slide_id="s", model_version_id="v", kind="tumor_heatmap",
                   state="succeeded", requested_device="cuda", attempt=1, input_json=inputs,
                   result_json={"model": {"weights_sha256": digest}}, artifact_dir=str(tmp_path)))
        db.add(ArtifactSet(job_id="ready", attempt=1, root_dir=str(tmp_path),
                           manifest_sha256=hashlib.sha256(manifest).hexdigest()))
        db.commit()
        yield db, deepcopy(inputs)
    engine.dispose()


def test_same_request_matches_only_published_attempt(publication, tmp_path):
    db, inputs = publication
    def find():
        return reusable_job(db, "p", "s", "tumor_heatmap", "v", inputs)
    assert find().id == "ready"
    inputs["params"]["whole_slide_streaming"] = False
    assert find().id == "ready"
    assert not reusable_job(db, "other", "s", "tumor_heatmap", "v", inputs)
    assert not reusable_job(db, "p", "other", "tumor_heatmap", "v", inputs)
    assert not reusable_job(db, "p", "s", "tissue_semantic", "v", inputs)
    assert not reusable_job(db, "p", "s", "tumor_heatmap", "other", inputs)
    job = db.get(Job, "ready")
    for state in ("queued", "running", "failed", "canceled"):
        job.state = state
        db.flush()
        assert find() is None
    job.state = "succeeded"
    db.flush()
    assert find().id == "ready"
    (tmp_path / "manifest.json").write_text("{}")
    assert find() is None


@pytest.mark.parametrize("change", ["pixel", "scope", "weights", "environment", "params", "plan", "source", "missing"])
def test_different_analysis_or_missing_artifact_never_reused(publication, tmp_path, change):
    db, inputs = publication
    if change == "pixel":
        inputs["scope"]["geometry"]["min_x"] = 1
    elif change == "scope":
        inputs["scope"] = {"type": "whole_slide"}
    elif change == "weights":
        inputs["model_release"]["weights_sha256"] = "c" * 64
    elif change == "environment":
        inputs["params"]["model_environment"] = "portal_demo"
    elif change == "params":
        inputs["params"]["patch_size"] = 128
    elif change == "plan":
        inputs["streaming_plan"] = {"mode": "native-streaming-v1"}
    elif change == "source":
        inputs["slide"]["sha256"] = "d" * 64
    else:
        (tmp_path / "overlay/0/0_0.png").unlink()
    assert reusable_job(db, "p", "s", "tumor_heatmap", "v", inputs) is None


@pytest.mark.parametrize("kind", ["fine_tissue", "lung_segmentation"])
def test_specialist_reuse_is_bound_to_task_and_weights(publication, kind):
    db, inputs = publication
    job = db.get(Job, "ready")
    job.kind = kind
    db.flush()
    assert reusable_job(db, "p", "s", kind, "v", inputs) is job
    inputs["params"]["partition_count"] = 13
    assert not reusable_job(db, "p", "s", kind, "v", inputs)
    del inputs["params"]["partition_count"]
    assert not reusable_job(db, "p", "s", "tumor_heatmap", "v", inputs)
    assert not reusable_job(db, "p", "s", kind, "other", inputs)
    inputs["model_release"]["weights_sha256"] = "c" * 64
    assert not reusable_job(db, "p", "s", kind, "v", inputs)


def test_covering_stain_requires_native_pixels_same_source_version_and_full_overlap(publication, tmp_path):
    db, inputs = publication
    job = db.get(Job, "ready")
    job.kind = "virtual_shg"
    raw = "virtual-shg-raw.tiff"
    (tmp_path/raw).write_bytes(b"test metadata only")
    job.result_json = {**job.result_json, "region": dict(x=12, y=14, width=200, height=190),
        "streaming": dict(mode="native-streaming-v1", coverage=1, downsample=1, raw_file=raw, raw_sha256="a"*64)}
    db.commit()
    inputs["roi"] = dict(type="rectangle", geometry=dict(min_x=13,min_y=15,max_x=212,max_y=204))
    def lookup():
        return reusable_job(db,"p","s","virtual_shg","v",inputs,covering=True)
    assert lookup().id == "ready"
    inputs["roi"]["geometry"]["max_y"] = 205
    assert lookup() is None
    inputs["roi"]["geometry"]["max_y"] = 204
    inputs["params"]["model_environment"] = "portal_demo"
    assert lookup() is None
    inputs["params"]["model_environment"] = "production"
    job.result_json = {**job.result_json, "overview": {"model_inputs": 1}}
    db.commit()
    assert lookup() is None
