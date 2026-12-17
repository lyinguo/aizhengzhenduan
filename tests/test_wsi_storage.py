"""Resource admission engineering tests; no claim about pathology accuracy."""
import hashlib
import json
from types import SimpleNamespace


import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import Job, Worker, ArtifactSet, AuditEvent, utcnow
from app.services import wsi_storage as disk, wsi_streaming as stream


@pytest.mark.parametrize("kind", ["virtual_shg", "virtual_her2"])
def test_space_recommendation_preserves_floor_and_reservations(db,tmp_path,monkeypatch,kind):
    cfg=settings(tmp_path)
    gib=1024**3
    db.add(Job(project_id="p",kind=kind,state="running",input_json={"streaming_plan":{"estimated_disk_bytes":gib}}))
    db.commit()
    monkeypatch.setattr(disk.shutil,"disk_usage",lambda _:SimpleNamespace(free=4*gib+100))
    budget=disk.recommendation_budget(db,cfg)
    assert budget==3*gib
    w,h=46336,44288
    n=disk.stain_recommendation(kind,w,h,budget)
    chosen=stream.direct_stain_plan(kind,w,h,n)
    assert 0<n<stream.plan(kind,w,h)["chunks"]
    assert chosen["estimated_disk_bytes"]<=budget and chosen["partition_count"]==n
    assert disk.stain_recommendation(kind,w,h,0)==0
    assert disk.stain_recommendation(kind,w,h,100*gib)==stream.plan(kind,w,h)["chunks"]


@pytest.fixture
def db():
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as session:yield session
    engine.dispose()


def settings(path):
    return SimpleNamespace(results_path=path,wsi_streaming_enabled=True,wsi_streaming_max_pixels=10**10,
                           wsi_streaming_disk_reserve_bytes=100)


def worker(db):
    db.add(Worker(name='storage-test',kind='analysis',device='cpu',state='ready',last_heartbeat_at=utcnow(),
                  capabilities_json={'streaming_only':True,'kinds':['virtual_shg','virtual_her2']}))
    db.commit()


def test_reservation_subtracts_current_physical_files_but_not_failed_attempt(db,tmp_path,monkeypatch):
    job=Job(project_id='private',kind='virtual_shg',state='running',attempt=2,input_json={'streaming_plan':{'estimated_disk_bytes':100_000}})
    db.add(job);db.commit()
    root=tmp_path/job.id
    for name,size in [('stream-cache',8000),('attempt-1',16000),('attempt-2',4000)]:
        folder=root/name;folder.mkdir(parents=True);(folder/'result.bin').write_bytes(b'x'*size)
    monkeypatch.setattr(disk.shutil,'disk_usage',lambda _:SimpleNamespace(free=200_000,total=1_000_000))
    used=disk.allocated_bytes(root/'stream-cache')+disk.allocated_bytes(root/'attempt-2')
    snapshot=disk.capacity(db,settings(tmp_path),{'estimated_disk_bytes':80_000},lock=True)
    assert snapshot['reserved_remaining_bytes']==100_000-used
    assert snapshot['can_start'] and snapshot['available_after_reservations_bytes']==200_000-(100_000-used)-100
    public=disk.public_status(snapshot,'another')
    assert 'job_id' not in public['blocking_jobs'][0] and 'project_id' not in public['blocking_jobs'][0]
    assert disk.public_status(snapshot,'private')['blocking_jobs'][0]['job_id']==job.id


def test_completed_vectors_release_only_sealed_core_budget(db,tmp_path,monkeypatch):
    w,h=87647,74788
    plan=stream.plan('nuclei_segmentation',w,h)
    job=Job(project_id='p',kind='nuclei_segmentation',state='running',phase='compute',attempt=2,
            done_units=670,total_units=1000,input_json={'streaming_plan':plan})
    db.add(job);db.commit()
    s=settings(tmp_path)
    s.wsi_streaming_disk_reserve_bytes=10*1024**3
    monkeypatch.setattr(disk.shutil,'disk_usage',lambda _:SimpleNamespace(free=int(52.3*1024**3)))
    shg=stream.plan('virtual_shg',w,h)
    root=tmp_path/job.id/'attempt-2'/'blocks'
    root.mkdir(parents=True)
    marker=root/'active'
    spec=[1000,[{'mpp_x':.2527,'mpp_y':.2527},'lizard-mitosis',w,h,[[0,0,2659,2659]],8]]
    marker.write_text(json.dumps(spec))
    (root/'0000000.json.part').write_bytes(b'partial')
    assert not disk.capacity(db,s,shg)['can_start']
    for i in range(100,770):
        (root/f'{i:07d}.json.gz').write_bytes(b'sealed')
    snapshot=disk.capacity(db,s,shg)
    assert snapshot['can_start']
    assert snapshot['reserved_remaining_bytes']==330*2*2659**2+1024**3
    for bad in ['broken',json.dumps([999,spec[1]])]:
        marker.write_text(bad)
        assert not disk.capacity(db,s,shg)['can_start']
    marker.write_text(json.dumps(spec))
    job.attempt=3
    db.commit()
    assert not disk.capacity(db,s,shg)['can_start']


def test_waiting_is_not_started_until_capacity_is_really_available(db,tmp_path,monkeypatch):
    worker(db);plan=stream.plan('virtual_shg',5000,5000)
    running=Job(project_id='p',kind='virtual_shg',state='running',input_json={'streaming_plan':plan})
    db.add(running);db.commit()
    other=stream.plan('virtual_her2',5000,5000)
    free=[max(plan['estimated_disk_bytes'],other['estimated_disk_bytes'])+101]
    monkeypatch.setattr(disk.shutil,'disk_usage',lambda _:SimpleNamespace(free=free[0]))
    admission=stream.preflight(db,settings(tmp_path),'virtual_her2',5000,5000,allow_wait=True)
    assert admission.pop('_admission_state')==disk.WAITING
    assert admission.pop('_capacity')['shortfall_bytes']>0
    waiting=Job(project_id='p',kind='virtual_her2',requested_device='cpu',state=disk.WAITING,input_json={'streaming_plan':admission})
    db.add(waiting);db.commit()
    assert disk.dispatch_waiting(db,settings(tmp_path))==[]
    assert waiting.state==disk.WAITING
    running.state='succeeded';db.commit()
    # Finishing does not imply disk was freed: final output may still occupy it.
    free[0]=100
    assert disk.dispatch_waiting(db,settings(tmp_path))==[]
    free[0]=other['estimated_disk_bytes']+101
    assert disk.dispatch_waiting(db,settings(tmp_path))==[waiting.id]
    assert waiting.state=='queued' and waiting.phase=='queued'
    assert disk.dispatch_waiting(db,settings(tmp_path))==[]


def test_genuinely_insufficient_disk_remains_rejected(db,tmp_path,monkeypatch):
    worker(db);monkeypatch.setattr(disk.shutil,'disk_usage',lambda _:SimpleNamespace(free=1000))
    with pytest.raises(AppError) as caught:stream.preflight(db,settings(tmp_path),'virtual_shg',5000,5000,allow_wait=True)
    assert caught.value.code=='WSI_DISK_CAPACITY' and 'GiB' in caught.value.message
    assert list(db.scalars(select(Job)))==[]


@pytest.mark.parametrize('broken',['none','running','incomplete','missing_counts','raw_digest','manifest_digest'])
def test_cleanup_requires_complete_verified_final_result(db,tmp_path,broken):
    job=Job(project_id='p',kind='virtual_shg',state='succeeded',attempt=1)
    db.add(job);db.flush()
    root=tmp_path/job.id;published=root/'published';cache=root/'stream-cache'
    published.mkdir(parents=True);cache.mkdir();(cache/'prediction.npy').write_bytes(b'cache')
    raw=published/'virtual-shg-raw.tiff';raw.write_bytes(b'final-result-engineering-fixture')
    manifest=published/'manifest.json';manifest.write_text('{}')
    sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
    job.artifact_dir=str(published)
    job.result_json={'streaming':{'coverage':1,'completed_chunks':1,'chunks':1,'raw_file':raw.name,'raw_sha256':sha(raw)}}
    artifact=ArtifactSet(job_id=job.id,attempt=1,root_dir=str(published),manifest_sha256=sha(manifest));db.add(artifact)
    if broken=='running':job.state='running'
    if broken=='incomplete':job.result_json={'streaming':{**job.result_json['streaming'],'coverage':.5}}
    if broken=='missing_counts':job.result_json={'streaming':{k:v for k,v in job.result_json['streaming'].items() if k not in {'chunks','completed_chunks'}}}
    if broken=='raw_digest':raw.write_bytes(b'changed')
    if broken=='manifest_digest':artifact.manifest_sha256='wrong'
    expected_freed=disk.allocated_bytes(cache)
    (cache/'prediction.part').hardlink_to(raw)
    db.commit();before=raw.read_bytes()
    freed=disk.prune_completed_caches(db,settings(tmp_path))
    assert raw.read_bytes()==before and manifest.is_file()
    assert cache.exists()==(broken!='none')
    assert freed==(expected_freed if broken=='none' else 0)
    assert len(list(db.scalars(select(AuditEvent))))==(1 if broken=='none' else 0)
    assert disk.prune_completed_caches(db,settings(tmp_path))==0


def test_api_wait_cancel_retry_and_idempotency_ignore_volatile_disk_numbers(db,tmp_path,monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.core.db import get_db
    from app.core.deps import get_current_user
    from app.core.errors import install_error_handlers
    from app.models.entities import User, Project, Slide
    from app.routers import jobs, slides
    monkeypatch.setattr(jobs.settings,'wsi_streaming_enabled',True)
    monkeypatch.setattr(jobs.settings,'data_root',tmp_path)
    monkeypatch.setattr(jobs.settings,'wsi_streaming_disk_reserve_bytes',100)
    jobs.settings.results_path.mkdir(parents=True)
    monkeypatch.setattr(jobs.shg,'available',lambda:True)
    monkeypatch.setattr(jobs,'_device_available',lambda *_:True)
    worker(db)
    actor=User(username='storage-admin',password_hash='unused',is_superuser=True);project=Project(name='Engineering')
    db.add_all([actor,project]);db.flush()
    slide=Slide(project_id=project.id,name='native-shape-fixture',state='ready',width0=50000,height0=50000)
    db.add(slide);db.flush()
    plan=stream.plan('virtual_shg',slide.width0,slide.height0)
    active=Job(project_id=project.id,kind='virtual_shg',state='running',input_json={'streaming_plan':plan})
    db.add(active);db.commit()
    free=[plan['estimated_disk_bytes']+200]
    monkeypatch.setattr(disk.shutil,'disk_usage',lambda _:SimpleNamespace(free=free[0]))
    app=FastAPI();install_error_handlers(app);app.include_router(jobs.router);app.include_router(slides.router)
    app.dependency_overrides[get_db]=lambda:db;app.dependency_overrides[get_current_user]=lambda:actor
    with TestClient(app) as client:
        endpoint=f'/projects/{project.id}/slides/{slide.id}/jobs';body={'kind':'virtual_shg'};headers={'Idempotency-Key':'storage-request'}
        response=client.post(endpoint,json=body,headers=headers);assert response.status_code==202
        data=response.json();assert data['state']==disk.WAITING and data['storage_status']['reserved_remaining_bytes']>0
        saved=db.get(Job,data['id']);assert '_capacity' not in saved.input_json['streaming_plan']
        assert client.post(f'/projects/{project.id}/slides/{slide.id}/archive').status_code==409
        # A pre-upgrade request hash must survive the admission-budget change.
        import json
        from app.models.entities import IdempotencyKey
        old={**plan,'estimated_disk_bytes':stream.stain_budget(saved.kind,50000,50000,2032,legacy=True)}
        previous={**saved.input_json,'streaming_plan':old}
        request={'kind':saved.kind,'input':previous,'device':'auto'}
        db.scalar(select(IdempotencyKey)).request_hash=hashlib.sha256(json.dumps(request,sort_keys=True).encode()).hexdigest()
        saved.input_json=previous
        db.commit()
        free[0]+=1000
        repeat=client.post(endpoint,json=body,headers=headers)
        assert repeat.status_code==202 and repeat.json()['id']==data['id'] and repeat.json()['idempotent']
        detail=f'/projects/{project.id}/jobs/{saved.id}'
        assert client.get(detail).json()['storage_status']['free_bytes']==free[0]
        free[0]=10
        assert client.post(endpoint,json=body,headers=headers).json()['id']==saved.id
        free[0]=plan['estimated_disk_bytes']+1200
        assert client.post(detail+'/cancel').json()['state']=='canceled'
        assert db.get(Job,active.id).state=='running'
        retried=client.post(detail+'/retry');assert retried.status_code==202 and retried.json()['state']==disk.WAITING
        assert db.get(Job,retried.json()['id']).input_json['streaming_plan']==plan
        assert saved.input_json['streaming_plan']==old
        client.post(f"/projects/{project.id}/jobs/{retried.json()['id']}/cancel")
        assert disk.dispatch_waiting(db,jobs.settings)==[]
        assert client.post(f'/projects/{project.id}/slides/{slide.id}/archive').status_code==200


def test_waiting_job_protects_its_trained_model_from_archival(db):
    from app.models.entities import MLModel, ModelVersion
    from app.routers import lifecycle_releases
    model=MLModel(key='engineering-storage-model',name='Engineering storage model',task='classification')
    db.add(model);db.flush()
    version=ModelVersion(model_id=model.id,version='engineering',source='trained',status='evaluated')
    db.add(version);db.flush()
    db.add(Job(project_id='p',kind='fine_tissue',state=disk.WAITING,model_version_id=version.id));db.commit()
    with pytest.raises(AppError) as error:lifecycle_releases.archive(version.id,db,SimpleNamespace(id='admin'),True)
    assert error.value.code=='MODEL_IN_USE' and version.status=='evaluated'


def test_upgrade_unstarted_waiter_keeps_original_scope_and_reserve(db,tmp_path,monkeypatch):
    w,h=95615,74462
    current=stream.plan('virtual_shg',w,h)
    old={**current,'estimated_disk_bytes':stream.stain_budget('virtual_shg',w,h,2032,legacy=True)}
    assert old['estimated_disk_bytes']==70685490320
    assert 38*1024**3 < current['estimated_disk_bytes'] < 39*1024**3
    config=settings(tmp_path)
    config.wsi_streaming_disk_reserve_bytes=10*1024**3
    usage=SimpleNamespace(free=current['estimated_disk_bytes']+10*1024**3-1)
    monkeypatch.setattr(disk.shutil,'disk_usage',lambda _:usage)
    job=Job(project_id='p',kind='virtual_shg',requested_device='cuda',state=disk.WAITING,
            input_json={'scope':{'type':'whole_slide'},'streaming_plan':old})
    db.add(job);db.commit()
    assert not disk.dispatch_waiting(db,config)
    assert job.input_json['streaming_plan']==current and job.state==disk.WAITING
    usage.free=70979309568
    assert not disk.capacity(db,config,old)['can_start']
    assert disk.dispatch_waiting(db,config)==[job.id]
    assert job.state=='queued' and job.input_json['scope']=={'type':'whole_slide'}
    assert disk.dispatch_waiting(db,config)==[]
    job.attempt=1
    assert disk.refresh_waiting_plan(job,old)==old
