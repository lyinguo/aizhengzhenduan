"""Source failures remain distinguishable from model failures in persisted jobs."""
import pytest


@pytest.mark.parametrize('fail', [False, True])
def test_worker_persists_verified_source_or_specific_read_error(tmp_path, monkeypatch, fail):
    pytest.importorskip('torch')
    from types import SimpleNamespace
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.core.db import Base
    from app.core.errors import AppError
    from app.models.entities import Job, JobAttempt, Slide
    from app import worker
    from app.services import slide_io
    from app.services.analysis.base import AnalysisResult, write_json

    engine = create_engine('sqlite://'); Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    with sessions() as db:
        slide = Slide(project_id='fixture', name='source', source_path='fixture.gdc.json', state='ready')
        db.add(slide); db.flush()
        job = Job(project_id='fixture', slide_id=slide.id, kind='tissue_mask',
                  state='running', attempt=1, lease_token='fixture', input_json={})
        db.add(job); db.flush()
        db.add(JobAttempt(job_id=job.id, attempt=1)); db.commit(); key = job.id
    monkeypatch.setattr(worker, 'SessionLocal', sessions)
    monkeypatch.setattr(worker.settings, 'data_root', tmp_path)
    class Keeper:
        def __init__(self, *args): self.cancel_event = SimpleNamespace(is_set=lambda: False)
        def start(self): pass
        def stop(self): pass
    monkeypatch.setattr(worker, 'LeaseKeeper', Keeper)
    source = {'mode': 'verified-original-svs', 'checksum_verified': True, 'sha256': 'fixture'}
    meta = SimpleNamespace(width0=512, height0=512, mpp_x=.25, mpp_y=.25)
    monkeypatch.setattr(slide_io, 'get_reader', lambda _: SimpleNamespace(metadata=lambda: meta, source_provenance=source))
    def analyse(ctx):
        if fail: raise AppError('GDC_UNAVAILABLE', '原始切片读取失败', 503)
        write_json(ctx.artifact_dir / 'manifest.json', {'schema_version': 1})
        return AnalysisResult(summary={'kind': 'tissue_mask'}, device_info={'type':'cuda'})
    monkeypatch.setattr(worker.tissue_mask, 'run', analyse)
    loop = worker.WorkerLoop('test', 'cuda')
    loop.accelerator = {'type':'cuda'}
    loop.run_job(key)
    with sessions() as db:
        row = db.get(Job, key)
        if fail:
            assert row.state == 'failed' and row.error_code == 'GDC_UNAVAILABLE'
            assert row.error_message == 'GDC_UNAVAILABLE:原始切片读取失败'
        else:
            import json
            from pathlib import Path
            assert row.state == 'succeeded' and row.result_json['source'] == source
            assert json.loads((Path(row.artifact_dir) / 'summary.json').read_text(encoding='utf-8'))['source'] == source
    engine.dispose()
