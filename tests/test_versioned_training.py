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

def setup(tmp_path,monkeypatch,*,with_license=True):
    monkeypatch.setattr(get_settings(),'data_root',tmp_path)
    # An absolute MODELS_DIR would otherwise bypass the temporary data root.
    monkeypatch.setattr(get_settings(),'models_dir','models')
    assert get_settings().models_path.resolve().is_relative_to(tmp_path.resolve())
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool);Base.metadata.create_all(engine)
    sessions=sessionmaker(bind=engine,expire_on_commit=False);monkeypatch.setattr(service,'SessionLocal',sessions)
    with sessions() as db:
        data=Dataset(name='synthetic engineering test',task_type='classification',state='ready');model=MLModel(key='test-resnet',name='real ResNet18',task='classification');db.add_all([data,model]);db.flush()
        db.add(DatasetProfile(dataset_id=data.id,kind='tissue_semantic',label_schema=['a','b'],source_info=({'source':'synthetic engineering fixtures','license':'synthetic','synthetic':True} if with_license else {'synthetic':True})))
        db.add(ModelProfile(model_id=model.id,kind='tissue_semantic',adapter='resnet18',contract={'input_size':32,'normalization':'imagenet','labels':['a','b']}));db.flush()
        for i in range(12):
            p=tmp_path/f'{i}.png';Image.fromarray(np.random.default_rng(i).integers(0,255,(32,32,3),dtype=np.uint8)).save(p)
            db.add(DatasetItem(dataset_id=data.id,label=['a','b'][i%2],split=['train','val','test'][i//4],image_path=str(p),meta_json={'group_id':f'case-{i}'}))
        db.flush();revision=make_revision(db,data,'v1',{'input_size':32,'normalization':'imagenet'},'admin')
        config={'dataset_revision_id':revision.id,'input_size':32,'normalization':'imagenet','mode':'scratch','epochs':2,'batch_size':2,'learning_rate':.001,'weight_decay':.0001,'optimizer':'adamw','seed':42,'augment':'flips','device':'cpu','validation_frequency':1,'early_stopping':0,'pause_requested':True}
        row=TrainingRun(name='real cpu test',dataset_id=data.id,model_id=model.id,config_json=config,state='running',total_epochs=2);db.add(row);db.commit();ids=(row.id,revision.id)
    return sessions,ids

def test_training_overview_one_read_no_logs_and_selected_detail(tmp_path,monkeypatch):
    from sqlalchemy import event
    sessions,(rid,revision)=setup(tmp_path,monkeypatch)
    with sessions() as db:
        run=db.get(TrainingRun,rid)
        run.logs='verbose'*3000
        run.history_json=[{'epoch':1,'loss':.5}]
        run.config_json={**run.config_json,'version_number':'V6','task_kind':'tumor_heatmap'}
        db.add(TrainingRun(name='legacy',dataset_id=run.dataset_id,model_id=run.model_id,config_json={}))
        db.commit()
        statements=[]
        event.listen(db.get_bind(),'before_cursor_execute',lambda _,__,sql,*args:statements.append(sql))
        items=routes.listing(db,None,compact=True)['items']
        assert len(statements)==1 and all(col not in statements[0] for col in ('history_json','metrics_json','logs'))
        assert len(items)==1
        row=items[0]
        assert row['id']==rid and row['kind']=='tumor_heatmap' and row['number']=='V6'
        assert row['training_name']==run.name and row['config']=={'dataset_revision_id':revision,'device':'cpu'}
        assert not {'logs','metrics','history','artifact_dir'}.intersection(row)
        assert routes.detail(rid,db,None)['logs']==run.logs
        assert routes.listing(db,None)['items'][0]['history']==run.history_json


def test_training_choices_defer_weight_verification_until_selected(tmp_path,monkeypatch):
    import pytest
    sessions,(rid,_)=setup(tmp_path,monkeypatch)
    with sessions() as db:
        run=db.get(TrainingRun,rid)
        profile=db.get(ModelProfile,run.model_id)
        profile.contract={**profile.contract,'training_modes':['head']}
        file=tmp_path/'altered.pth'
        file.write_bytes(b'not a valid checkpoint')
        v=ModelVersion(model_id=run.model_id,version='V1',source='pretrained',weights_path=str(file),
                       weights_sha256='a'*64,params_json={'input_size':32,'normalization':'imagenet'})
        db.add(v)
        db.commit()
        model=routes.training_models(db)[0]
        choice=model['versions'][0]
        assert model['id']==run.model_id and choice['params']['input_size']==32
        assert choice['weights_state']=='registered-local' and 'weights_path' not in choice
        with pytest.raises(AppError) as exc:
            routes.training_data(db,None,run.model_id,'tissue_semantic',v.id)
        assert exc.value.code=='BASE_WEIGHTS_CHANGED'
        file.unlink()
        assert routes.training_models(db)[0]['versions'][0]['weights_state']=='missing'
        v.status='archived'
        db.commit()
        assert not routes.training_models(db)[0]['versions']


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

def test_training_data_uses_actual_files_and_the_submission_contract(tmp_path,monkeypatch):
    sessions,(run_id,revision_id)=setup(tmp_path,monkeypatch)
    user=SimpleNamespace(id='admin')
    with sessions() as db:
        run=db.get(TrainingRun,run_id)
        revision=db.get(DatasetRevision,revision_id)
        model=db.get(ModelProfile,run.model_id)
        model.contract={**model.contract,'training_modes':['scratch','head']}
        dataset=db.get(Dataset,run.dataset_id)
        def choices(kind='tissue_semantic'):
            return routes.training_data(db,user,run.model_id,kind)['items']
        assert choices()==[dict(id=revision_id,dataset_id=dataset.id,dataset_name=dataset.name,version='v1',
                                splits={'train':4,'val':4,'test':4},samples=12,synthetic=True)]
        assert not choices('tumor_heatmap')
        dataset.state='archived'
        db.flush()
        assert not choices()
        dataset.state='ready'
        model.contract={**model.contract,'labels':['a','c']}
        assert not choices()
        model.contract={**model.contract,'labels':['a','b'],'input_size':224}
        assert not choices()
        model.contract={**model.contract,'input_size':32}
        assert choices()
        Path(revision.manifest_json['samples'][0]['image_path']).write_bytes(b'corrupted test copy')
        assert not choices()
        assert routes.training_data(db,user,run.model_id,'tissue_semantic')['problems'] == ['不可变版本文件缺失或已改变']


def test_training_selection_reuses_only_unchanged_file_digests(tmp_path, monkeypatch):
    import os
    import pytest
    from app.services import training_checks as checks
    sessions,(rid,revision_id)=setup(tmp_path,monkeypatch)
    calls=[]
    digest=checks.sha
    monkeypatch.setattr(checks,'sha',lambda path: calls.append(path) or digest(path))
    with sessions() as db:
        revision=db.get(DatasetRevision,revision_id)
        sample=Path(revision.manifest_json['samples'][0]['image_path'])
        for _ in range(2):
            service.verified_revision(revision,file_hash=checks.selection_hash)
        assert len(calls)==len(revision.manifest_json['samples'])*(1 if os.name=='posix' else 2)
        info=sample.stat()
        content=sample.read_bytes()
        sample.write_bytes(content[:-1]+bytes([content[-1]^1]))
        os.utime(sample,ns=(info.st_atime_ns,info.st_mtime_ns))
        for kwargs in ({'file_hash':checks.selection_hash},{}):
            with pytest.raises(AppError,match='不可变版本文件'):
                service.verified_revision(revision,**kwargs)
        sample.unlink()
        with pytest.raises(AppError,match='不可变版本文件'):
            service.verified_revision(revision,file_hash=checks.selection_hash)


def test_cached_cell_types_still_check_current_model_and_each_split(tmp_path):
    import hashlib
    import pytest
    from app.services.training_checks import cell_types
    def sample(split,raw):
        path=tmp_path/split
        path.write_bytes(raw)
        return {'split':split,'image_path':'image','meta':{
            'annotation_path':str(path),'annotation_sha256':hashlib.sha256(raw).hexdigest()}}
    profile=SimpleNamespace(adapter='hovernext',kind='nuclei_segmentation',
        contract={'labels':['a'],'input_size':256,'normalization':'unit'})
    rev=SimpleNamespace(kind=profile.kind)
    manifest={'kind':profile.kind,'task':'instance','validation':{'state':'ready'},
        'preprocess':dict(profile.contract),'samples':[sample(k,b'\xef\xbb\xbf{"instances":[{"type":"a","points":[[1,1]]}]}')
        for k in ('train','val','test')]}
    routes.check_data(profile,rev,manifest)
    hits=cell_types.cache_info().hits
    routes.check_data(profile,rev,manifest)
    assert cell_types.cache_info().hits==hits+3
    profile.contract['labels']=['b']
    with pytest.raises(AppError,match='细胞类型'):
        routes.check_data(profile,rev,manifest)
    profile.contract['labels']=['a']
    manifest['samples'][-1]=sample('test',b'{"instances":[]}')
    with pytest.raises(AppError,match='各个划分'):
        routes.check_data(profile,rev,manifest)


def test_rocm_assignment_keeps_a_single_process_per_card():
    import runpy
    configure = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'services/backend/rocm/configure.py'))['configure']
    services = {'worker-native': {'environment': {}},
                'worker-training': {'environment': {'TRAINING_REDIS_URL': 'redis://test/0'}}}
    names = configure(services, 'local')
    assert len(names) == len({services[n]['devices'][1] for n in names}) == 4
    assert [n for n in names if services[n]['entrypoint'][-1] == 'app.training_worker'] == ['worker-gpu1']
    gpu = services['worker-gpu1']
    assert gpu['environment']['TRAINING_REDIS_URL'] == 'redis://test/0'
    assert gpu['environment']['PYTHONPATH'] == '/opt/workbench-deps:/app:/opt/hovernext'
    assert gpu['command'] == ['--device', 'cuda', '--name', 'worker-gpu1']
    assert all('--mixed-scopes' in services[n]['command'] for n in names if n != 'worker-gpu1')
    assert not services['worker-native']['environment']

    # Switching the training slot on an existing installation retains extra
    # dependencies, without losing the ROCm runtime or duplicating modules.
    services['worker-native']['environment']['PYTHONPATH'] = '/app:/local:/opt/hovernext'
    configure(services, 'local', training_index=3)
    assert services['worker-gpu3']['environment']['PYTHONPATH'] == '/opt/workbench-deps:/app:/opt/hovernext:/local'
    assert services['worker-gpu1']['environment']['PYTHONPATH'] == '/app:/local:/opt/hovernext'


def test_training_uses_verified_queue_consumer_not_api_or_analysis_gpu(tmp_path, monkeypatch):
    from datetime import timedelta
    from app.models.entities import Worker, utcnow
    from app.services import execution_devices, training_queue

    sessions, (run_id, revision_id) = setup(tmp_path, monkeypatch)
    monkeypatch.setattr(routes, 'sync_catalog', lambda db: None)
    monkeypatch.setattr(routes.tune, 'preset_options', lambda db: [])
    monkeypatch.setattr(execution_devices, 'runtime_supports', lambda device: False)
    monkeypatch.setattr(training_queue, 'enabled', lambda: True)
    user = SimpleNamespace(id='admin')
    with sessions() as db:
        run = db.get(TrainingRun, run_id)
        worker = Worker(name='gpu', kind='analysis', device='cuda', state='ready',
                        last_heartbeat_at=utcnow(), capabilities_json={'accelerator': {'type':'cuda','checked':True}})
        db.add(worker)
        db.commit()
        def devices():
            return routes.options(db, user)['devices']
        assert not devices()['cuda']['available'] and not devices()['cpu']['available']
        worker.kind = 'training'
        worker.capabilities_json = {'training': True}
        assert not devices()['cuda']['available']
        worker.capabilities_json = {'training': True, 'accelerator': {'type':'cuda','checked':True}}
        worker.last_heartbeat_at = utcnow() - timedelta(seconds=90)
        assert not devices()['cuda']['available']
        worker.last_heartbeat_at = utcnow()
        assert devices()['cuda']['available'] and devices()['cuda']['workers'] == 1
        # Only check persistence here. The isolated Redis test exercises actual dispatch.
        monkeypatch.setattr(training_queue, 'enabled', lambda: False)
        body = routes.Train(name='auto', model_id=run.model_id, dataset_revision_id=revision_id, mode='scratch')
        assert routes.create(body,db,user)['config']['device'] == 'cuda'
        body.device = 'cpu'
        assert routes.create(body,db,user)['config']['device'] == 'cpu'
        worker.state = 'offline'
        body.device = 'cuda'
        try:
            routes.create(body, db, user)
        except AppError as exc:
            assert exc.code == 'DEVICE_UNAVAILABLE'
        else:
            raise AssertionError('must not silently submit a GPU request to CPU')


def test_real_lung_training_uses_pixel_masks_and_segmentation_metrics(tmp_path,monkeypatch):
    sessions,(id,old_revision)=setup(tmp_path,monkeypatch)
    labels=['tumor','tumor-associated stroma','normal lung tissue','background']
    with sessions() as db:
        run=db.get(TrainingRun,id);dataset=db.get(Dataset,run.dataset_id)
        profile=db.get(DatasetProfile,dataset.id);profile.kind='lung_segmentation';profile.label_schema=['0','1','2','3']
        model=db.get(ModelProfile,run.model_id);model.kind='lung_segmentation';model.adapter='lung_unet';model.contract={'input_size':128,'normalization':'unit','labels':labels}
        for i,row in enumerate(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==dataset.id))):
            mask=tmp_path/f'mask-{i}.png';Image.fromarray((np.indices((32,32))[0]//8).astype(np.uint8)).save(mask)
            row.meta_json={**row.meta_json,'mask_path':str(mask)}
        db.flush();revision=make_revision(db,dataset,'seg-v1',{'input_size':128,'normalization':'unit'},'admin')
        run.config_json={**run.config_json,'dataset_revision_id':revision.id,'input_size':128,'normalization':'unit','pause_requested':False,'epochs':1};db.commit()
    service.run_versioned_training(id)
    with sessions() as db:
        run=db.get(TrainingRun,id);assert run.state=='succeeded',run.error_message
        metrics=run.metrics_json['validation']
        assert 'mean_iou' in metrics and 'mean_dice' in metrics and 'accuracy' not in metrics
        assert metrics['pixels']==4*128*128 and len(metrics['per_class'])==4
        version=db.get(ModelVersion,run.model_version_id)
        model,actual_labels=service.load_trained(version,db.get(ModelProfile,run.model_id))
        assert actual_labels==labels
        with torch.inference_mode():assert model(torch.zeros(1,3,128,128)).shape==(1,4,128,128)

def test_training_queue_respects_requested_execution_device(tmp_path,monkeypatch):
    from app.worker import WorkerLoop
    sessions,(id,revision_id)=setup(tmp_path,monkeypatch)
    with sessions() as db:
        run=db.get(TrainingRun,id);run.state='queued';run.config_json={**run.config_json,'device':'cuda'};db.commit()
        assert WorkerLoop('cpu-test','cpu').claim_training(db) is None
        claimed=WorkerLoop('cuda-queue-test','cuda').claim_training(db)
        assert claimed.id==id and claimed.state=='running'
