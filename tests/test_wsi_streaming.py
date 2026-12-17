"""Native coverage/queue/storage tests are distinct from real-checkpoint validation."""
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from PIL import Image
import pytest
import tifffile
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import Worker,Job,utcnow
from app.services import wsi_streaming as queue
from app.services.analysis import streaming_stain as stream
from app.services.analysis.base import AnalysisContext
from app.services.prediction_download import signature,verify,prediction_path


def write_inline(cache, ctx, raw, kind, step):
    import hashlib
    height, width = raw.shape[:2]
    tiles = [raw[y:y+step, x:x+step] for y in range(0,height,step) for x in range(0,width,step)]
    p = dict(queue.plan(kind, width, height), chunk_size=step, chunks=len(tiles))
    with stream.checkpoint(cache,p) as store:
        for tile in tiles:
            store.append(stream.encode_chunk(tile, step))
    with stream.checkpoint(cache,p) as store:
        for tile in tiles:
            restored = store.restore(lambda b: stream.decode_chunk(b, kind, step, *tile.shape[:2]))
            assert np.array_equal(restored,tile)
        digest = store.seal(ctx)
    path = ctx.artifact_dir / 'raw.tiff'
    path.hardlink_to(cache/'prediction.part')
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
    assert path.samefile(cache/'prediction.part')
    return path


def test_native_plan_storage_and_worker_admission(tmp_path,monkeypatch):
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    settings=SimpleNamespace(wsi_streaming_enabled=True,wsi_streaming_max_pixels=10_000_000_000,wsi_streaming_disk_reserve_bytes=100,results_path=tmp_path)
    with Session(engine) as db:
        with pytest.raises(AppError) as e:queue.preflight(db,settings,'virtual_shg',95615,74462)
        assert e.value.code=='WSI_WORKER_UNAVAILABLE'
        db.add(Worker(name='streaming',kind='analysis',device='cpu',state='ready',last_heartbeat_at=utcnow(),capabilities_json={'streaming_only':True,'kinds':['virtual_shg']}));db.commit()
        monkeypatch.setattr(queue.shutil,'disk_usage',lambda _:SimpleNamespace(free=60*1024**3))
        plan=queue.preflight(db,settings,'virtual_shg',95615,74462)
        assert plan['output_pixels']==95615*74462 and plan['downsample']==1 and not plan['skips_background']
        db.add(Job(project_id='unit',kind='virtual_shg',state='queued',input_json={'streaming_plan':plan}));db.commit()
        with pytest.raises(AppError) as e:queue.preflight(db,settings,'virtual_shg',95615,74462)
        assert e.value.code=='WSI_DISK_CAPACITY'


@pytest.mark.parametrize("kind,raw_bytes,display_bytes", [("virtual_shg",4,1), ("virtual_her2",3,3)])
def test_stain_disk_bound_and_near_limit_admission(kind, raw_bytes, display_bytes, tmp_path, monkeypatch):
    width, height = 129479, 70141
    p = queue.plan(kind, width, height)
    needed = p["estimated_disk_bytes"]
    # Count even the almost-empty padded edge blocks once; do not assume compressibility.
    old = queue.stain_budget(kind, width, height, p["chunk_size"], legacy=True)
    assert old - needed >= p["chunks"] * p["chunk_size"]**2 * raw_bytes
    assert needed > p["chunks"] * p["chunk_size"]**2 * raw_bytes + width * height * display_bytes * 4 / 3
    reserve = 10 * 1024**3
    assert needed + reserve < 131 * 1024**3
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    settings = SimpleNamespace(wsi_streaming_enabled=True, results_path=tmp_path,
                               wsi_streaming_max_pixels=10**10, wsi_streaming_disk_reserve_bytes=reserve)
    usage = SimpleNamespace(free=needed + reserve - 1)
    monkeypatch.setattr(queue.shutil, "disk_usage", lambda _: usage)
    with Session(engine) as db:
        with pytest.raises(AppError, match="磁盘") as error:
            queue.preflight(db, settings, kind, width, height, device="cuda", allow_wait=True)
        assert error.value.code == "WSI_DISK_CAPACITY"
        usage.free += 1
        assert queue.preflight(db, settings, kind, width, height, device="cuda", allow_wait=True)["_admission_state"] == "queued"


@pytest.mark.parametrize("kind,step", [("virtual_shg",2032), ("virtual_her2",1024)])
def test_lossless_compressed_checkpoints_and_disk_guard(kind, step, tmp_path, monkeypatch):
    rng = np.random.default_rng(42)
    raw = (rng.random((step+1, step+3), dtype=np.float32) if kind == "virtual_shg"
           else rng.integers(0, 256, (step+1, step+3, 3), dtype=np.uint8))
    height, width = raw.shape[:2]
    ctx = AnalysisContext('job', 'slide', tmp_path/'unused', width, height, 12, None, None, tmp_path)
    cache = tmp_path / 'cache'
    cache.mkdir()
    tiff = write_inline(cache, ctx, raw, kind, step)
    assert np.array_equal(tifffile.imread(tiff), raw)
    overlay, stats = stream.build_pyramid(tmp_path, tiff, width, height, kind, ctx)
    from app.services.analysis.shg import display_image
    expected = display_image(raw) if kind == 'virtual_shg' else Image.fromarray(raw)
    assert stats['intensity_histogram']['counts'] == expected.convert('L').histogram()
    for tile in (tmp_path/'overlay'/str(overlay['max_level'])).glob('*.png'):
        x, y = [int(i)*254 for i in tile.stem.split('_')]
        with Image.open(tile) as im:
            assert im.mode == ('L' if kind == 'virtual_shg' else 'RGB')
            assert np.array_equal(im.convert('RGB'), expected.crop((x,y,x+im.width,y+im.height)))
    monkeypatch.setattr(stream.shutil, 'disk_usage', lambda _: SimpleNamespace(free=0))
    with pytest.raises(RuntimeError, match="WSI_DISK_CAPACITY"):
        stream.ensure_space(ctx, 1)
    with pytest.raises(RuntimeError, match="WSI_DISK_CAPACITY"):
        stream.build_pyramid(tmp_path, tiff, width, height, kind, ctx)


def test_normal_and_streaming_queues_are_isolated(monkeypatch):
    monkeypatch.setattr('app.services.analysis_devices.gpu_ready',lambda: True)
    pytest.importorskip('torch')
    from app.worker import WorkerLoop
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    with Session(engine) as db:
        regular=Job(project_id='unit',kind='virtual_shg',requested_device='cuda',state='queued',input_json={})
        large=Job(project_id='unit',kind='virtual_shg',requested_device='cuda',state='queued',input_json={'streaming_plan':queue.plan('virtual_shg',5000,5000)})
        db.add_all([regular,large]);db.commit()
        normal=WorkerLoop('normal','cuda');special=WorkerLoop('large','cuda',streaming_only=True)
        assert normal.claim_job(db).id==regular.id
        assert normal.claim_job(db) is None
        assert special.claim_job(db).id==large.id
        assert special.claim_job(db) is None


def test_api_queues_full_native_scope_offline_with_disk_checks(tmp_path,monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.pool import StaticPool
    from app.core.db import get_db
    from app.core.deps import get_current_user
    from app.core.errors import install_error_handlers
    from app.models.entities import User,Project,Slide
    from app.routers import jobs
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool);Base.metadata.create_all(engine)
    monkeypatch.setattr(jobs.settings,'wsi_streaming_enabled',True)
    monkeypatch.setattr(jobs.settings,'data_root',tmp_path)
    jobs.settings.results_path.mkdir(parents=True)
    monkeypatch.setattr(jobs.shg,'available',lambda:True)
    monkeypatch.setattr(queue.shutil,'disk_usage',lambda _:SimpleNamespace(free=200*1024**3))
    with Session(engine) as db:
        user=User(username='test',password_hash='unused',is_superuser=True);project=Project(name='Engineering')
        db.add_all([user,project]);db.flush()
        slide=Slide(project_id=project.id,name='native-shape-fixture',state='ready',width0=95615,height0=74462);db.add(slide);db.commit()
        app=FastAPI();install_error_handlers(app);app.include_router(jobs.router)
        app.dependency_overrides[get_db]=lambda:db;app.dependency_overrides[get_current_user]=lambda:user
        with TestClient(app) as client:
            endpoint=f'/projects/{project.id}/slides/{slide.id}/jobs';body={'kind':'virtual_shg','scope':{'type':'whole_slide'}}
            offline=client.post(endpoint,json=body)
            assert offline.status_code==202 and db.get(Job,offline.json()["id"]).requested_device=="cuda"
            old=db.get(Job,offline.json()["id"])
            old.state="canceled"
            old.requested_device="cpu"
            db.commit()
            retried=client.post(f'/projects/{project.id}/jobs/{old.id}/retry')
            assert retried.status_code==202 and retried.json()["requested_device"]=="cuda"
            db.get(Job,retried.json()["id"]).state="canceled"
            db.add(Worker(name='streaming',kind='analysis',device='cpu',state='ready',last_heartbeat_at=utcnow(),capabilities_json={'streaming_only':True,'kinds':['virtual_shg']}));db.commit()
            response=client.post(endpoint,json=body);assert response.status_code==202
            job=db.get(Job,response.json()['id'])
            assert job.input_json['roi'] is None and job.input_json['streaming_plan']['output_pixels']==95615*74462
            job.state = "canceled"
            slide.width0,slide.height0 = 87647,74788
            db.commit()
            for bad in [0, False, 3, 2.5, 256, "4"]:
                assert client.post(endpoint,json={**body,'params':{'shg_downsample':bad}}).status_code==422
            scaled = {**body,'params':{'shg_downsample':4, 'partition_count':110}}
            response = client.post(endpoint,json=scaled)
            assert response.status_code==202, response.text
            job = db.get(Job,response.json()['id'])
            plan = job.input_json['streaming_plan']
            assert (plan['width'],plan['height'],plan['chunks']) == (21912,18697,110)
            assert job.input_json['params']['partition_count']==110 and job.input_json['slide']['width']==87647
            assert job.input_json['params']['shg_direct'] is True
            assert plan['inference_mode']=='shg-direct-v1'
            job.state = "canceled"
            db.commit()
            retried = client.post(f'/projects/{project.id}/jobs/{job.id}/retry')
            assert retried.status_code==202 and db.get(Job,retried.json()['id']).input_json['streaming_plan']==plan
            bad=client.post(endpoint,json={**body,'params':dict(partition_count=8,shg_downsample=2)})
            assert bad.status_code==422
            eight=client.post(endpoint,json={**body,'params':dict(partition_count=8)})
            assert eight.status_code==202,eight.text
            inputs=db.get(Job,eight.json()['id']).input_json
            assert inputs['params']['shg_downsample']==32 and inputs['streaming_plan']['partition_count']==8
            slide.width0=768;slide.height0=768;db.commit()
            response=client.post(endpoint,json={**body,'params':{'whole_slide_streaming':True}})
            assert response.status_code==202 and db.get(Job,response.json()['id']).input_json['streaming_plan']['output_pixels']==768*768
            assert client.get(f'/projects/{project.id}/kinds').json()['items'][0] is not None


def test_scaled_admission_and_level_selection(tmp_path):
    from app.services.analysis.streaming_stain import ScaledReader
    for kind,whole in [('virtual_her2', True), ('virtual_shg', False)]:
        with pytest.raises(AppError):
            queue.shg_scale(kind,whole,{'shg_downsample':2})
    plans=[queue.plan('virtual_shg',87647,74788,shg_downsample=n) for n in [1,2,4,32]]
    assert [p['chunks'] for p in plans]==[1628,418,110,4]
    assert plans[0]['estimated_disk_bytes']==37699595601
    assert [p['estimated_disk_bytes'] < 29.1*2**30 for p in plans]==[False,True,True,True]
    ctx=AnalysisContext('test','slide',tmp_path,87647,74788,17,None,None,tmp_path)
    class Pyramid:
        level_dimensions=[(87647,74788),(43824,37394),(21912,18697)]
        def level_downsample(self,level):return 2**level
        def read_region(self,x,y,w,h,level):
            assert (x,y,w,h,level)==(87640,74780,7,8,2)
            return np.ones((2,2,3),dtype=np.uint8)
    reader=ScaledReader(Pyramid(),4,ctx)
    assert reader.read_region(21910,18695,2,2,0).shape==(2,2,3)
    class Rounded(Pyramid):
        backend='openslide'
        level_dimensions=[(87647,74788),(21911,18697),(5477,4674),(2738,2337)]
        def level_downsample(self,level):return 87647/self.level_dimensions[level][0]
        def read_region(self,x,y,w,h,level):
            assert x+w<=87647 and y+h<=74788
            if level==3:
                assert (x,y,w,h)==(2737*32,2336*32,32,32)
                return np.full((1,1,3),15,dtype=np.uint8)
            assert level==0 and (x==2738*32 or y==2337*32)
            return np.full((h,w,3),76,dtype=np.uint8)
    rounded=ScaledReader(Rounded(),32,ctx)
    assert rounded.level==3
    np.testing.assert_array_equal(rounded.read_region(2737,2336,2,2,0)[...,0],[[15,76],[76,76]])
    ctx.is_cancelled=lambda:True
    with pytest.raises(RuntimeError,match='CANCELLED'):
        reader.read_region(21910,18695,2,2,0)


@pytest.mark.parametrize("real",[False,True])
def test_scaled_shg_tiff_matches_reduced_input(tmp_path,monkeypatch,real):
    from app.services.analysis import shg
    from app.services.scoped_results import _saved_stain_histogram
    settings=stream.get_settings()
    monkeypatch.setattr(settings,'wsi_streaming_disk_reserve_bytes',0)
    weights=os.environ.get('LAMINA_TEST_SHG_WEIGHTS')
    if real and not weights:pytest.skip('Supply the verified SHG checkpoint')
    width,height=(1031,535) if real else (4501,521)
    rgb=np.random.default_rng(4).integers(0,256,(height,width,3),dtype=np.uint8)
    path=tmp_path/'input.tiff'
    tifffile.imwrite(path,rgb,photometric='rgb')
    reduced=np.asarray(Image.fromarray(rgb).reduce(2))
    if real:
        import torch
        torch.set_num_threads(1)
        monkeypatch.setattr(settings,'research_models_enabled',True)
        monkeypatch.setattr(settings,'shg_weights_path',weights)
        expected=shg.predict(shg.load_generator(weights,'cpu'),reduced)
    else:
        monkeypatch.setattr(shg,'available',lambda:True)
        monkeypatch.setattr(shg,'load_generator',lambda *args:object())
        def predict(model,image,*args,extent):
            return image[:extent[0],:extent[1],0].astype(np.float32)/255
        monkeypatch.setattr(shg,'predict',predict)
        expected=reduced[...,0].astype(np.float32)/255
    for attempt in (0,1):
        out=tmp_path/str(attempt)
        out.mkdir()
        ctx=AnalysisContext('test','slide',path,width,height,13,None,None,out,
                            params={'shg_downsample':2,'partition_count':3,'_whole_slide_streaming':True})
        result=shg.run(ctx)
        s=result.summary
        spec=s['streaming']
        assert spec['reused_chunks']==attempt*spec['chunks']
        assert result.overlay['downsample']==2 and s['partition_count']==3
        assert s['region']==dict(x=0,y=0,width=width,height=height)
        assert s['output_pixels']==s['intensity_sampled_pixels']==expected.size
        hist,metadata=_saved_stain_histogram(s,result.overlay,ctx)
        assert hist.sum()==expected.size and metadata['downsample']==2
        np.testing.assert_allclose(tifffile.imread(out/spec['raw_file']),expected,atol=2e-6)


@pytest.mark.parametrize('count',[1,3,7,8,13])
def test_shg_single_forward_per_selected_image(tmp_path, monkeypatch, count):
    torch = pytest.importorskip('torch')
    from app.services.analysis import shg
    from app.services.jobview import progress_fields
    torch.set_num_threads(1)
    calls=[]
    class Identity(torch.nn.Module):
        def forward(self,x):
            calls.append(tuple(x.shape))
            assert x.shape[:2]==(1,3) and all(n%64==0 and n<=2048 for n in x.shape[2:])
            return x[:,:1]
    monkeypatch.setattr(shg,'available',lambda:True)
    monkeypatch.setattr(shg,'load_generator',lambda *args:Identity())
    monkeypatch.setattr(shg,'predict',lambda *args,**kwargs:pytest.fail('unexpected nested sliding window'))
    monkeypatch.setattr(stream.get_settings(),'wsi_streaming_disk_reserve_bytes',0)
    width,height=2741,2339
    source=tmp_path/'source.tiff'
    rgb=np.random.default_rng(42).integers(0,256,(height,width,3),dtype=np.uint8)
    tifffile.imwrite(source,rgb,photometric='rgb')
    plan=queue.direct_shg_plan(width,height,count)
    ds=plan['downsample']
    expected=np.asarray(Image.fromarray(rgb).reduce(ds))[...,0].astype(np.float32)/255
    params=dict(shg_direct=True,partition_count=count,shg_downsample=ds,_whole_slide_streaming=True)
    for attempt in [1,2]:
        out=tmp_path/str(attempt)
        out.mkdir()
        events=[]
        ctx=AnalysisContext('direct','slide',source,width,height,12,None,None,out,params=params,
                            progress=lambda phase,n,total:events.append((phase,n,total)))
        result=shg.run(ctx)
        summary=result.summary
        trace=json.loads((out/'partitions.json').read_text())
        assert len(calls)==len(trace)==summary['model']['model_inputs']==count
        assert summary['model']['forward_calls']==(count if attempt==1 else 0)
        assert [e[1:] for e in events if e[0]=='compute']==[(i,count) for i in range(count+1)]
        assert sum((r-l)*(b-t) for l,t,r,b in (row['source_xyxy'] for row in trace))==width*height
        raw=tifffile.imread(out/summary['streaming']['raw_file'])
        assert np.array_equal(raw,expected)
    job=SimpleNamespace(kind='virtual_shg',phase='compute',state='running',done_units=count-1,total_units=count,
                        input_json=dict(params=params,streaming_plan=plan))
    assert progress_fields(job)['done_units']==count-1 and progress_fields(job)['total_units']==count


def test_direct_shg_cancels_before_next_model_call(tmp_path,monkeypatch):
    from app.services.analysis import shg_direct
    calls=[]
    def predict(model,image,device):
        calls.append(image.shape)
        return np.zeros(image.shape[:2],dtype=np.float32),[128,128]
    monkeypatch.setattr(shg_direct,'predict_one',predict)
    reader=SimpleNamespace(read_region=lambda x,y,w,h,level:np.zeros((h,w,3),np.uint8))
    ctx=AnalysisContext('cancel','slide',tmp_path,1200,1200,11,None,None,tmp_path,
                        is_cancelled=lambda:bool(calls))
    plan=queue.direct_shg_plan(1200,1200,8)
    with shg_direct.DirectInputs(ctx,plan,reader,None) as inputs:
        with pytest.raises(RuntimeError, match='CANCELLED'):
            inputs.predict(0)
    assert len(calls)==1 and not list(tmp_path.iterdir())


def test_bigtiff_and_every_pyramid_tile_preserve_odd_native_edges(tmp_path):
    width,height,step=2053,271,256
    raw=(np.arange(width*height,dtype=np.float32).reshape(height,width)%1000)/1000
    cache=tmp_path/'cache';cache.mkdir();ctx=AnalysisContext('j','s',tmp_path/'unused',width,height,12,None,None,tmp_path)
    path=write_inline(cache,ctx,raw,'virtual_shg',step)
    with tifffile.TiffFile(path) as tiff:
        assert tiff.is_bigtiff and np.array_equal(tiff.asarray(),raw)
    overlay,stats=stream.build_pyramid(tmp_path,path,width,height,'virtual_shg',ctx)
    assert stats['intensity_sampled_pixels']==width*height and sum(stats['intensity_histogram']['counts'])==width*height
    from app.services.analysis.shg import display_image
    reconstructed=Image.new('RGB',(width,height))
    for y in range(0,height,254):
        for x in range(0,width,254):
            with Image.open(tmp_path/'overlay'/str(overlay['max_level'])/f'{x//254}_{y//254}.png') as image:reconstructed.paste(image,(x,y))
    assert np.array_equal(reconstructed,display_image(raw))
    assert (tmp_path/'overlay'/'0'/'0_0.png').is_file()


def test_download_grant_is_job_scoped_expires_and_requires_complete_result(tmp_path):
    expires=int(time.time())+60;grant=signature('p','j','u',expires)
    verify('p','j','u',expires,grant)
    for job,expiry in [('another',expires),('j',0)]:
        with pytest.raises(AppError):verify('p',job,'u',expiry,grant)
    job=SimpleNamespace(state='running',artifact_dir=str(tmp_path),result_json={'streaming':{'raw_file':'virtual-her2.tiff'}})
    with pytest.raises(AppError):prediction_path(job)
    job.state='succeeded';(tmp_path/'virtual-her2.tiff').write_bytes(b'engineering')
    assert prediction_path(job).name=='virtual-her2.tiff'
    job.result_json['streaming']['raw_file']='../../secret'
    with pytest.raises(AppError):prediction_path(job)


@pytest.mark.parametrize('kind,weights_env,image_env',[
    ('virtual_shg','LAMINA_TEST_SHG_WEIGHTS','LAMINA_TEST_SHG_IMAGE'),
    ('virtual_her2','LAMINA_TEST_HER2_WEIGHTS','LAMINA_TEST_HER2_IMAGE')])
def test_real_checkpoint_streamed_coverage_matches_original_inference(tmp_path,monkeypatch,kind,weights_env,image_env):
    weights=os.environ.get(weights_env);source=os.environ.get(image_env)
    if not weights or not source:pytest.skip('Explicit real weights and H&E research image required')
    import torch
    torch.set_num_threads(2)
    from app.core.config import get_settings
    from app.services.analysis import shg,virtual_stain
    from app.services.slide_io import get_reader
    settings=get_settings();provider=shg if kind=='virtual_shg' else virtual_stain
    monkeypatch.setattr(settings,'research_models_enabled',True)
    monkeypatch.setattr(settings,'shg_weights_path' if kind=='virtual_shg' else 'her2_weights_path',weights)
    monkeypatch.setattr(settings,'wsi_streaming_disk_reserve_bytes',0)
    # A real author image crop, unchanged at native scale. Small chunks exercise seams.
    rgb=np.asarray(Image.open(source).convert('RGB'))[:271,:513]
    image_path=tmp_path/'he.tiff';tifffile.imwrite(image_path,rgb,photometric='rgb')
    model=provider.load_generator(weights,'cpu')
    reference=shg.predict(model,rgb) if kind=='virtual_shg' else provider.predict(model,rgb,'cpu')
    root=tmp_path/'attempt-1';root.mkdir()
    original_plan=queue.plan
    def small_plan(k,w,h):
        p=original_plan(k,w,h)
        if k=='virtual_shg':p.update(chunk_size=256,chunks=((w+255)//256)*((h+255)//256))
        return p
    monkeypatch.setattr(stream,'plan',small_plan)
    ctx=AnalysisContext('real','author-he',image_path,rgb.shape[1],rgb.shape[0],10,None,None,root)
    result=stream.run(ctx,kind)
    output=tifffile.imread(root/result.summary['streaming']['raw_file'])
    assert output.shape==reference.shape and np.allclose(output,reference,atol=2e-6)
    assert result.summary['streaming']['coverage']==1 and result.summary['intensity_sampled_pixels']==rgb.shape[0]*rgb.shape[1]
    assert result.summary['model']['weights_sha256']==provider.WEIGHTS_SHA256
    if kind=='virtual_shg':assert result.summary['streaming']['completed_chunks']>1
    # Repeated attempts reuse only SHA-verified chunks; damaged chunks recompute.
    ctx.artifact_dir=tmp_path/'attempt-2';ctx.artifact_dir.mkdir()
    second=stream.run(ctx,kind)
    assert second.summary['streaming']['reused_chunks']==second.summary['streaming']['completed_chunks']
    # Reproduce an interrupted, unpublished attempt with a damaged last block.
    assert (ctx.artifact_dir/result.summary['streaming']['raw_file']).samefile(root/result.summary['streaming']['raw_file'])
    for directory in (root,ctx.artifact_dir):
        (directory/result.summary['streaming']['raw_file']).unlink()
    with next((tmp_path/'stream-cache').rglob('prediction.part')).open('r+b') as fp:
        fp.truncate(fp.seek(0,2)-1)
    ctx.artifact_dir=tmp_path/'attempt-3';ctx.artifact_dir.mkdir()
    third=stream.run(ctx,kind)
    assert third.summary['streaming']['reused_chunks']==third.summary['streaming']['completed_chunks']-1
    ctx.artifact_dir=tmp_path/'custom';ctx.artifact_dir.mkdir()
    ctx.params['partition_count']=3
    custom=stream.run(ctx,kind).summary
    assert custom['partition_count']==3 and custom['streaming']['reused_chunks']==0
    assert custom['intensity_sampled_pixels']==rgb.shape[0]*rgb.shape[1]
    raw=tifffile.imread(ctx.artifact_dir/custom['streaming']['raw_file'])
    assert raw.shape==reference.shape and np.isfinite(raw).all() and raw.max()>raw.min()
    # SHG keeps global windows. HER2's context can differ across partition boundaries.
    if kind=='virtual_shg':
        np.testing.assert_allclose(raw,reference,atol=2e-6)
    rebuilt = tifffile.imread(ctx.artifact_dir/third.summary['streaming']['raw_file'])
    assert np.allclose(rebuilt,reference,atol=2e-6)
    ctx.is_cancelled=lambda:True
    with pytest.raises(RuntimeError,match='CANCELLED'):stream.run(ctx,kind)


@pytest.mark.parametrize('damage',['partial_index','truncated_tile','bad_hash'])
def test_unpublished_checkpoint_repairs_suffix_and_protects_link(tmp_path,damage):
    step = 32
    plan = dict(queue.plan('virtual_shg',64,32),chunk_size=step,chunks=2)
    raw = np.random.default_rng(53).random((32,64),dtype=np.float32)
    blocks = [stream.encode_chunk(tile,step) for tile in np.hsplit(raw,2)]
    ctx = AnalysisContext('j','s',tmp_path/'unused',64,32,6,None,None,tmp_path)
    part = tmp_path/'prediction.part'
    journal = tmp_path/'tiles.idx'
    decode = lambda block: stream.decode_chunk(block,'virtual_shg',step,step,step)
    with stream.checkpoint(tmp_path,plan) as store:
        for block in blocks:
            store.append(block)
        ctx.is_cancelled = lambda: True
        with pytest.raises(RuntimeError,match='CANCELLED'):
            store.seal(ctx)
    ctx.is_cancelled = None
    if damage=='partial_index':
        journal.write_bytes(journal.read_bytes()[:-7])
    elif damage=='truncated_tile':
        part.write_bytes(part.read_bytes()[:-3])
    else:
        journal.write_bytes(journal.read_bytes()[:-1]+bytes([journal.read_bytes()[-1]^1]))
    with stream.checkpoint(tmp_path,plan) as store:
        assert np.array_equal(store.restore(decode),raw[:,:32])
        assert store.restore(decode) is None
        store.append(blocks[1])
        store.seal(ctx)
    published = tmp_path/'published.tiff'
    published.hardlink_to(part)
    assert np.array_equal(tifffile.imread(published),raw)
    before = published.read_bytes()
    journal.write_bytes(bytes(journal.stat().st_size))
    with stream.checkpoint(tmp_path,plan) as store:
        with pytest.raises(RuntimeError,match='已链接'):
            store.restore(decode)
    assert published.read_bytes()==before
