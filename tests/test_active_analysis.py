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


def test_one_slide_accepts_five_gpu_jobs_and_a_retry(monkeypatch):
    """Exercise API / persistence only, with model availability isolated from inference."""
    from types import SimpleNamespace
    from app.models import lifecycle  # noqa: F401 - register portal bindings before create_all
    from app.services import inference
    monkeypatch.setattr(inference, 'active_deployment', lambda *args, **kwargs: SimpleNamespace(model_version_id='shared-classifier'))
    monkeypatch.setattr(jobs.virtual_stain, 'available', lambda: True)
    monkeypatch.setattr(jobs.shg, 'available', lambda: True)
    monkeypatch.setattr(jobs.settings, 'research_models_enabled', False)
    engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        actor = User(username='owner', password_hash='unused', is_superuser=True)
        project = Project(name='Same image')
        db.add_all([actor, project])
        db.flush()
        slide = Slide(project_id=project.id, name='fixture', state='ready', width0=256, height0=256)
        db.add(slide)
        db.commit()
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(jobs.router)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: actor
        root = f'/projects/{project.id}'
        kinds = ['tissue_semantic', 'virtual_shg', 'nuclei_segmentation', 'virtual_her2', 'tumor_heatmap']
        with TestClient(app) as client:
            def submit(kind):
                response = client.post(f'{root}/slides/{slide.id}/jobs',
                                       json={'kind': kind, 'scope': {'type': 'whole_slide'}, 'device': 'cuda'})
                assert response.status_code == 202, response.text
                assert response.json()['requested_device'] == 'cuda'
                return response.json()['id']

            def active(kind):
                response = client.get(f'{root}/jobs', params={'slide_id': slide.id, 'kind': kind,
                                                              'active_only': True, 'limit': 1})
                assert response.status_code == 200
                return response.json()['items'][0]

            tissue = db.get(Job, submit(kinds[0]))
            tissue.state = 'running'
            tissue.lease_until = utcnow() + timedelta(seconds=45)
            db.commit()
            ids = {kinds[0]: tissue.id, **{k: submit(k) for k in kinds[1:]}}
            assert len(set(ids.values())) == 5
            for kind, expected in ids.items():
                assert active(kind)['id'] == expected
                assert not active(kind)['lease_expired']
            shg = ids['virtual_shg']
            assert client.post(f'{root}/jobs/{shg}/cancel').json()['state'] == 'canceled'
            assert active('virtual_her2')['id'] == ids['virtual_her2']
            assert active(tissue.kind)['state'] == 'running'
            old = f'{root}/jobs/{tissue.id}'
            tissue.lease_until = utcnow() - timedelta(minutes=2)
            tissue.done_units, tissue.total_units = 2215, 2240
            db.commit()
            assert client.get(old).json()['lease_expired']
            canceled = client.post(old + '/cancel').json()
            assert canceled['state'] == 'canceled' and canceled['done_units'] == 2215
            assert not canceled['lease_expired'] and canceled['finished_at']
            assert client.post(old + '/cancel').json()['finished_at'] == canceled['finished_at']
            assert client.get(f'{root}/jobs', params={'slide_id': slide.id, 'kind': tissue.kind,
                                                     'active_only': True}).json()['total'] == 0
            retry = submit(tissue.kind)
            assert retry not in ids.values() and active(tissue.kind)['id'] == retry
            assert client.get(old).json()['state'] == 'canceled'
            current = db.get(Job, retry)
            current.state = 'running'
            current.lease_until = utcnow() + timedelta(seconds=45)
            db.commit()
            cancel = f'{root}/jobs/{retry}/cancel'
            assert client.post(cancel).json()['state'] == 'cancel_requested'
            requested = current.cancel_requested_at
            assert requested and client.post(cancel).json()['state'] == 'cancel_requested'
            assert current.cancel_requested_at == requested
            assert active('tumor_heatmap')['id'] == ids['tumor_heatmap']


def test_expired_cancellation_recovered_without_touching_other_jobs(monkeypatch):
    from app.models.entities import JobAttempt
    from app.services import wsi_storage
    from app.services.job_cancellation import reconcile_cancellations
    from sqlalchemy.orm import sessionmaker
    from types import SimpleNamespace

    engine = create_engine('sqlite://')
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    now = utcnow()
    past = now - timedelta(minutes=5)
    with sessions() as db:
        def make(state, lease, request):
            row = Job(project_id='qa', kind='tissue_semantic', state=state, cancel_requested_at=request,
                      lease_until=lease, lease_token='old', phase='compute', done_units=2215, total_units=2240, attempt=1)
            db.add(row)
            db.flush()
            return row

        lost = make('cancel_requested', past, now)
        missing = make('cancel_requested', None, past)
        live = make('cancel_requested', now + timedelta(seconds=30), past)
        grace = make('cancel_requested', now - timedelta(seconds=10), past)
        other = make('running', past, None)
        completed = make('succeeded', past, past)
        attempt = JobAttempt(job_id=lost.id, attempt=1)
        db.add(attempt)
        db.commit()
        monkeypatch.setattr(wsi_storage, 'SessionLocal', sessions)
        monkeypatch.setattr(wsi_storage, 'get_settings', lambda: SimpleNamespace(wsi_streaming_enabled=False))
        wsi_storage.resource_cycle()
        db.expire_all()
        assert lost.state == missing.state == 'canceled'
        assert lost.phase is None and lost.lease_token is None and lost.lease_until is None
        assert (lost.done_units, lost.total_units) == (2215, 2240)
        assert attempt.finished_at == lost.finished_at and attempt.exit_reason == 'CANCELED'
        assert live.state == grace.state == 'cancel_requested'
        assert other.state == 'running' and completed.state == 'succeeded'
        assert reconcile_cancellations(db) == 0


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


def test_partition_count_is_checked_against_actual_model_and_scope(monkeypatch):
    from types import SimpleNamespace
    from app.models import lifecycle  # noqa: F401
    from app.models.entities import MLModel, ModelVersion
    from app.services import inference
    monkeypatch.setattr(inference, 'active_deployment', lambda *args, **kwargs: SimpleNamespace(model_version_id='cls'))
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        actor=User(username='admin',password_hash='unused',is_superuser=True)
        project=Project(name='QA')
        db.add_all([actor, project, MLModel(id='m', key='c',name='c',task='classification')])
        db.flush()
        slide=Slide(project_id=project.id,name='fixture',state='ready',width0=256,height0=256)
        db.add_all([slide, ModelVersion(id='cls',model_id='m',version='V1',source='trained',params_json={'patch_size_level0':64})])
        db.commit()
        app=FastAPI()
        install_error_handlers(app)
        app.include_router(jobs.router)
        app.dependency_overrides[get_db]=lambda:db
        app.dependency_overrides[get_current_user]=lambda:actor
        with TestClient(app) as client:
            url=f'/projects/{project.id}/slides/{slide.id}/jobs'
            def submit(count, kind="tissue_semantic", **extra):
                return client.post(url,json={"kind":kind, "params":{"partition_count":count}, **extra})
            for count in (0, 17, 1.5, True, "9", None):
                assert submit(count).status_code == 422
            assert submit(3,kind="patch_index").status_code == 422
            assert submit(3,scope={"type":"rect","geometry":{"min_x":0,"min_y":0,"max_x":128,"max_y":128}}).status_code==422
            for kind in ("tissue_semantic","tumor_heatmap"):
                created=submit(7,kind)
                assert created.status_code == 202, created.text
                row=db.get(Job,created.json()["id"])
                assert row.input_json["params"]["partition_count"] == 7
                assert row.model_version_id == "cls"
                single = submit(1,kind).json()["input"]["params"]
                assert single["partition_count"] == 1 and single["partition_mode"] == "direct-input-v1"
                for count in (1, 8):
                    params = {"partition_mode": "overview-v1", "partition_count": count}
                    fast = submit(count, kind, params=params)
                    assert fast.status_code == 422, fast.text
                assert submit(1, kind, params={"partition_mode": "overview-v1"}).status_code == 422
                assert submit(1, kind, params={"partition_mode":"sampled-grid-v1", "partition_count":1}).status_code == 422
            slide.width0, slide.height0 = 129479, 70141
            db.commit()
            for kind in ("tissue_semantic", "tumor_heatmap"):
                params = {"partition_mode":"sampled-grid-v1", "partition_count":8}
                result = submit(8, kind, params=params)
                assert result.status_code == 202, result.text
                assert result.json()["input"]["params"].items() >= params.items()
                assert submit(8, kind, params=params, scope={"type":"rect",
                    "geometry":{"min_x":0,"min_y":0,"max_x":128,"max_y":128}}).status_code == 422
            assert submit(8, "virtual_shg", params=params).status_code == 422


def test_whole_stream_count_validation_and_reuse(tmp_path,monkeypatch):
    from app.services import wsi_streaming
    from types import SimpleNamespace
    for key,value in dict(wsi_streaming_enabled=True, research_models_enabled=True,
            hovernext_profile='lizard-mitosis',hovernext_base_url='http://localhost',
            hovernext_max_pixels=32000000,data_root=tmp_path).items():
        monkeypatch.setattr(jobs.settings,key,value)
    jobs.settings.results_path.mkdir(parents=True)
    for provider in (jobs.shg,jobs.virtual_stain,jobs.lung,jobs.fine_tissue):
        monkeypatch.setattr(provider,'available',lambda:True)
    monkeypatch.setattr(wsi_streaming.shutil,'disk_usage',lambda _:SimpleNamespace(free=200*1024**3))
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        actor=User(username='admin',password_hash='unused',is_superuser=True)
        project=Project(name='QA')
        db.add_all([actor,project]);db.flush()
        slide=Slide(project_id=project.id,name='odd',width0=6001,height0=4503,mpp_x=.25,mpp_y=.25,state='ready')
        db.add(slide);db.commit()
        app=FastAPI()
        install_error_handlers(app)
        app.include_router(jobs.router)
        app.dependency_overrides[get_db]=lambda:db
        app.dependency_overrides[get_current_user]=lambda:actor
        with TestClient(app) as client:
            url=f'/projects/{project.id}/slides/{slide.id}/jobs'
            for kind,recommended in [('virtual_shg',9),('virtual_her2',30),('nuclei_segmentation',6),
                                     ('fine_tissue',4),('lung_segmentation',9)]:
                def submit(count,**extra):
                    return client.post(url,headers={'Idempotency-Key':f'{kind}-{count}'},json={'kind':kind,'params':{'whole_slide_streaming':True,
                        'partition_count':count},'reuse_existing':True,**extra})
                for bad in (0, True, 1.5, 999999):
                    assert submit(bad).status_code==422
                assert submit(3,scope={'type':'rect','geometry':{'min_x':0,'min_y':0,'max_x':128,'max_y':128}}).status_code==422
                result=submit(13)
                assert result.status_code==202, result.text
                saved=result.json()
                assert saved['input']['params']['partition_count']==13
                assert saved['input']['streaming_plan'] and saved['requested_device']=='cuda'
                assert submit(13).json()['id']==saved['id']
                db.get(Job,saved['id']).state='succeeded'
                db.commit()
                default=submit(recommended).json()
                assert default['id'] != saved['id']
                if kind == 'virtual_shg':
                    # The recommended count is still an explicit direct inference request.
                    # Dropping it would resume the retired sliding-window path.
                    assert default['input']['params']['shg_direct'] is True
                    assert default['input']['params']['partition_count'] == recommended
                    spec = default['input']['streaming_plan']
                    assert spec['inference_mode'] == 'shg-direct-v1'
                    assert spec['partition_count'] == recommended and spec['downsample'] == 1
                    assert (spec['width'], spec['height']) == (6001, 4503)
                elif kind in ('virtual_her2','nuclei_segmentation'):
                    assert default['input']['params']['partition_count'] == recommended
                    assert default['input']['params']['partition_mode'] == 'direct-input-v1'
                    spec = default['input']['streaming_plan']
                    assert spec['partition_count'] == recommended
                    if kind == 'virtual_her2':
                        assert spec['inference_mode'] == 'her2-direct-v1' and spec['downsample'] == 1
                        assert saved['input']['streaming_plan']['downsample'] == 2
                    else:
                        assert spec['chunks'] == recommended
                else:
                    assert 'partition_count' not in default['input']['params']
                params = {'partition_mode': 'overview-v1', 'partition_count': 8}
                quick = submit(8, params=params)
                assert quick.status_code == 422, quick.text
                legacy = Job(kind=kind, project_id=project.id, slide_id=slide.id, created_by=actor.id,
                             state="failed", input_json={"params": params})
                db.add(legacy)
                db.commit()
                retry = client.post(f'/projects/{project.id}/jobs/{legacy.id}/retry')
                assert retry.status_code == 422, retry.text
                assert not db.query(Job).filter_by(retry_of=legacy.id).count()
                assert submit(8).status_code == 202
                assert submit(9, params=dict(params, nuclei_adaptive=True)).status_code == 422
                # Round fractional ROI edges outwards. Force tiling on this small fixture.
                key = dict(virtual_shg='shg_max_pixels',virtual_her2='virtual_stain_max_pixels',
                           lung_segmentation='lung_max_pixels',fine_tissue='fine_tissue_max_pixels',
                           nuclei_segmentation='hovernext_max_pixels')[kind]
                monkeypatch.setattr(jobs.settings, key, 8_000_000)
                scope = dict(type="rect", geometry=dict(min_x=99.7,min_y=141.5,max_x=5500,max_y=4100.1))
                request = dict(kind=kind,scope=scope,params=dict(whole_slide_streaming=False))
                response = client.post(url, json=request)
                assert response.status_code == 202, response.text
                data = response.json()['input']
                assert data['roi']['geometry'] == scope['geometry']
                spec = data['streaming_plan']
                assert (spec['width'],spec['height']) == (5401,3960)
                full = default['input']['streaming_plan']
                if kind == 'nuclei_segmentation':
                    # Compare ROI and whole slide at the same resolution. Direct mode
                    # stores only N vector blocks irrespective of the level-0 area.
                    native = wsi_streaming.plan(kind,6001,4503)
                    assert full['estimated_disk_bytes'] == 128*1024**2 + recommended*256*1024
                    assert full['estimated_disk_bytes'] < spec['estimated_disk_bytes'] < native['estimated_disk_bytes']
                else:
                    assert spec['estimated_disk_bytes'] < full['estimated_disk_bytes']
                assert data['slide']['width'] == 6001
                scope['geometry']['max_x'] = 150
                scope['geometry']['max_y'] = 210
                small = client.post(url,json=request)
                assert small.status_code == 202, small.text
                assert not small.json()['input']['streaming_plan']
