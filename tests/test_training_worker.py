"""Training must remain schedulable while ordinary inference workers are busy."""
def test_dedicated_training_dispatch_skips_analysis_and_other_devices(monkeypatch):
    import pytest
    pytest.importorskip('torch')
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.core.db import Base
    from app.models.entities import Job,TrainingRun
    from app import training_worker
    from app.worker import WorkerLoop
    engine=create_engine('sqlite://');Base.metadata.create_all(engine);sessions=sessionmaker(engine)
    with sessions() as db:
        cpu=TrainingRun(model_id='engineering',dataset_id='engineering',name='cpu',config_json={'device':'cpu'},state='queued')
        cuda=TrainingRun(model_id='engineering',dataset_id='engineering',name='cuda',config_json={'device':'cuda'},state='queued')
        job=Job(project_id='engineering',kind='virtual_her2',state='queued',requested_device='cpu')
        db.add_all([cpu,cuda,job]);db.commit();cpu_id,cuda_id,job_id=cpu.id,cuda.id,job.id
    monkeypatch.setattr(training_worker,'SessionLocal',sessions)
    monkeypatch.setattr(training_worker,'process_next_evaluation',lambda device:False)
    loop=WorkerLoop('dedicated-training-test','cpu');observed=[]
    loop.run_training=lambda key:observed.append(key)
    assert training_worker.run_one(loop) and observed==[cpu_id]
    assert not training_worker.run_one(loop)
    with sessions() as db:
        assert db.get(TrainingRun,cuda_id).state=='queued' and db.get(Job,job_id).state=='queued'
    monkeypatch.setattr(training_worker,'process_next_evaluation',lambda device:True)
    assert training_worker.run_one(loop) and observed==[cpu_id]


def test_restart_requeues_interrupted_evaluation_on_its_own_device(tmp_path, monkeypatch):
    import pytest
    pytest.importorskip("torch")
    from app import worker, training_worker
    from app.models.entities import TrainingRun, ModelVersion
    from app.models.lifecycle import EvaluationRun
    from app.services import lifecycle_training, lifecycle_evaluation
    from test_versioned_training import setup

    sessions, (key, revision) = setup(tmp_path, monkeypatch)
    for module in (worker, training_worker, lifecycle_evaluation):
        monkeypatch.setattr(module, "SessionLocal", sessions)
    monkeypatch.setenv("TRAINING_REDIS_URL", "redis://127.0.0.1:1")
    monkeypatch.setenv("TRAINING_MIN_RAM_MB", "1")
    monkeypatch.setenv("TRAINING_MAX_CPU_PERCENT", "101")
    with sessions() as db:
        run = db.get(TrainingRun, key)
        run.config_json = {**run.config_json, "pause_requested": False, "epochs": 1}
        db.commit()
    lifecycle_training.run_versioned_training(key)
    with sessions() as db:
        run = db.get(TrainingRun, key)
        assert run.state == "succeeded", run.error_message
        policy = dict(accuracy=0., macro_f1=0., mean_iou=0., mean_dice=0., min_samples=2,
                      min_class_support=1, max_regression=1., request_sequence=2)
        def add(device, state):
            row = EvaluationRun(model_version_id=run.model_version_id, dataset_revision_id=revision,
                                policy={**policy, "device": device}, created_by="admin", state=state,
                                result={"progress": {"phase": "current", "current": 2, "test_samples": 4}})
            db.add(row)
            db.flush()
            return row.id
        previous, gpu, eid = add("cpu", "rejected"), add("cuda", "running"), add("cpu", "running")
        db.get(ModelVersion, run.model_version_id).status = "evaluating"
        db.commit()
    loop = worker.WorkerLoop("restart-test", "cpu")
    loop.stop = True
    training_worker.serve(loop)
    with sessions() as db:
        row = db.get(EvaluationRun, eid)
        assert row.state == "queued"
        assert row.result["progress"]["current"] == 0
        assert row.result["progress"]["phase"] == "queued"
        assert row.policy["request_sequence"] == 2
    assert training_worker.run_one(loop)
    assert not training_worker.run_one(loop)
    with sessions() as db:
        row = db.get(EvaluationRun, eid)
        assert row.state == "completed", row.error
        assert row.result["metrics"]["samples"] == row.result["baseline"]["samples"] == 4
        assert db.get(EvaluationRun, previous).state == "rejected"
        assert db.get(EvaluationRun, gpu).state == "running"
        assert db.query(EvaluationRun).count() == 3
