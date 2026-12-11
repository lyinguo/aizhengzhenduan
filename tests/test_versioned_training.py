from pathlib import Path
from types import SimpleNamespace
import numpy as np
from PIL import Image
import torch
from sqlalchemy import create_engine,select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from app.core.db import Base
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import Dataset,DatasetItem,MLModel,TrainingRun,ModelVersion
from app.models.lifecycle import DatasetProfile,ModelProfile,DatasetRevision
from app.services.dataset_versions import make_revision
from app.services import lifecycle_training as service
from app.routers import lifecycle_training as routes

def setup(tmp_path,monkeypatch):
    monkeypatch.setattr(get_settings(),'data_root',tmp_path)
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool);Base.metadata.create_all(engine)
    sessions=sessionmaker(bind=engine,expire_on_commit=False);monkeypatch.setattr(service,'SessionLocal',sessions)
    with sessions() as db:
        data=Dataset(name='synthetic engineering test',task_type='classification',state='ready');model=MLModel(key='test-resnet',name='real ResNet18',task='classification');db.add_all([data,model]);db.flush()
        db.add(DatasetProfile(dataset_id=data.id,kind='tissue_semantic',label_schema=['a','b'],source_info={'source':'synthetic engineering fixtures','license':'synthetic','synthetic':True}))
        db.add(ModelProfile(model_id=model.id,kind='tissue_semantic',adapter='resnet18',contract={'input_size':32,'normalization':'imagenet','labels':['a','b']}));db.flush()
        for i in range(12):
            p=tmp_path/f'{i}.png';Image.fromarray(np.random.default_rng(i).integers(0,255,(32,32,3),dtype=np.uint8)).save(p)
            db.add(DatasetItem(dataset_id=data.id,label=['a','b'][i%2],split=['train','val','test'][i//4],image_path=str(p),meta_json={'group_id':f'case-{i}'}))
        db.flush();revision=make_revision(db,data,'v1',{'input_size':32,'normalization':'imagenet'},'admin')
        config={'dataset_revision_id':revision.id,'input_size':32,'normalization':'imagenet','mode':'scratch','epochs':2,'batch_size':2,'learning_rate':.001,'weight_decay':.0001,'optimizer':'adamw','seed':42,'augment':'flips','device':'cpu','validation_frequency':1,'early_stopping':0,'pause_requested':True}
        row=TrainingRun(name='real cpu test',dataset_id=data.id,model_id=model.id,config_json=config,state='running',total_epochs=2);db.add(row);db.commit();ids=(row.id,revision.id)
    return sessions,ids

def test_actual_gradient_training_pause_resume_without_test_leakage(tmp_path,monkeypatch):
    sessions,(id,revision_id)=setup(tmp_path,monkeypatch)
    service.run_versioned_training(id)
    with sessions() as db:
        row=db.get(TrainingRun,id);assert row.state=='paused' and row.epoch==1 and row.model_version_id is None
        assert row.history_json[0]['train_loss']>0 and Path(row.artifact_dir,'last.pt').is_file()
        row.config_json={**row.config_json,'pause_requested':False,'resume':True};row.state='running';db.commit()
    service.run_versioned_training(id)
    with sessions() as db:
        row=db.get(TrainingRun,id);assert row.state=='succeeded' and row.epoch==2
        version=db.get(ModelVersion,row.model_version_id);assert version.status=='pending_evaluation'
        assert version.params_json['dataset_revision_id']==revision_id and row.metrics_json['test_not_used']
        assert not row.metrics_json.get('test')
        initial=torch.load(version.params_json['initial_checkpoint_path'],weights_only=True)['state_dict']
        final=torch.load(version.weights_path,weights_only=True)['state_dict']
        assert any(not torch.equal(initial[k],final[k]) for k in initial)
        assert len(row.history_json)==2 and len(version.weights_sha256)==64

def test_changed_snapshot_fails_without_model_artifact(tmp_path,monkeypatch):
    sessions,(id,revision_id)=setup(tmp_path,monkeypatch)
    with sessions() as db:
        revision=db.get(DatasetRevision,revision_id);Path(revision.manifest_json['samples'][0]['image_path']).write_bytes(b'tampered')
    service.run_versioned_training(id)
    with sessions() as db:
        row=db.get(TrainingRun,id);assert row.state=='failed' and row.model_version_id is None

def test_versioned_training_api_rejects_missing_base_and_wrong_task(tmp_path,monkeypatch):
    sessions,(id,revision_id)=setup(tmp_path,monkeypatch)
    monkeypatch.setattr(routes,'sync_catalog',lambda db:None)
    monkeypatch.setattr(routes,'device_status',lambda db,name:{'available':name=='cpu'})
    with sessions() as db:
        original=db.get(TrainingRun,id)
        body=routes.Train(name='api',model_id=original.model_id,dataset_revision_id=revision_id,mode='head')
        try:routes.create(body,db,SimpleNamespace(id='admin'))
        except AppError as e:assert e.code=='BASE_WEIGHTS_REQUIRED'
        else:assert False
        body.mode='scratch';body.device='cuda'
        try:routes.create(body,db,SimpleNamespace(id='admin'))
        except AppError as e:assert e.code=='DEVICE_UNAVAILABLE'
        else:assert False
        body.device='cpu';created=routes.create(body,db,SimpleNamespace(id='admin'));assert created['state']=='queued'
