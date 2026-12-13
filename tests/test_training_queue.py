"""Use an explicitly isolated Redis and SQLite; never read the deployed queue."""
import os
from types import SimpleNamespace
import pytest

from app import training_worker, worker
from app.models.entities import TrainingRun, ModelVersion
from app.routers import lifecycle_training as api
from app.services import training_queue as queue
from test_versioned_training import setup

pytestmark = pytest.mark.skipif(not os.getenv("TEST_TRAINING_REDIS"),reason="isolated Redis required")


def test_redis_repair_admission_cancel_and_train(tmp_path,monkeypatch):
    sessions,(key,rid)=setup(tmp_path,monkeypatch)
    monkeypatch.setattr(training_worker,"SessionLocal",sessions)
    monkeypatch.setattr(worker,"SessionLocal",sessions)
    url=os.environ["TEST_TRAINING_REDIS"]
    monkeypatch.setenv("TRAINING_REDIS_URL","redis://127.0.0.1:1")
    monkeypatch.setenv("TRAINING_MIN_RAM_MB","99999999")
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT","101")
    loop=worker.WorkerLoop("test","cpu")
    user=SimpleNamespace(id="admin")
    with sessions() as db:
        row=db.get(TrainingRun,key)
        row.state="queued"
        row.config_json={**row.config_json,"pause_requested":False,"epochs":1}
        queue.submit(db,row)
        assert row.state=="pending_queue"
        monkeypatch.setenv("TRAINING_REDIS_URL",url)
        conn=queue.client()
        assert conn.ping()
        assert not training_worker.run_one(loop)
        db.refresh(row)
        assert row.state=="queued" and row.phase=="memory_busy"
        assert conn.hget(queue.status(key),"phase")=="memory_busy"
        assert conn.zrange(queue.queue("cpu"),0,-1)==[key]
        assert api.control(key,"pause",db,user)["state"]=="paused"
        assert not conn.zcard(queue.queue("cpu"))
        assert api.control(key,"resume",db,user)["state"]=="queued"
        second=TrainingRun(name="second",model_id=row.model_id,dataset_id=row.dataset_id,
                           config_json=row.config_json,state="queued")
        db.add(second)
        db.flush()
        queue.submit(db,second)
        assert conn.zrange(queue.queue("cpu"),0,-1)==[key,second.id]
        assert api.control(second.id,"cancel",db,user)["state"]=="canceled"
        assert conn.hget(queue.status(second.id),"state")=="canceled"
        conn.zrem(queue.queue("cpu"),key)
        monkeypatch.setenv("TRAINING_MIN_RAM_MB","1")
        assert training_worker.run_one(loop)
        db.refresh(row)
        assert row.state=="succeeded",row.error_message
        assert row.history_json[0]["train_loss"]>=0
        assert db.get(ModelVersion,row.model_version_id).weights_sha256
        assert conn.hget(queue.status(key),"state")=="succeeded"
        assert not conn.zcard(queue.queue("cpu"))
        assert not conn.scard("lamina:training:active:cpu")


def test_resource_gate_cpu_and_missing_gpu(monkeypatch):
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT","0")
    assert queue.resource_wait("cpu")=="cpu_busy"
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT","101")
    monkeypatch.setenv("TRAINING_MIN_RAM_MB","1")
    monkeypatch.setenv("TRAINING_MIN_VRAM_MB","99999999")
    assert queue.resource_wait("cuda")=="gpu_busy"
