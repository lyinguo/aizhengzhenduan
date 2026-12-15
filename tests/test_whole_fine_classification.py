"""Separate engineering coverage/queue tests from real-weight inference checks."""
import os
from pathlib import Path
import numpy as np
from PIL import Image
import pytest
import tifffile
from app.core.config import get_settings
from app.services.analysis import fine_tissue as fine
from app.services.analysis.base import AnalysisContext
from app.services import wsi_streaming


def engineering_context(tmp_path,monkeypatch):
    settings=get_settings()
    monkeypatch.setattr(settings,'fine_tissue_max_pixels',128)
    monkeypatch.setattr(settings,'wsi_streaming_disk_reserve_bytes',0)
    monkeypatch.setattr(fine,'available',lambda:True)
    monkeypatch.setattr(fine,'load_model',lambda *args:None)
    source=tmp_path/'source-identity';source.write_bytes(b'Engineering fixture, no image or model claim')
    width,height=2049,599
    reads=[];coverage=np.zeros((height,width),np.uint8)
    class Reader:
        def read_region(self,x,y,w,h,level):
            assert level==0 and w*h<=4096**2
            reads.append((x,y,w,h));coverage[y:y+h,x:x+w]+=1
            values=(((np.arange(x,x+w)[None,:]//224)+3*(np.arange(y,y+h)[:,None]//224))%9*20).astype(np.uint8)
            return np.repeat(values[...,None],3,axis=2)
    class Classifier:
        calls=0
        def predict_proba(self,images):
            self.calls+=1
            indices=[int(np.asarray(im)[0,0,0])//20 for im in images]
            return np.eye(9,dtype=np.float32)[indices]
    bundle=Classifier();monkeypatch.setattr(fine,'get_reader',lambda _:Reader())
    artifact=tmp_path/'attempt-1';artifact.mkdir()
    ctx=AnalysisContext('engineering','engineering',source,width,height,12,.5,.5,artifact,
        params={'_whole_slide_streaming':True,'_classifier':bundle,'_model_info':{'version':'engineering','weights_sha256':'f'*64}})
    return ctx,bundle,coverage,reads


def test_native_whole_grid_covers_every_pixel_and_reuses_verified_chunks(tmp_path,monkeypatch):
    ctx,bundle,coverage,reads=engineering_context(tmp_path,monkeypatch)
    result=fine.run(ctx);summary=result.summary
    assert np.all(coverage==1) and len(reads)==2
    assert summary['scope']=={'type':'whole_slide'} and summary['region']=={'x':0,'y':0,'width':2049,'height':599}
    assert summary['grid']=={'width':10,'height':3} and summary['valid_cells']==30
    assert summary['analyzed_source_pixels']==2049*599 and summary['tiling']['coverage_fraction']==1
    assert summary['tiling']['skipped_background_patches']==0
    labels=np.asarray(Image.open(ctx.artifact_dir/'fine-tissue-labels.png'))
    assert np.array_equal(labels,(np.arange(10)[None,:]+3*np.arange(3)[:,None])%9+1)
    assert sum(x['cells'] for x in summary['distribution'])==30
    assert result.overlay['width']==10 and result.overlay['downsample']==224
    calls=bundle.calls;ctx.artifact_dir=tmp_path/'attempt-2';ctx.artifact_dir.mkdir()
    second=fine.run(ctx);assert bundle.calls==calls and second.summary['tiling']['reused_blocks']==2
    next((tmp_path/'fine-cache').rglob('*.npz')).write_bytes(b'corrupted checkpoint')
    ctx.artifact_dir=tmp_path/'attempt-3';ctx.artifact_dir.mkdir()
    third=fine.run(ctx);assert bundle.calls==calls+1 and third.summary['tiling']['reused_blocks']==1
    ctx.artifact_dir=tmp_path/'attempt-4';ctx.artifact_dir.mkdir();ctx.is_cancelled=lambda:True
    with pytest.raises(RuntimeError,match='CANCELLED'):fine.run(ctx)
    assert not (ctx.artifact_dir/'manifest.json').exists()


def test_custom_partitions_preserve_cells_and_separate_checkpoints(tmp_path,monkeypatch):
    ctx,_,coverage,_=engineering_context(tmp_path,monkeypatch)
    for attempt,count,reuse in [(1,13,0),(2,13,13),(3,5,0)]:
        if attempt>1:
            ctx.artifact_dir=tmp_path/f'attempt-{attempt}'
            ctx.artifact_dir.mkdir()
        coverage.fill(0)
        ctx.params['partition_count']=count
        summary=fine.run(ctx).summary
        assert summary['partition_count']==count
        assert summary['tiling']['reused_blocks']==reuse
        assert np.all(coverage==(0 if reuse else 1))
        labels=np.asarray(Image.open(ctx.artifact_dir/'fine-tissue-labels.png'))
        assert np.array_equal(labels,(np.arange(10)[None,:]+3*np.arange(3)[:,None])%9+1)


def test_roi_still_optional_and_keeps_its_own_size_limit(tmp_path,monkeypatch):
    ctx,*_=engineering_context(tmp_path,monkeypatch);ctx.params['_whole_slide_streaming']=False
    with pytest.raises(RuntimeError,match='区域过大'):fine.run(ctx)
    ctx.roi={'type':'rectangle','geometry':{'min_x':10,'min_y':20,'max_x':22,'max_y':29}}
    result=fine.run(ctx)
    assert result.summary['analyzed_source_pixels']==108 and not result.summary['tiling']['whole_slide']


@pytest.mark.parametrize('invalid',['shape','nan','zero'])
def test_invalid_model_responses_never_publish_whole_results(tmp_path,monkeypatch,invalid):
    ctx,bundle,*_=engineering_context(tmp_path,monkeypatch)
    def broken(images):
        return np.zeros((len(images),8 if invalid=='shape' else 9),np.float32)+(np.nan if invalid=='nan' else 0)
    bundle.predict_proba=broken
    with pytest.raises(RuntimeError,match='无效概率'):fine.run(ctx)
    assert not (ctx.artifact_dir/'manifest.json').exists()


def test_default_api_whole_fine_uses_its_own_queue_without_roi(tmp_path,monkeypatch):
    pytest.importorskip('torch')
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from sqlalchemy.pool import StaticPool
    from app.core.db import Base,get_db
    from app.core.deps import get_current_user
    from app.core.errors import AppError,install_error_handlers
    from app.models.entities import Job,Slide,Project,User,Worker,utcnow
    from app.routers import jobs
    from app.worker import WorkerLoop
    from types import SimpleNamespace
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool);Base.metadata.create_all(engine)
    settings=jobs.settings
    monkeypatch.setattr(settings,'wsi_streaming_enabled',True);monkeypatch.setattr(settings,'data_root',tmp_path)
    settings.results_path.mkdir(parents=True)
    monkeypatch.setattr(fine,'available',lambda:True)
    monkeypatch.setattr(wsi_streaming.shutil,'disk_usage',lambda _:SimpleNamespace(free=200*1024**3))
    with Session(engine) as db:
        project=Project(name='Engineering');user=User(username='engineering',password_hash='unused',is_superuser=True)
        db.add_all([project,user]);db.flush()
        slide=Slide(project_id=project.id,name='native-shape',width0=95615,height0=74462,mpp_x=.2527,mpp_y=.2527,state='ready');db.add(slide);db.commit()
        app=FastAPI();install_error_handlers(app);app.include_router(jobs.router)
        app.dependency_overrides[get_db]=lambda:db;app.dependency_overrides[get_current_user]=lambda:user
        with TestClient(app) as client:
            endpoint=f'/projects/{project.id}/slides/{slide.id}/jobs'
            db.add(Worker(name='fine-wsi',kind='analysis',device='cpu',state='ready',last_heartbeat_at=utcnow(),capabilities_json={'streaming_only':True,'kinds':['fine_tissue']}));db.commit()
            response=client.post(endpoint,json={'kind':'fine_tissue'});assert response.status_code==202
            job=db.get(Job,response.json()['id']);plan=job.input_json['streaming_plan']
            assert job.input_json['roi'] is None and job.input_json['scope']=={'type':'whole_slide'}
            assert plan['patch_size']==443 and plan['total_patches']==36504 and plan['chunks']==594
            assert plan['source_level']==0 and not plan['skips_background']
            kinds=client.get(f'/projects/{project.id}/kinds').json()['items'];assert next(x for x in kinds if x['kind']=='fine_tissue')['supports_whole_slide_streaming']
            assert WorkerLoop('normal','cpu').claim_job(db) is None
            assert WorkerLoop('stains','cpu',kinds=['virtual_shg','virtual_her2'],streaming_only=True).claim_job(db) is None
            assert WorkerLoop('fine','cpu',kinds=['fine_tissue'],streaming_only=True).claim_job(db) is None
            assert job.requested_device=='cuda'
            monkeypatch.setattr('app.services.analysis_devices.gpu_ready',lambda:True)
            assert WorkerLoop('gpu','cuda',mixed_scopes=True).claim_job(db).id==job.id
            monkeypatch.setattr(settings,'fine_tissue_max_grid_cells',100)
            with pytest.raises(AppError) as error:wsi_streaming.preflight(db,settings,'fine_tissue',95615,74462,patch_size=443)
            assert error.value.code=='WSI_GRID_CAPACITY'


def test_real_checkpoint_native_blocks_match_individual_patch_inference(tmp_path,monkeypatch):
    path=os.environ.get('LAMINA_TEST_FINE_WEIGHTS');data_path=os.environ.get('LAMINA_TEST_FINE_DATA')
    if not path or not data_path:pytest.skip('Real PathMNIST checkpoint and public samples required')
    import torch
    torch.set_num_threads(2)
    with np.load(data_path) as data:images=data['images'][:30]
    # Assembled public colorectal patches test seams/preprocessing; this is not a WSI accuracy test.
    canvas=Image.new('RGB',(2240,672))
    for i in range(30):canvas.paste(Image.fromarray(images[i%len(images)]).resize((224,224),Image.Resampling.NEAREST),(i%10*224,i//10*224))
    rgb=np.asarray(canvas)[:-9,:-17];source=tmp_path/'public-patch-mosaic.tiff';tifffile.imwrite(source,rgb,photometric='rgb')
    model=fine.load_model(path,'cpu');patches=[Image.fromarray(rgb[y:y+224,x:x+224]) for y in range(0,rgb.shape[0],224) for x in range(0,rgb.shape[1],224)]
    reference=fine.predict(model,patches)
    settings=get_settings();monkeypatch.setattr(settings,'research_models_enabled',True);monkeypatch.setattr(settings,'fine_tissue_weights_path',path);monkeypatch.setattr(settings,'fine_tissue_max_pixels',128);monkeypatch.setattr(settings,'wsi_streaming_disk_reserve_bytes',0)
    artifact=tmp_path/'attempt';artifact.mkdir();ctx=AnalysisContext('real','mosaic',source,rgb.shape[1],rgb.shape[0],12,.5,.5,artifact,params={'_whole_slide_streaming':True})
    result=fine.run(ctx)
    assert result.summary['tiling']['completed_blocks']==2 and result.summary['analyzed_source_pixels']==rgb.shape[0]*rgb.shape[1]
    labels=np.asarray(Image.open(artifact/'fine-tissue-labels.png')).ravel();confidence=np.load(artifact/'fine-tissue-confidence.npy')
    assert np.array_equal(labels,reference.argmax(1)+1) and np.allclose(confidence.ravel(),reference.max(1),atol=1e-5)
    assert result.summary['model']['weights_sha256']==fine.WEIGHTS_SHA256
    ctx.params['partition_count']=13
    ctx.artifact_dir=tmp_path/'custom';ctx.artifact_dir.mkdir()
    custom=fine.run(ctx)
    assert custom.summary['partition_count']==13 and custom.summary['tiling']['reused_blocks']==0
    actual=np.asarray(Image.open(ctx.artifact_dir/'fine-tissue-labels.png')).ravel()
    scores=np.load(ctx.artifact_dir/'fine-tissue-confidence.npy')
    np.testing.assert_array_equal(actual,labels)
    np.testing.assert_allclose(scores,confidence,atol=1e-5)
