"""Ordinary user uploads must become real, validated, versionable image files."""
import io
from pathlib import Path
import numpy as np
from PIL import Image
from sqlalchemy import select
from app.models.entities import DatasetItem
from test_dataset_lifecycle import lifecycle_app,create


def image(seed=0):
    content=io.BytesIO();Image.fromarray(np.random.default_rng(seed).integers(0,256,(32,32,3),dtype=np.uint8)).save(content,format='PNG');return content.getvalue()


def test_direct_images_decode_persist_validate_and_freeze(lifecycle_app):
    client,db,_=lifecycle_app;key=create(client)
    for index,split in enumerate(('train','val','test')):
        for label in ('a','b'):
            response=client.post(f'/api/v1/lifecycle/datasets/{key}/images',data={'label':label,'group_id':f'{split}-{label}','split':split},files=[('files',('image.png',image(index*2+(label=='b')),'image/png'))])
            assert response.status_code==201 and response.json()['created']==1
    assert response.json()['item_count']==6 and response.json()['validation']['state']=='ready'
    rows=list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==key)))
    assert all(Path(row.image_path).is_file() and Image.open(row.image_path).size==(32,32) for row in rows)
    assert all(row.meta_json['source']=='direct-image-upload' for row in rows)
    frozen=client.post(f'/api/v1/lifecycle/datasets/{key}/revisions',json={'version':'v1','preprocess':{'input_size':28,'normalization':'minus_one_one'}})
    assert frozen.status_code==201
    # Editing the draft never overwrites the saved version's sample files.
    extra=client.post(f'/api/v1/lifecycle/datasets/{key}/images',data={'label':'a','group_id':'new-source','split':'train'},files=[('files',('new.png',image(8),'image/png'))])
    assert extra.status_code==201
    assert client.get(f'/api/v1/lifecycle/datasets/{key}').json()['revisions'][0]['validation']['samples']==6


def test_bad_second_file_rolls_back_batch_without_deleting_old_samples(lifecycle_app):
    client,db,_=lifecycle_app;key=create(client);endpoint=f'/api/v1/lifecycle/datasets/{key}/images';data={'label':'a','group_id':'source','split':'train'}
    assert client.post(endpoint,data=data,files=[('files',('old.png',image(),'image/png'))]).status_code==201
    original=db.scalar(select(DatasetItem).where(DatasetItem.dataset_id==key));original_path=Path(original.image_path)
    response=client.post(endpoint,data=data,files=[('files',('valid.png',image(1),'image/png')),('files',('corrupt.png',b'broken','image/png'))])
    assert response.status_code==422 and response.json()['error']['code']=='INVALID_IMAGE'
    assert len(list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==key))))==1 and original_path.is_file()


def test_direct_upload_enforces_labels_groups_tasks_and_permissions(lifecycle_app):
    client,db,user=lifecycle_app;key=create(client);endpoint=f'/api/v1/lifecycle/datasets/{key}/images';files=[('files',('a.png',image(),'image/png'))]
    assert client.post(endpoint,data={'label':'unknown','group_id':'g'},files=files).status_code==422
    assert client.post(endpoint,data={'label':'a','group_id':' '},files=files).status_code==422
    assert client.post(endpoint,data={'label':'a','group_id':'g','split':'wrong'},files=files).status_code==422
    key2=client.post('/api/v1/lifecycle/datasets',json={'name':'segmentation','kind':'lung_segmentation'}).json()['id']
    assert client.post(f'/api/v1/lifecycle/datasets/{key2}/images',data={'label':'a','group_id':'g'},files=files).json()['error']['code']=='ANNOTATIONS_REQUIRED'
    user.is_superuser=False
    assert client.post(endpoint,data={'label':'a','group_id':'g'},files=files).status_code==403


def test_direct_upload_detects_duplicates_leakage_and_batch_limit(lifecycle_app,monkeypatch):
    from app.services import dataset_images
    client,db,_=lifecycle_app;key=create(client);endpoint=f'/api/v1/lifecycle/datasets/{key}/images'
    for split in ('train','test'):
        response=client.post(endpoint,data={'label':'a','group_id':'same-source','split':split},files=[('files',('a.png',image(),'image/png'))])
        assert response.status_code==201
    codes={e['code'] for e in response.json()['validation']['errors']}
    assert {'DUPLICATE_IMAGE','GROUP_SPLIT_LEAKAGE'}<=codes
    monkeypatch.setattr(dataset_images,'MAX_BYTES',10)
    response=client.post(endpoint,data={'label':'b','group_id':'other'},files=[('files',('b.png',image(1),'image/png'))])
    assert response.status_code==413 and response.json()['error']['code']=='IMAGE_BATCH_TOO_LARGE'
