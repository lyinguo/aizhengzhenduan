"""Opening a slide recovers real active jobs without creating new analysis."""
from datetime import timedelta
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from app.core.db import Base,get_db
from app.core.deps import get_current_user
from app.core.errors import install_error_handlers
from app.models.entities import User,Project,Slide,Job,utcnow
from app.routers import jobs


def test_active_filter_is_slide_kind_scoped_and_requires_project_permission():
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        actor=User(username='owner',password_hash='unused',is_superuser=True)
        outsider=User(username='outsider',password_hash='unused')
        project=Project(name='Engineering');db.add_all([actor,outsider,project]);db.flush()
        slide=Slide(project_id=project.id,name='source',state='ready',width0=256,height0=256);db.add(slide);db.flush()
        now=utcnow()
        rows=[Job(project_id=project.id,slide_id=slide.id,kind='virtual_her2',state=state,created_at=now+timedelta(seconds=index)) for index,state in enumerate(['running','waiting_resources','succeeded','failed','canceled'])]
        db.add_all(rows+[Job(project_id=project.id,slide_id='other-slide',kind='virtual_her2',state='running'),Job(project_id=project.id,slide_id=slide.id,kind='fine_tissue',state='running')]);db.commit()
        app=FastAPI();install_error_handlers(app);app.include_router(jobs.router)
        app.dependency_overrides[get_db]=lambda:db
        current={'user':actor};app.dependency_overrides[get_current_user]=lambda:current['user']
        with TestClient(app) as client:
            endpoint=f'/projects/{project.id}/jobs'
            query={'slide_id':slide.id,'kind':'virtual_her2','active_only':'true','limit':1}
            page=client.get(endpoint,params=query)
            assert page.status_code==200 and page.json()['total']==2
            assert page.json()['items'][0]['id']==rows[1].id
            assert client.get(endpoint,params={**query,'active_only':'false'}).json()['total']==5
            assert client.get(f'/projects/{project.id}/jobs/{rows[1].id}').json()['state']=='waiting_resources'
            current['user']=outsider
            assert client.get(endpoint,params=query).status_code==404


def test_dedicated_small_analysis_worker_skips_large_jobs_and_keeps_roi(monkeypatch):
    monkeypatch.setattr('app.services.analysis_devices.gpu_ready',lambda: True)
    from app.worker import WorkerLoop
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    with Session(engine) as db:
        now=utcnow()
        large=Job(project_id='engineering',kind='virtual_her2',requested_device='cuda',state='queued',created_at=now,
                  input_json={'scope':{'type':'whole_slide'},'slide':{'width':87647,'height':74788}})
        small=Job(project_id='engineering',kind='virtual_her2',requested_device='cuda',state='queued',created_at=now+timedelta(seconds=1),
                  input_json={'scope':{'type':'whole_slide'},'slide':{'width':513,'height':271}})
        roi=Job(project_id='engineering',kind='virtual_shg',requested_device='cuda',state='queued',created_at=now+timedelta(seconds=2),
                input_json={'scope':{'type':'rect'},'slide':{'width':87647,'height':74788},'roi':{'geometry':{'min_x':100,'min_y':200,'max_x':1100,'max_y':1200}}})
        db.add_all([large,small,roi]);db.commit()
        worker=WorkerLoop('interactive-test','cuda',max_region_pixels=4_000_000)
        assert worker.claim_job(db).id==small.id
        assert worker.claim_job(db).id==roi.id
        assert worker.claim_job(db) is None and large.state=='queued'
