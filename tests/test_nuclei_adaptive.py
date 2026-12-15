"""Custom whole-slide nuclei jobs. The opt-in GPU case needs an isolated install."""
import os
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.db import Base, get_db
from app.core.deps import get_current_user
from app.core.errors import install_error_handlers
from app.models.entities import Job, Project, Slide, User
from app.routers import jobs
from app.services.analysis_reuse import _signature


def submitter(db, image, width, height, mpp):
    user = User(username="qa", password_hash="unused", is_superuser=True)
    project = Project(name="engineering")
    db.add_all([user, project])
    db.flush()
    slide = Slide(project_id=project.id, name="fixture", state="ready", width0=width, height0=height,
                  mpp_x=mpp, mpp_y=mpp, source_path=str(image))
    db.add(slide)
    db.commit()
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(jobs.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: user
    client = TestClient(app)
    path = f"/projects/{project.id}/slides/{slide.id}/jobs"

    def submit(params, kind="nuclei_segmentation"):
        return client.post(path, json={"kind": kind, "params": params, "scope": {"type": "whole_slide"}})

    return submit


def test_adaptive_request_constraints_and_reuse(tmp_path, monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    for k, value in dict(wsi_streaming_enabled=True, research_models_enabled=True,
                         hovernext_base_url="http://hovernext-lizard:8000", hovernext_profile="lizard-mitosis",
                         data_root=tmp_path).items():
        monkeypatch.setattr(jobs.settings, k, value)
    jobs.settings.results_path.mkdir(parents=True)
    with Session(engine) as db:
        submit = submitter(db, tmp_path / "demo.tif", 6001, 4503, .25)
        params = {"partition_count": 3, "nuclei_adaptive": True}
        for bad in ({"nuclei_adaptive": True}, dict(params, partition_count=6),
                    dict(params, nuclei_adaptive="false"), dict(params, partition_count=0)):
            assert submit(bad).status_code == 422
        assert submit(params, "virtual_shg").status_code == 422
        response = submit(params)
        assert response.status_code == 202, response.text
        job = db.get(Job, response.json()["id"])
        assert job.input_json["params"] == params
        assert job.input_json["streaming_plan"]["feature_downsample"] == 2
        assert response.json()["input"]["streaming_plan"]["feature_mode"] == "hovernext-deep-v1"
        job.state = "canceled"
        db.commit()
        native = submit({"partition_count": 3})
        assert native.status_code == 202
        assert _signature(native.json()["input"]) != _signature(job.input_json)


@pytest.mark.skipif(not os.environ.get("TEST_NUCLEI_PUBLIC_PATCH"), reason="requires a public H&E crop and isolated GPU")
def test_gpu_custom_nuclei_slide(tmp_path):
    import numpy as np
    import tifffile
    from PIL import Image
    from sqlalchemy import inspect
    from app.core.db import SessionLocal, engine
    from app.worker import WorkerLoop
    from app.services.jobview import read_vector
    from app.services.analysis.tiled_nuclei import instances

    assert engine.dialect.name == "sqlite" and not inspect(engine).get_table_names()
    Base.metadata.create_all(engine)
    image = tmp_path / "public-mosaic.tiff"
    rgb = np.asarray(Image.open(os.environ["TEST_NUCLEI_PUBLIC_PATCH"]).convert("RGB"))
    tifffile.imwrite(image, np.tile(rgb, (2, 2, 1))[:1501, :1553], photometric="rgb")
    with SessionLocal() as db:
        submit = submitter(db, image, 1553, 1501, None)
        worker = WorkerLoop("gpu-qa", "cuda", ["nuclei_segmentation"], mixed_scopes=True)
        worker.register(db)
        response = submit({"partition_count": 2, "nuclei_adaptive": True})
        assert response.status_code == 202, response.text
        job = worker.claim_job(db)
        assert job and job.id == response.json()["id"]
        db.commit()
        worker.run_job(job.id)
        db.expire_all()
        assert job.state == "succeeded", job.error_message
        summary = job.result_json
        print(job.actual_device_json, summary["total_nuclei"], summary["tiling"])
        assert job.actual_device_json["backend"] == "rocm"
        assert summary["partition_count"] == 2 and summary["model"]["feature_downsample"] == 2
        assert summary["model"]["patch_size"] == 512 and summary["tiling"]["coverage"] == 1
        vector = read_vector(job)
        cells = list(instances(job, vector))
        assert len(cells) == len({c["id"] for c in cells}) == summary["total_nuclei"] > 0
        assert sum((r-x)*(b-y) for x,y,r,b in (tile["core"] for tile in vector["tiles"])) == 1553*1501
        assert all(0 <= c["centroid"][0] < 1553 and 0 <= c["centroid"][1] < 1501 for c in cells)
        assert Path(job.artifact_dir, "manifest.json").is_file()
