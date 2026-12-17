"""Scheduling, seam ownership, viewport queries, and whole slide admission."""
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
import time
import threading

from app.services.analysis import cooperative, tiled_nuclei, hovernext
from app.services.analysis.base import AnalysisContext


def test_single_publisher_and_peer_recovery(tmp_path):
    barrier = threading.Event()
    owner = AnalysisContext('job','slide',tmp_path,10,10,2,None,None,tmp_path,worker_name='owner')
    peer = AnalysisContext('job','slide',tmp_path,10,10,2,None,None,tmp_path,worker_name='peer',assisting=True)
    def work(i):
        if i == 0:
            assert barrier.wait(4)
        time.sleep(.015)
        return i
    def fail(i):
        barrier.set()
        if i == 2:
            raise RuntimeError('peer lost')
        return i
    import pytest
    with ThreadPoolExecutor(max_workers=1) as pool:
        task = pool.submit(cooperative.process,owner,12,work,'weights')
        for _ in range(100):
            if (tmp_path/'blocks/active').is_file():
                break
            time.sleep(.005)
        with pytest.raises(RuntimeError,match='peer lost'):
            cooperative.process(peer,12,fail,'weights')
        task.result(timeout=4)
    assert not (tmp_path/'blocks/active').exists()
    rows = [cooperative.read_block(tmp_path/'blocks',i) for i in range(12)]
    assert [r['data'] for r in rows] == list(range(12))
    assert {r['worker'] for r in rows} == {'owner','peer'}


def test_wsi_scale_limit_and_edges():
    w,h=129479,70141
    blocks=list(tiled_nuclei.windows(w,h,.2527,.2527,'lizard-mitosis',32000000))
    assert len(blocks)>1
    assert sum((r-x)*(b-y) for (x,y,r,b),_ in blocks)==w*h
    for (x,y,r,b),(left,top,right,bottom) in blocks:
        assert 0<=left<=x<r<=right<=w and 0<=top<=y<b<=bottom<=h
        hovernext.validate_region(right-left,bottom-top,.2527,.2527,'lizard-mitosis',32000000)


def test_centroid_scope_stats_and_overview(tmp_path):
    types=[{'key':key} for key in hovernext.LIZARD_KEYS]
    data=dict(preset='local',model={'weights_sha256':hovernext.LIZARD_CHECKPOINT},types=types,
        instances=[dict(type=types[0]['key'],score=.96,area_px=4,centroid=[10,5],
                        points=[[9,4],[11,4],[11,6],[9,6]])])
    def select(core):
        return tiled_nuclei.project(data,core,(40,0,60,10),.25,.25,'lizard-mitosis','local')
    assert not select((40,0,50,10))
    rows=select((50,0,60,10))
    assert len(rows)==1 and rows[0]['centroid']==[50,5]
    stats=tiled_nuclei.stats(iter(rows),types)
    assert stats['total_nuclei']==1 and stats['total_nuclear_area_um2']==.25
    vector={'slide_id':'s','types':types,'tiles':[{'index':i,'core':[i*10,0,i*10+10,10],
            'count':1,'sample':rows} for i in range(20)]}
    overview=tiled_nuclei.viewport(SimpleNamespace(artifact_dir=tmp_path),vector)
    assert overview['sampled'] and len(overview['instances'])==20


def test_viewport_samples_after_filtering(tmp_path):
    job = SimpleNamespace(artifact_dir=tmp_path)
    vector = dict(slide_id="s", types=[], tiles=[dict(index=0, core=[0,0,30,30], count=7002)])
    owner = AnalysisContext("j","s",tmp_path,30,30,2,None,None,tmp_path)
    cells = [dict(centroid=[2,3])] * 7000 + [dict(centroid=[21,22])] * 2
    cooperative.process(owner, 1, lambda _:dict(instances=cells), "v")
    wide = tiled_nuclei.viewport(job, vector)
    assert wide["sampled"] and len(wide["instances"]) <= 6000
    small = tiled_nuclei.viewport(job, vector, "20,20,10,10")
    assert not small["sampled"] and len(small["instances"]) == 2


def test_full_slide_and_large_nuclear_roi_queue_with_separate_bounds(tmp_path,monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.pool import StaticPool
    from sqlalchemy.orm import Session
    from app.core.db import Base,get_db
    from app.core.deps import get_current_user
    from app.core.errors import install_error_handlers
    from app.models.entities import User,Project,Slide,Job
    from app.routers import jobs
    from app.services import wsi_storage
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    for k,v in dict(wsi_streaming_enabled=True,hovernext_base_url='http://offline',
                    hovernext_profile='lizard-mitosis',research_models_enabled=True,data_root=tmp_path).items():
        monkeypatch.setattr(jobs.settings,k,v)
    monkeypatch.setattr(wsi_storage.shutil,'disk_usage',lambda _:SimpleNamespace(free=120*1024**3))
    with Session(engine) as db:
        user=User(username='qa',password_hash='unused',is_superuser=True)
        project=Project(name='QA')
        db.add_all([user,project]);db.flush()
        slide=Slide(project_id=project.id,name='size-only',state='ready',width0=129479,height0=70141,mpp_x=.2527,mpp_y=.2527)
        db.add(slide);db.commit()
        app=FastAPI();install_error_handlers(app);app.include_router(jobs.router)
        app.dependency_overrides[get_db]=lambda:db
        app.dependency_overrides[get_current_user]=lambda:user
        with TestClient(app) as client:
            url=f'/projects/{project.id}/slides/{slide.id}/jobs'
            body={'kind':'nuclei_segmentation','scope':{'type':'whole_slide'}}
            res=client.post(url,json=body)
            assert res.status_code==202,res.text
            job=db.get(Job,res.json()['id'])
            assert job.requested_device=='cuda' and not job.input_json['roi']
            assert job.input_json['streaming_plan']['output_type']=='nucleus_vectors'
            body['scope']={'type':'rect','geometry':dict(min_x=0,min_y=0,max_x=40000,max_y=40000)}
            tiled = client.post(url,json=body)
            assert tiled.status_code == 202, tiled.text
            roi_job = db.get(Job,tiled.json()['id'])
            assert roi_job.input_json['streaming_plan']['width'] == 40000
            assert roi_job.input_json['streaming_plan']['height'] == 40000
            roi_job.state = 'canceled'
            db.commit()
            monkeypatch.setattr(jobs.settings, 'wsi_streaming_enabled', False)
            assert client.post(url,json=body).status_code==422

            from datetime import timedelta
            from app.models.entities import utcnow
            from app.services import analysis_devices
            monkeypatch.setattr(analysis_devices, 'gpu_ready', lambda:True)
            job.state = "running"
            job.attempt = 2
            job.lease_until = utcnow() + timedelta(seconds=60)
            db.commit()
            def idle():
                return cooperative.idle_target(db,[job.kind],jobs.settings)
            directory = jobs.settings.results_path / job.id
            old = directory / 'attempt-1/blocks/active'
            old.parent.mkdir(parents=True)
            old.touch()
            assert idle() is None
            current = directory / 'attempt-2/blocks/active'
            current.parent.mkdir(parents=True)
            current.touch()
            monkeypatch.setattr(jobs.settings, "gpu_assist_min_host_bytes", 0)
            assert idle() is None
            cooperative.block_path(current.parent,0).touch()
            monkeypatch.setattr(jobs.settings, "gpu_assist_min_host_bytes", 2**62)
            assert idle() is None
            monkeypatch.setattr(jobs.settings, "gpu_assist_min_host_bytes", 0)
            assert idle() == (job.id,2)
            other = Job(project_id=project.id, slide_id=slide.id, kind='tumor_heatmap',
                        requested_device='cuda', state='queued')
            db.add(other)
            db.commit()
            assert cooperative.idle_target(db, [job.kind, other.kind], jobs.settings) is None
            other.state = 'canceled'
            db.commit()
            assert cooperative.idle_target(db, [job.kind, other.kind], jobs.settings) == (job.id,2)
            job.cancel_requested_at = utcnow()
            db.commit()
            assert idle() is None
