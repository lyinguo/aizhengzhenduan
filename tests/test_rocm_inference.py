"""Offline acceptance in a disposable ROCm container with an empty SQLite database."""
import os
import pytest


@pytest.mark.skipif(not os.getenv("TEST_GPU_PATCH"),reason="requires a public 512px RGB TIFF and local GPU weights")
def test_offline_gpu_api_worker():
    import numpy as np
    import torch,tifffile
    from pathlib import Path
    from sqlalchemy import select
    from app.worker import WorkerLoop
    from app.core.db import SessionLocal, Base, engine
    from app.models.entities import Job,Slide,MLModel,ModelVersion,Deployment,User,Project,Membership
    from app.services.analysis_devices import gpu_routes
    from app.services.analysis import shg
    from app.core.config import get_settings
    from app.services.inference import load_bundle
    from app.routers import jobs
    from app.core.deps import get_current_user
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.core.errors import install_error_handlers
    from app.core.db import get_db
    from app.services.model_catalog import sync_catalog
    settings=get_settings()
    assert engine.dialect.name=="sqlite"
    from sqlalchemy import inspect
    assert not inspect(engine).get_table_names()
    raw=tifffile.imread(os.environ["TEST_GPU_PATCH"])
    coop = os.getenv("TEST_GPU_COOP") == "1"
    direct = int(os.getenv("TEST_DIRECT_COUNT", "0"))
    if direct:
        from app.services.runtime_registry import sync_runtime_registry
    if not coop and not direct:
        assert raw.shape==(512,512,3)
    assert raw.ndim == 3 and raw.shape[2] == 3 and raw.dtype==np.uint8

    Base.metadata.create_all(engine)
    path="/data/models/presets/tissue_semantic/pretrained/model.pth"
    info=torch.load(path,map_location='cpu',weights_only=True)
    app=FastAPI()
    install_error_handlers(app)
    app.include_router(jobs.router)
    tasks=os.environ["TEST_GPU_TASKS"].split(",")
    stream=os.getenv("TEST_GPU_STREAM")=="1"
    with SessionLocal() as db:
     m=MLModel(name='Test CPU preset',key='tissue-classifier',task='classification',license='BSD-3-Clause')
     u=User(username="qa",password_hash="unused")
     project=Project(name='gpu QA')
     db.add_all([m,project,u]);db.flush()
     s=Slide(project_id=project.id,name="public",state="ready",width0=raw.shape[1],height0=raw.shape[0],source_path=os.environ['TEST_GPU_PATCH'])
     v=ModelVersion(model_id=m.id,version="seed-1.0",source="trained",weights_path=path,params_json=dict(labels=info['labels'],arch='resnet18',input_size=224,patch_size_level0=64))
     db.add_all([s,v,Membership(project_id=project.id,user_id=u.id,role='researcher')]);db.flush()
     db.add(Deployment(name="base",device="cpu",endpoint="cpu",state="healthy",model_version_id=v.id))
     if direct: sync_runtime_registry(db)
     sync_catalog(db)
     db.commit()
     loop=WorkerLoop('gpu-qa','cuda',tasks,mixed_scopes=True)
     loop.register(db)
     print('routes',gpu_routes(db))
     app.dependency_overrides[get_current_user]=lambda:u
     app.dependency_overrides[get_db]=lambda:db
     client=TestClient(app)
     if coop:
      import time
      Path("/qa/owner").touch()
      for _ in range(180):
       if Path("/qa/peer").exists():break
       time.sleep(.5)
      assert Path("/qa/peer").exists()
     if "tissue_semantic" in tasks and not direct:
      samples=[raw[y:y+64,x:x+64] for y in range(0,512,64) for x in range(0,512,64)]
      a=load_bundle(v,'cpu')[0].predict_proba(samples,64)
      b=load_bundle(v,'cuda')[0].predict_proba(samples,64)
      print('semantic delta',abs(a-b).max())
      assert np.allclose(a,b,atol=1e-4)
      # Multiple GPU batches and an incomplete final batch must stay in order.
      multi=load_bundle(v,'cuda')[0].predict_proba(samples + samples[:7],32)
      assert np.allclose(multi,np.concatenate((b,b[:7])),atol=1e-4)
     if 'virtual_shg' in tasks and stream and not direct:
      a=shg.predict(shg.load_generator(settings.shg_weights_path,'cpu'),raw,'cpu')
      b=shg.predict(shg.load_generator(settings.shg_weights_path,'cuda'),raw,'cuda')
      print('SHG delta',abs(a-b).max())
      assert np.allclose(a,b,atol=1e-4)
     for kind in tasks:
      loop.heartbeat(db)
      scope={'type':'whole_slide'} if coop or stream or kind in ['tissue_semantic','tumor_heatmap','patch_index'] else dict(type='rect',geometry=dict(min_x=0,min_y=0,max_x=384,max_y=384))
      res=client.post(f"/projects/{project.id}/slides/{s.id}/jobs",json={"kind":kind,"scope":scope,"device":"cpu","params":({"partition_count":direct} if direct else {"whole_slide_streaming":stream, "patch_size":16 if coop else 128})})
      assert res.status_code==202,(kind,res.status_code,res.text[:400])
      key=res.json()['id']
      db.expire_all()
      j=db.get(Job,key)
      assert j.requested_device=='cuda',(kind,j.requested_device)
      db.commit()
      import time
      assert WorkerLoop("cpu-probe","cpu",tasks,streaming_only=stream).claim_job(db) is None
      for _ in range(20):
       claimed=loop.claim_job(db)
       if claimed:
        break
       time.sleep(1)
      assert claimed and claimed.id==key
      assert db.get(Job,key).actual_device_json["backend"]=="rocm"
      db.commit()
      if direct:
       from app.services.analysis.base import AnalysisContext
       from app.services.jobview import progress_fields
       from unittest.mock import patch
       assert progress_fields(j)['total_units']==direct
       calls,progress=[],[]
       def count_forward(module, inputs):
        if type(module).__name__ in ('ResNet', 'SHGGenerator', 'Attention_UnetGenerator'):
         calls.append(tuple(inputs[0].shape))
       def report(ctx,phase,done,total):
        if phase=='compute':
         progress.append((done,total))
        if ctx.progress:
         ctx.progress(phase,done,total)
       with torch.nn.modules.module.register_module_forward_pre_hook(count_forward), patch.object(AnalysisContext,'report',report):
        loop.run_job(key)
      else:
       loop.run_job(key)
      db.expire_all()
      j=db.get(Job,key)
      print(kind,j.state,j.actual_device_json,j.error_message)
      assert j.state=='succeeded' and j.actual_device_json['backend']=='rocm'
      assert (Path(j.artifact_dir)/'summary.json').is_file()
      if kind != 'patch_index':
       assert (Path(j.artifact_dir)/'manifest.json').is_file()
      if direct:
       summary=j.result_json
       print('direct',kind,calls,progress,summary.get('region'),summary['model'].get('forward_calls'),flush=True)
       assert summary['partition_count']==summary['model']['forward_calls']==summary['model']['model_inputs']==direct
       if kind!='nuclei_segmentation':
        assert len(calls)==direct and all(row[0]==1 for row in calls)
       else:
        assert summary['tiling']['completed_chunks']==direct
       assert progress[0]==(0,direct) and progress[-1]==(direct,direct)
       assert all(n==direct for _,n in progress)
       assert progress_fields(j)['done_units']==progress_fields(j)['total_units']==direct
       assert summary['region']==dict(x=0,y=0,width=s.width0,height=s.height0)
       assert j.model_version_id, "Missing version for " + kind
       assert client.post(f"/projects/{project.id}/slides/{s.id}/jobs",json={
         "kind":kind,"scope":scope,"reuse_existing":True,"params":{"partition_count":direct}
       }).json()['id']==key
       continue
      if coop:
       blocks=j.result_json['gpu_blocks']
       print('verified parallel blocks',kind,blocks)
       assert len(blocks)>=2 and all(n>0 for n in blocks.values())
       if kind=='nuclei_segmentation':
        assert sum(blocks.values())==j.result_json['tiling']['chunks']
        from app.services.jobview import read_vector
        from app.services.analysis.tiled_nuclei import instances
        cells=list(instances(j, read_vector(j)))
        assert len(cells)==j.result_json['total_nuclei']==sum(r['count'] for r in j.result_json['counts'])
        assert len({x['id'] for x in cells})==len(cells)
        reply=client.get(f"/projects/{project.id}/jobs/{key}/vector?box=0,0,512,512")
        assert reply.status_code==200
        visible=reply.json()
        assert visible['tiled'] and not visible['sampled']
        assert len(visible['instances'])==sum(x['centroid'][0]<512 and x['centroid'][1]<512 for x in cells)
      if kind=='nuclei_segmentation':
       assert '@cuda' in j.algorithm_version
       print('verified nuclei',j.result_json['total_nuclei'])
      if stream and kind=='virtual_shg':
       from app.services.analysis.streaming_stain import run
       from app.services.analysis.base import AnalysisContext
       work=Path(j.artifact_dir).parent/'second';work.mkdir()
       result=run(AnalysisContext(key,s.id,Path(s.source_path),512,512,9,None,None,work,device='cuda'),kind)
       assert result.summary['streaming']['reused_chunks']==1
       print("SHG checkpoint reuse passed")
