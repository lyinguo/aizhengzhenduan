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


def test_redis_outage_keeps_device_gate_and_finishes_once(tmp_path, monkeypatch):
    sessions, (key, _) = setup(tmp_path, monkeypatch)
    monkeypatch.setattr(training_worker, "SessionLocal", sessions)
    monkeypatch.setattr(worker, "SessionLocal", sessions)
    monkeypatch.setenv("TRAINING_REDIS_URL", "redis://127.0.0.1:1")
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT", "101")
    monkeypatch.setenv("TRAINING_MIN_RAM_MB", "99999999")
    loop = worker.WorkerLoop("isolated", "cpu")
    with sessions() as db:
        row = db.get(TrainingRun, key)
        row.state = "queued"
        row.config_json = {**row.config_json, "pause_requested": False, "epochs": 1}
        queue.submit(db, row)
        assert row.state == "pending_queue"
        assert not training_worker.run_one(loop)
        db.refresh(row)
        assert row.phase == "memory_busy"
        monkeypatch.setenv("TRAINING_MIN_RAM_MB", "1")
        assert training_worker.run_one(loop)
        db.refresh(row)
        assert row.state == "succeeded", row.error_message
        assert db.get(ModelVersion, row.model_version_id).weights_sha256
        assert queue.claim(db, "cpu", queue.client()) is None
        assert db.query(ModelVersion).count() == 1


def test_reconnect_does_not_double_claim_or_resurrect_canceled(tmp_path, monkeypatch):
    sessions, (key, _) = setup(tmp_path, monkeypatch)
    monkeypatch.setenv("TRAINING_REDIS_URL", os.environ["TEST_TRAINING_REDIS"])
    monkeypatch.setenv("TRAINING_MIN_RAM_MB", "1")
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT", "101")
    live = queue.client()
    monkeypatch.setenv("TRAINING_REDIS_URL", "redis://127.0.0.1:1")
    offline = queue.client()
    with sessions() as db:
        first = db.get(TrainingRun, key)
        first.state = "queued"
        first.config_json = {**first.config_json, "queue_time": 1}
        second = TrainingRun(name="next", model_id=first.model_id, dataset_id=first.dataset_id,
                             config_json={**first.config_json, "queue_time": 2}, state="queued")
        db.add(second)
        db.commit()
        queue.sync(live, first)
        queue.sync(live, second)
        assert queue.claim(db, "cpu", offline) == key
        assert queue.claim(db, "cpu", live) is None
        first.cancel_requested = True
        db.commit()
        queue.finish(db, key, offline)
        assert first.state == "canceled"
        assert queue.claim(db, "cpu", live) == second.id
        assert live.hget(queue.status(key), "state") == "canceled"
        assert not live.zcard(queue.queue("cpu"))
        queue.finish(db, second.id, live)
        assert not live.scard("lamina:training:active:cpu")


def test_resource_gate_cpu_and_missing_gpu(monkeypatch):
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT","0")
    assert queue.resource_wait("cpu")=="cpu_busy"
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT","101")
    monkeypatch.setenv("TRAINING_MIN_RAM_MB","1")
    monkeypatch.setenv("TRAINING_MIN_VRAM_MB","99999999")
    assert queue.resource_wait("cuda")=="gpu_busy"


def test_gpu_redis_training_and_head_finetune(tmp_path, monkeypatch):
    """Opt-in only: two tiny real GPU runs and an isolated Redis queue."""
    import time
    import torch
    from pathlib import Path
    from app.models.entities import Worker

    if not torch.cuda.is_available():
        pytest.skip('requires CUDA or ROCm')
    sessions, (key, revision_id) = setup(tmp_path, monkeypatch)
    monkeypatch.setattr(training_worker, 'SessionLocal', sessions)
    monkeypatch.setattr(worker, 'SessionLocal', sessions)
    monkeypatch.setattr(api, 'sync_catalog', lambda db: None)
    monkeypatch.setenv('TRAINING_REDIS_URL', os.environ['TEST_TRAINING_REDIS'])
    loop = worker.WorkerLoop('isolated-gpu', 'cuda')
    with sessions() as db:
        loop.register(db)
        w = db.query(Worker).filter_by(name=loop.name).one()
        w.kind = 'training'
        w.capabilities_json = {**w.capabilities_json, 'training': True, 'kinds': []}
        run = db.get(TrainingRun, key)
        model_id = run.model_id
        db.delete(run)
        db.commit()
    previous = None
    for mode in ('scratch', 'head'):
        with sessions() as db:
            body = api.Train(name='test-' + mode, model_id=model_id, dataset_revision_id=revision_id,
                             mode=mode, base_version_id=previous, epochs=1, batch_size=2)
            result = api.create(body, db, SimpleNamespace(id='admin'))
            assert result['config']['device'] == 'cuda'
            assert queue.client().zscore(queue.queue('cuda'), result['id']) is not None
        # A busy GPU should defer the same request, then run it once when
        # available. Keep the actual admission limits for both training runs.
        if mode == 'head':
            with monkeypatch.context() as busy:
                busy.setenv('TRAINING_MIN_VRAM_MB', str(torch.cuda.mem_get_info()[1] // 2**20 + 1))
                deadline = time.monotonic() + 30
                while True:
                    assert not training_worker.run_one(loop)
                    with sessions() as db:
                        waiting = db.get(TrainingRun, result['id'])
                        assert waiting.state == 'queued' and not waiting.model_version_id
                        assert queue.client().zscore(queue.queue('cuda'), waiting.id) is not None
                        if waiting.phase == 'gpu_busy':
                            break
                        assert waiting.phase in ('cpu_busy', 'memory_busy'), waiting.phase
                        assert time.monotonic() < deadline, waiting.phase
                    time.sleep(1)
        deadline = time.monotonic() + 30
        while not training_worker.run_one(loop):
            with sessions() as db:
                waiting = db.get(TrainingRun, result['id'])
                assert waiting.state == 'queued' and not waiting.model_version_id
                assert waiting.phase in ('cpu_busy', 'memory_busy', 'gpu_busy'), waiting.phase
                assert time.monotonic() < deadline, f"GPU training still waiting: {waiting.phase}"
            time.sleep(1)
        with sessions() as db:
            row = db.get(TrainingRun, result['id'])
            assert row.state == 'succeeded', (row.phase, row.error_message)
            assert queue.client().zscore(queue.queue('cuda'), row.id) is None
            assert db.query(ModelVersion).count() == (1 if mode == 'scratch' else 2)
            version = db.get(ModelVersion, row.model_version_id)
            assert version.params_json['base_version_id'] == previous
            assert version.metrics_json['test_not_used'] and version.metrics_json['validation']
            assert Path(version.weights_path).is_file()
            before = torch.load(version.params_json['initial_checkpoint_path'], map_location='cpu', weights_only=True)['state_dict']
            after = torch.load(version.weights_path, map_location='cpu', weights_only=True)['state_dict']
            assert any(not torch.equal(before[k], after[k]) for k in before)
            assert torch.cuda.max_memory_allocated() > 0
            print(mode, torch.cuda.get_device_name(), torch.version.hip, row.history_json[0]['train_loss'],
                  torch.cuda.max_memory_allocated(), version.status)
            previous = version.id
