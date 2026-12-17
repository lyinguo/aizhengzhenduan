import pytest
from datetime import timedelta
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import Worker,utcnow
from app.services.analysis_devices import choose_device, gpu_routes


def test_gpu_dispatch_is_per_task_scope_and_live_device(monkeypatch):
    engine=create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        row=Worker(name="gpu1",kind="analysis",device="cuda",state="ready",
                   last_heartbeat_at=utcnow(),capabilities_json={"kinds":["virtual_shg","nuclei_segmentation"],
                   "streaming_only":True,"accelerator":{"checked":True}})
        db.add(row)
        db.commit()
        from app.routers import system
        monkeypatch.setattr(system.model_zoo, 'model_status', lambda: {})
        db.add(Worker(name="unsupported", kind="analysis", device="cuda", state="ready",
                      last_heartbeat_at=utcnow(), capabilities_json={"kinds":["virtual_shg"]}))
        db.commit()
        caps = system.capabilities(db)
        assert caps["devices"] == [{"device":"cuda", "available":True, "workers":1}]
        assert caps["default_device"] == "cuda"
        routes=gpu_routes(db)
        assert ("virtual_shg",True) in routes
        assert choose_device("virtual_shg",True)=="cuda"
        assert choose_device("virtual_her2",True)=="cuda"
        assert choose_device("nuclei_segmentation",False)=="cuda"
        assert choose_device("nuclei_segmentation",True)=="cuda"
        assert choose_device("lung_segmentation", True) == "cuda"
        with pytest.raises(AppError):
            choose_device("unsupported", True)
        row.last_heartbeat_at=utcnow()-timedelta(minutes=2)
        db.commit()
        assert not gpu_routes(db)
        assert system.capabilities(db)['devices'][0]['available'] is False
        row.last_heartbeat_at=utcnow()
        row.kind="training"
        db.commit()
        assert not gpu_routes(db)

def test_pressure_keeps_jobs_queued_until_free_and_preserves_fifo(monkeypatch):
    from app.models.entities import Job
    from app.services import analysis_devices
    from app.worker import WorkerLoop
    from app.routers.jobs import KIND_LABELS
    assert analysis_devices.GPU_KINDS == set(KIND_LABELS)
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        first = Job(project_id="test", kind="virtual_shg", state="queued",
                    input_json={"streaming_plan":{"mode":"native-streaming-v1"}},
                    created_at=utcnow()-timedelta(seconds=5))
        second = Job(project_id="test", kind="nuclei_segmentation", state="queued", input_json={})
        db.add_all([second, first])
        db.commit()
        gpu = WorkerLoop("card", "cuda", ["virtual_shg","nuclei_segmentation"], mixed_scopes=True)
        monkeypatch.setattr(analysis_devices, "gpu_ready", lambda: False)
        assert gpu.claim_job(db) is None
        assert WorkerLoop("cpu","cpu").claim_job(db) is None
        assert first.state == second.state == "queued" and first.attempt == 0
        monkeypatch.setattr(analysis_devices, "gpu_ready", lambda: True)
        assert gpu.claim_job(db).id == first.id
        assert second.state == "queued"
        first.state = "succeeded"
        db.commit()
        assert gpu.claim_job(db).id == second.id


def test_cpu_process_cannot_claim_or_run_legacy_jobs():
    from app.models.entities import Job
    from app.worker import WorkerLoop
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        job = Job(project_id="qa", kind="tissue_semantic", requested_device="cpu", state="queued")
        db.add(job)
        db.commit()
        for kwargs in ({}, {"streaming_only":True}, {"max_region_pixels":4000000}):
            loop = WorkerLoop("legacy", "cpu", **kwargs)
            assert not loop.kinds and loop.claim_job(db) is None
            with pytest.raises(RuntimeError, match="GPU_REQUIRED_FOR_ANALYSIS"):
                loop.run_job(job.id)
        assert job.state == "queued" and job.attempt == 0


def test_vram_gate_rechecks_after_releasing_unused_cache(monkeypatch):
    import torch
    from app.services.analysis_devices import gpu_ready
    calls = []
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda: (1024, 32 * 1024**3))
    monkeypatch.setattr(torch.cuda, "empty_cache", lambda: calls.append(True))
    assert not gpu_ready() and calls == [True]


def test_queue_hint_matches_host_memory_admission(monkeypatch):
    from app.models.entities import Job
    from types import SimpleNamespace
    from app.services import gpu_admission as gate
    from app.services.jobview import job_brief
    from app.routers.notifications import payload
    ram = SimpleNamespace(available=1700 * 1024**2)
    monkeypatch.setattr(gate.psutil, "virtual_memory", lambda: ram)
    job = Job(id="j", kind="nuclei_segmentation", state="queued", requested_device="cuda",
              input_json={}, done_units=0, total_units=0, project_id="p")
    assert gate.memory_low()
    for result in (job_brief(job), payload(job, None, {})):
        assert result["memory_wait"] == {"available_bytes": ram.available, "required_bytes": 2 * gate.GIB}
    job.state = "running"
    assert not gate.queue_details(job)
    job.state = "queued"
    ram.available = 2 * gate.GIB
    assert not gate.memory_low() and "memory_wait" not in job_brief(job)
