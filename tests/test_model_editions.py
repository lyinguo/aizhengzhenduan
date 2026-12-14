"""Version assignment, independent weights and disease scope metadata."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from app.core.db import Base
from app.models.entities import MLModel, ModelVersion, TrainingRun
from app.models.lifecycle import LocalPreset, ModelEdition
from app.routers import lifecycle_models as api
from app.services.model_editions import reserve, index_existing, history
from app.services.dataset_versions import sha
from app.services import lifecycle_training
from test_dataset_lifecycle import lifecycle_app
from test_versioned_training import setup


def make_run(db, mid):
    run = TrainingRun(model_id=mid, dataset_id='fixture', name='test', state='queued')
    db.add(run)
    db.flush()
    return run


def test_numbering_concurrent_requests_and_failed_retry(tmp_path):
    engine = create_engine('sqlite:///'+str(tmp_path/'test.db'), connect_args={'timeout':15})
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        model = MLModel(key='one', name='one', task='classification')
        db.add(model)
        db.flush()
        mid = model.id
        db.add(ModelVersion(model_id=mid, version='seed-1.0'))
        db.commit()
    def allocate(_):
        with Session(engine) as db:
            run = make_run(db, mid)
            number = reserve(db, run).number
            db.commit()
            return number
    with ThreadPoolExecutor(max_workers=5) as pool:
        assert set(pool.map(allocate,range(5))) == {'V2','V3','V4','V5','V6'}
    with Session(engine) as db:
        run = db.scalar(select(TrainingRun))
        run.state = 'failed'
        db.commit()
        previous = run.config_json['version_number']
        run.state = 'queued'
        assert reserve(db,run).number == previous
        run.state = 'canceled'
        assert reserve(db,make_run(db,mid)).number == 'V7'
        another = MLModel(key='two',name='two',task='classification')
        db.add(another)
        db.flush()
        assert reserve(db,make_run(db,another.id)).number == 'V1'
        assert db.query(ModelEdition).count()==8
    engine.dispose()


def test_historical_labels_edit_remove_conflict_and_acl(lifecycle_app):
    client,db,user=lifecycle_app
    client.app.include_router(api.router,prefix='/api/v1')
    root='/api/v1/lifecycle'
    model=MLModel(key='one',name='test',task='classification')
    db.add(model)
    db.flush()
    preset=ModelVersion(model_id=model.id,version='original',source='pretrained')
    versions=[ModelVersion(model_id=model.id,version=v,source='trained',training_run_id=make_run(db,model.id).id,
              weights_path='unchanged',metrics_json={'accuracy':.41},params_json={'labels':['a','b']}) for v in ('trained-a','V3')]
    db.add_all([preset,*versions])
    db.commit()
    def get():
        response=client.get(root+'/version-history')
        assert response.status_code==200,response.text
        return {r['number']:r for r in response.json()['items']}
    first=get()
    assert first['V1']['original']=='original' and first['V2']['original']=='trained-a'
    assert first==get()
    def patch(v,tags,rev=0):
        return client.patch(root+'/versions/'+v.id+'/disease-tags',json={'tags':tags,'expected_revision':rev})
    assert patch(preset,['肺癌']).status_code==409
    assert patch(versions[0],['胃癌',' 肺癌 ','胃癌']).status_code==200
    assert patch(versions[0],['甲状腺癌']).status_code==409
    assert patch(versions[1],['<bad>']).status_code==422
    assert patch(versions[1],['x']*21).status_code==422
    assert patch(versions[1],['甲状腺癌']).status_code==200
    second=get()
    assert second['V2']['disease_tags']==['胃癌','肺癌']
    assert second['V3']['disease_tags']==['甲状腺癌']
    assert second['V2']['metrics']==first['V2']['metrics']
    assert versions[0].params_json=={'labels':['a','b']}
    assert patch(versions[0],[],1).status_code==200
    assert get()['V2']['disease_tags']==[]
    user.is_superuser=False
    assert client.get(root+'/version-history').status_code==403
    assert patch(versions[1],[],1).status_code==403


def test_two_training_outputs_and_replay_are_independent(tmp_path,monkeypatch):
    sessions,(rid,revision)=setup(tmp_path,monkeypatch)
    with sessions() as db:
        first=db.get(TrainingRun,rid)
        db.add(ModelVersion(model_id=first.model_id,version='pretrained-original'))
        db.flush()
        first.config_json={**first.config_json,'epochs':1,'pause_requested':False}
        assert reserve(db,first).number=='V2'
        other=TrainingRun(name='second',state='running',model_id=first.model_id,dataset_id=first.dataset_id,
                          config_json={**first.config_json,'seed':101},total_epochs=1)
        db.add(other)
        db.flush()
        assert reserve(db,other).number=='V3'
        oid=other.id
        db.commit()
        assert history(db)[0]['status']=='running'
    lifecycle_training.run_versioned_training(rid)
    with sessions() as db:
        v=db.scalar(select(ModelVersion).where(ModelVersion.training_run_id==rid))
        original=sha(v.weights_path)
        path=v.weights_path
    lifecycle_training.run_versioned_training(oid)
    lifecycle_training.run_versioned_training(rid)
    with sessions() as db:
        index_existing(db)
        rows=history(db)
        assert [r['number'] for r in rows]==['V3','V2','V1']
        assert rows[0]['weights_path']!=path and rows[0]['weights_sha256']!=original
        assert Path(rows[0]['weights_path']).is_file()
        assert sha(path)==original==rows[1]['weights_sha256']
        assert all(r['original']==r['number'] and r['dataset_version']=='v1'
                   and r['revision_id']==revision and r['metrics']['validation'] for r in rows[:2])


def test_history_preserves_both_preset_bindings_only_on_shared_version(lifecycle_app):
    client, db, _ = lifecycle_app
    client.app.include_router(api.router, prefix='/api/v1')
    model = MLModel(key='shared', name='classifier', task='classification')
    db.add(model)
    db.flush()
    for number in ('V1', 'V2'):
        version = ModelVersion(model_id=model.id, version=number,
                               params_json={'lifecycle_kind': 'tissue_semantic'})
        db.add(version)
        db.flush()
        if number == 'V1':
            for kind in ('tissue_semantic', 'tumor_heatmap'):
                db.add(LocalPreset(kind=kind, version_id=version.id, directory='/models/' + kind, evidence={}))
    db.commit()
    response = client.get('/api/v1/lifecycle/version-history')
    assert response.status_code == 200
    rows = [r for r in response.json()['items'] if r['model_id'] == model.id]
    assert len(rows) == 2
    assert rows[0]['number'] == 'V2' and rows[0]['preset_kinds'] == []
    assert rows[1]['number'] == 'V1' and rows[1]['preset_kinds'] == ['tissue_semantic', 'tumor_heatmap']
    assert rows[1]['weights_path'].startswith('/models/tissue_semantic/')


def test_aliases_agree_across_dataset_catalog_and_versions(lifecycle_app):
    from app.models.entities import Dataset
    from app.models.lifecycle import ModelProfile, DatasetProfile, DatasetRevision
    client, db, _ = lifecycle_app
    client.app.include_router(api.router, prefix='/api/v1')
    kind = 'fine_tissue'
    from app.services.analysis.fine_tissue import LABELS
    check = {'state': 'ready', 'task': 'classification', 'labels': dict.fromkeys(LABELS, 3), 'samples': 27}
    prep = {'input_size': 28, 'normalization': 'minus_one_one'}
    ds = Dataset(name='fixture', task_type='classification')
    db.add(ds)
    db.flush()
    db.add(DatasetProfile(dataset_id=ds.id, kind=kind, validation=check))
    db.add(DatasetRevision(dataset_id=ds.id, version='v1', kind=kind, storage_path='/test',
                           manifest_sha256='a'*64, created_by='admin',
                           manifest_json={'validation': check, 'preprocess': prep}))
    from datetime import datetime, timezone
    models = [('b','custom-old'), ('a','custom-new'), ('z','pathmnist-resnet18')]
    for day, (mid, key) in enumerate(models, 1):
        db.add(MLModel(id=mid, key=key, name='duplicate', task='classification',
                       created_at=datetime(2026, 1, day, tzinfo=timezone.utc)))
        db.flush()
        db.add(ModelProfile(model_id=mid, kind=kind, adapter='pathmnist_resnet18',
                            contract={**prep, 'training_modes': ['head']}))
        db.add(ModelVersion(model_id=mid, version='v1'))
    db.commit()
    url='/api/v1/lifecycle/'
    catalog = client.get(url+'catalog').json()['items']
    detail = client.get(url+'datasets/'+ds.id).json()
    rows = client.get(url+'version-history').json()['items']
    families = {m['id']:m['family'] for m in catalog if m['kind']==kind}
    assert families == {'z':{'role':'preset','index':1},'b':{'role':'custom','index':1},
                        'a':{'role':'custom','index':2}}
    assert {m['id']:m['family'] for m in detail['matching']['models']}==families
    assert detail['revisions'][0]['training_models'][0]=='z'
    assert {r['model_id']:r['family'] for r in rows if r['kind']==kind}==families
    assert all(r['number']=='V1' and r['model_name']=='duplicate' for r in rows if r['model_id'] in ('a','b'))
    assert any(r['model_id']=='z' and r['number']=='V1' for r in rows)


def test_one_version_identity_across_private_views_without_public_training_name(tmp_path, monkeypatch):
    from app.services.model_editions import version_identities, run_identities
    from app.services.model_catalog import catalog_payload
    from app.models.lifecycle import ModelProfile

    sessions, (rid, _) = setup(tmp_path, monkeypatch)
    with sessions() as db:
        run = db.get(TrainingRun, rid)
        run.name = "test-v1"
        model = db.get(MLModel, run.model_id)
        version = ModelVersion(model_id=model.id, source="trained", version="trained-internal",
                               training_run_id=rid)
        db.add(version)
        db.flush()
        db.add(ModelEdition(model_id=model.id, run_id=rid, version_id=version.id, ordinal=6))
        db.flush()
        private = version_identities(db, [None, version.id, version.id])
        assert private == {version.id: {"number": "V6", "training_name": "test-v1", "preset": False}}
        assert version_identities(db, [version.id], public=True) == {version.id: {"number": "V6", "preset": False}}
        assert version_identities(db, ["unknown"]) == {}
        assert run_identities(db, [run])[rid]["number"] == "V6"
        assert run_identities(db, [run])[rid]["kind"] == "tissue_semantic"
        entry = catalog_payload(db, model, db.get(ModelProfile, model.id))["versions"][0]
        assert entry["training_name"] == run.name and entry["number"] == "V6"
        assert version.version == "trained-internal"
        assert not db.dirty
