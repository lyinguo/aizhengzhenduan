import io,json,zipfile
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from PIL import Image
import pytest
from sqlalchemy import create_engine,select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.core.db import Base,get_db
from app.core.deps import get_current_user
from app.core.errors import install_error_handlers
from app.core.config import get_settings
from app.models.entities import Dataset,DatasetItem
from app.models.lifecycle import DatasetRevision
from app.routers.lifecycle_data import router
from app.services.dataset_versions import KINDS,validate_items

@pytest.fixture
def lifecycle_app(tmp_path,monkeypatch):
    monkeypatch.setattr(get_settings(),'data_root',tmp_path)
    # An absolute MODELS_DIR would otherwise bypass the temporary data root.
    monkeypatch.setattr(get_settings(),'models_dir','models')
    assert get_settings().models_path.resolve().is_relative_to(tmp_path.resolve())
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool);Base.metadata.create_all(engine)
    db=Session(engine);app=FastAPI();install_error_handlers(app);app.include_router(router,prefix='/api/v1')
    app.dependency_overrides[get_db]=lambda:db
    user=SimpleNamespace(id='admin',is_superuser=True)
    app.dependency_overrides[get_current_user]=lambda:user
    yield TestClient(app),db,user
    db.close();engine.dispose()

def archive(duplicate=False,leak=False,corrupt=False):
    output=io.BytesIO();samples=[]
    with zipfile.ZipFile(output,'w') as z:
        for i,split in enumerate(('train','val','test')):
            name=f'{i}.png';b=io.BytesIO();Image.fromarray(np.full((32,32,3),50 if duplicate else 30+i*60,dtype=np.uint8)).save(b,format='PNG')
            z.writestr(name,b'broken' if corrupt else b.getvalue())
            samples.append({'image':name,'label':'a' if i<2 else 'b','split':split,'group_id':'same' if leak else f'group{i}'})
        z.writestr('manifest.json',json.dumps({'samples':samples}))
    output.seek(0);return output
def create(client,name='dataset'):return client.post('/api/v1/lifecycle/datasets',json={'name':name,'kind':'tissue_semantic','source_info':{'source':'isolated software test','license':'synthetic'},'label_schema':['a','b']}).json()['id']

def test_actual_decode_snapshot_hash_preprocessing_and_archive(lifecycle_app):
    client,db,user=lifecycle_app;id=create(client)
    response=client.post(f'/api/v1/lifecycle/datasets/{id}/import',files={'file':('data.zip',archive())})
    assert response.status_code==201 and response.json()['validation']['state']=='ready'
    frozen=client.post(f'/api/v1/lifecycle/datasets/{id}/revisions',json={'version':'v1','preprocess':{'input_size':16,'normalization':'imagenet','augment':'none'}})
    assert frozen.status_code==201
    revision=db.get(DatasetRevision,frozen.json()['id']);sample=revision.manifest_json['samples'][0]
    assert Image.open(sample['image_path']).size==(16,16)
    original=db.scalar(select(DatasetItem).where(DatasetItem.dataset_id==id));Path(original.image_path).write_bytes(b'changed')
    assert Image.open(sample['image_path']).size==(16,16)
    assert len(revision.manifest_sha256)==64
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/revisions',json={'version':'v1'}).status_code==409
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/archive',json={'archived':True}).status_code==200
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/validate').status_code==409
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/archive',json={'archived':False}).status_code==200
    assert len(client.get(f'/api/v1/lifecycle/datasets/{id}').json()['revisions'])==1

@pytest.mark.parametrize('options,code',[({'duplicate':True},'DUPLICATE_IMAGE'),({'leak':True},'GROUP_SPLIT_LEAKAGE'),({'corrupt':True},'INVALID_SAMPLE')])
def test_upload_is_not_training_readiness(lifecycle_app,options,code):
    client,_,_=lifecycle_app;id=create(client)
    report=client.post(f'/api/v1/lifecycle/datasets/{id}/import',files={'file':('data.zip',archive(**options))}).json()['validation']
    assert report['state']=='invalid' and any(x['code']==code for x in report['errors'])
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/revisions',json={'version':'v1'}).status_code==422

def test_unsafe_archive_and_nonadmin_are_rejected(lifecycle_app,tmp_path):
    client,db,user=lifecycle_app;id=create(client);b=io.BytesIO()
    with zipfile.ZipFile(b,'w') as z:z.writestr('../escape.png',b'bad')
    b.seek(0);assert client.post(f'/api/v1/lifecycle/datasets/{id}/import',files={'file':('bad.zip',b)}).status_code==422
    user.is_superuser=False
    assert client.get('/api/v1/lifecycle/datasets').status_code==403
    assert client.post('/api/v1/lifecycle/datasets',json={'name':'x','kind':'fine_tissue'}).status_code==403

def test_import_preserves_provenance_and_rejects_declared_hash_mismatch(lifecycle_app):
    client,db,_=lifecycle_app;id=create(client)
    def package(digest=None):
        original=archive();result=io.BytesIO()
        with zipfile.ZipFile(original) as src,zipfile.ZipFile(result,'w') as dst:
            for name in src.namelist():
                raw=src.read(name)
                if name=='manifest.json':
                    data=json.loads(raw);data['provenance']={'source':'official splits','full_npz_md5_verified':False}
                    data['samples'][0]['source_index']=0
                    if digest:data['samples'][0]['sha256']=digest
                    raw=json.dumps(data).encode()
                dst.writestr(name,raw)
        result.seek(0);return result
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/import',files={'file':('x.zip',package('0'*64))}).status_code==422
    db.rollback()
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/import',files={'file':('x.zip',package())}).status_code==201
    data=client.get(f'/api/v1/lifecycle/datasets/{id}').json()
    assert data['source_info']['imports'][0]['provenance']['full_npz_md5_verified'] is False
    assert db.scalar(select(DatasetItem).where(DatasetItem.dataset_id==id)).meta_json['source_index']==0

def test_category_contract_masks_pairs_and_group_split(lifecycle_app,tmp_path):
    client,db,_=lifecycle_app
    assert len(client.get('/api/v1/lifecycle/categories').json()['items'])==len(KINDS)==10
    assert client.post('/api/v1/lifecycle/datasets',json={'name':'x','kind':'invented'}).status_code==422
    id=create(client);client.post(f'/api/v1/lifecycle/datasets/{id}/import',files={'file':('data.zip',archive())})
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/split',json={'train':.7,'val':.15,'test':.15}).status_code==200
    items=list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==id)))
    profile=SimpleNamespace(kind='lung_segmentation',label_schema=['0','1','2','3'],source_info={'source':'synthetic','license':'test'})
    assert any(x['code']=='INVALID_SAMPLE' for x in validate_items(items,profile)['errors'])
    profile.kind='virtual_her2'
    assert any(x['code']=='INVALID_SAMPLE' for x in validate_items(items,profile)['errors'])

def test_recoverable_trash_metadata_and_real_slide_patch_extraction(lifecycle_app,tmp_path):
    from app.models.entities import Slide
    client,db,_=lifecycle_app;id=create(client)
    image=tmp_path/'slide.tiff';Image.fromarray(np.random.default_rng(7).integers(0,255,(96,96,3),dtype=np.uint8)).save(image)
    slide=Slide(project_id='test-project',name='synthetic engineering slide',state='ready',width0=96,height0=96,source_path=str(image),format='tiff')
    db.add(slide);db.commit()
    assert client.get('/api/v1/lifecycle/source-slides').json()['items'][0]['id']==slide.id
    response=client.post(f'/api/v1/lifecycle/datasets/{id}/import-slide',json={'slide_id':slide.id,'label':'a','group_id':'source-slide-1','width':64,'height':64,'x':0,'y':0,'patch_size':32})
    assert response.status_code==201 and response.json()['created']==4
    rows=list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==id)))
    assert all(Image.open(r.image_path).size==(32,32) for r in rows)
    assert all(r.meta_json['label_source'].startswith('administrator') for r in rows)
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/trash',json={'archived':True}).json()['state']=='deleted'
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/validate').status_code==409
    assert all(Path(r.image_path).is_file() for r in rows)
    assert client.post(f'/api/v1/lifecycle/datasets/{id}/trash',json={'archived':False}).json()['state']=='pending'
@pytest.mark.parametrize('kind,asset',[('lung_segmentation','mask_path'),('virtual_her2','paired_path'),('nuclei_segmentation','annotation_path')])
def test_real_task_specific_annotation_validation(tmp_path,kind,asset):
    rows=[]
    for i,split in enumerate(('train','val','test')):
        image=tmp_path/f'{i}.png';Image.fromarray(np.full((20,20,3),i*60,dtype=np.uint8)).save(image)
        path=tmp_path/(f'{i}-annotation'+('.json' if asset=='annotation_path' else '.png'))
        if asset=='annotation_path':path.write_text(json.dumps({'instances':[{'type':'1','points':[[1,1],[9,1],[5,8]]}]}))
        elif asset=='mask_path':Image.fromarray(np.ones((20,20),dtype=np.uint8)).save(path)
        else:Image.fromarray(np.full((20,20,3),100+i,dtype=np.uint8)).save(path)
        rows.append(SimpleNamespace(id=str(i),image_path=str(image),label='1',split=split,slide_id=None,meta_json={'group_id':str(i),asset:str(path)}))
    profile=SimpleNamespace(kind=kind,label_schema=['0','1','2','3'],source_info={'source':'test','license':'synthetic'})
    assert validate_items(rows,profile)['state']=='ready'
    Path(rows[1].meta_json[asset]).write_bytes(b'corrupt')
    assert validate_items(rows,profile)['state']=='invalid'


def test_compact_dataset_list_counts_samples_and_versions_without_manifests(lifecycle_app):
    from sqlalchemy import event
    client, db, _ = lifecycle_app
    base = '/api/v1/lifecycle/datasets'
    first, empty = create(client), create(client, 'empty')
    assert client.post(f'{base}/{first}/import', files={'file': ('data.zip', archive())}).status_code == 201
    for name in ('v1','v2'):
        assert client.post(f'{base}/{first}/revisions', json={'version':name}).status_code == 201
    calls = []
    event.listen(db.get_bind(), 'before_cursor_execute', lambda *args: calls.append(args[2]))
    response = client.get(base, params={'compact':True})
    assert response.status_code == 200
    assert len(calls) == 1 and 'manifest_json' not in calls[0]
    rows = {x['id']:x for x in response.json()['items']}
    assert (rows[first]['item_count'], rows[first]['version_count'], rows[first]['validation_state']) == (3, 2, 'ready')
    assert rows[empty]['item_count'] == rows[empty]['version_count'] == 0
    assert 'storage_path' not in rows[first] and 'validation' not in rows[first]
    revisions = client.get(f'{base}/{first}').json()['revisions']
    assert [r['version'] for r in revisions] == ['v2', 'v1']
    assert all(r['validation']['samples'] == 3 and isinstance(r['preprocess'], dict) for r in revisions)
    queries = [s for s in calls if 'FROM dataset_revisions' in s and 'manifest_json' in s]
    assert len(queries) == 1 and 'ORDER BY' not in queries[0].upper()
    assert 'JSON_EXTRACT' in queries[0].upper()
    assert all('revisions' in x for x in client.get(base).json()['items'])


def test_unexpected_database_error_does_not_expose_sql():
    app = FastAPI()
    install_error_handlers(app)

    @app.get('/failure')
    def fail():
        raise RuntimeError('SELECT private_columns FROM dataset_revisions')

    response = TestClient(app, raise_server_exceptions=False).get('/failure')
    assert response.status_code == 500
    assert response.json()['error']['request_id']
    assert 'SELECT' not in response.text and 'dataset_revisions' not in response.text
