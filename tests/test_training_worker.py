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
