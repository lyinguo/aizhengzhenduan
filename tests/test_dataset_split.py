import io
import json
import zipfile
from types import SimpleNamespace

import pytest
from PIL import Image
from sqlalchemy import select

from app.core.errors import AppError
from app.models.entities import DatasetItem
from app.models.lifecycle import DatasetRevision
from app.routers.lifecycle_data import Split
from app.services.dataset_split import plan_split
from test_dataset_lifecycle import lifecycle_app, create


def samples(n=345):
    return [SimpleNamespace(id=str(i), label=str(i%5), slide_id=None,
        meta_json={'group_id':f'g{i}'},split='train' if i<107 else 'val' if i<218 else 'test')
        for i in range(n)]


def test_splits_balance_labels_and_protect_test_set():
    items=samples()
    body=Split(train=.8,val=.2,test=0,keep_test=True)
    mapping,plan=plan_split(items,body,True)
    assert plan['splits']==dict(train=174,val=44,test=127)
    assert all((mapping[i.id]=='test')==(i.split=='test') for i in items)
    assert plan_split(reversed(items),body,True)==(mapping,plan)
    other,changed=plan_split(items,body.model_copy(update={'seed':11}),True)
    assert mapping!=other and changed['preview_id']!=plan['preview_id']
    assert all(min(row[k] for k in ('train','val','test'))>0 for row in plan['classes'])
    _,full=plan_split(items,Split(),True)
    assert sum(full['splits'].values())==345
    assert abs(full['splits']['train']-345*.7)<=1


def test_groups_linked_by_slide_are_indivisible():
    items=samples(20)
    items[1].meta_json=items[0].meta_json
    items[1].slide_id=items[2].slide_id='common'
    mapping,plan=plan_split(items,Split(),False)
    assert plan['groups']==18 and plan['classes']==[]
    assert mapping['0']==mapping['1']==mapping['2']
    items[2].split='test'
    with pytest.raises(AppError,match='测试集'):
        plan_split(items,Split(train=.8,val=.2,test=0,keep_test=True),True)
    with pytest.raises(AppError):
        plan_split(items[:3],Split(),True)
    items[0].meta_json={'group_id':' '}
    with pytest.raises(AppError):
        plan_split(items,Split(),True)


def batch():
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w') as z:
        entries=[]
        for i in range(30):
            image=io.BytesIO()
            Image.new('RGB',(32,32),(i,80,91)).save(image,'PNG')
            z.writestr(f'{i}.png',image.getvalue())
            entries.append(dict(image=f'{i}.png',label='ab'[i%2],group_id=f'g{i}',
                                split='train' if i<14 else 'val' if i<24 else 'test'))
        z.writestr('manifest.json',json.dumps({'samples':entries}))
    return output.getvalue()


def test_preview_apply_stale_and_immutable_revision(lifecycle_app):
    client,db,user=lifecycle_app
    dataset=create(client)
    url=f'/api/v1/lifecycle/datasets/{dataset}'
    assert client.post(url+'/import',files={'file':('samples.zip',batch())}).status_code==201
    frozen=client.post(url+'/revisions',json={'version':'v1','preprocess':{'input_size':16,
                       'normalization':'imagenet','augment':'none'}}).json()
    def snapshot():
        return db.get(DatasetRevision,frozen['id']).manifest_json
    old=json.dumps(snapshot(),sort_keys=True)
    def read():
        return dict(db.execute(select(DatasetItem.id,DatasetItem.split).where(DatasetItem.dataset_id==dataset)).all())
    before=read()
    body=dict(train=.75,val=.25,test=0,keep_test=True,seed=23)
    for args in [dict(train=.6),dict(train=.8,val=.2,test=0),dict(keep_test=True)]:
        assert client.post(url+'/split/preview',json=args).status_code==422
    plan=client.post(url+'/split/preview',json=body).json()
    assert read()==before and plan['splits']==dict(train=18,val=6,test=6)
    request=dict(body,preview_id=plan['preview_id'])
    assert client.post(url+'/split',json={**request,'seed':98}).status_code==409
    assert read()==before
    assert client.post(url+'/split',json=request).json()==plan
    db.expire_all()
    after=read()
    assert sum(before[k]!=after[k] for k in before)==plan['changed']>0
    assert {k for k in before if before[k]=='test'}=={k for k in after if after[k]=='test'}
    assert client.get(url).json()['validation']['splits']==plan['splits']
    assert json.dumps(snapshot(),sort_keys=True)==old
    assert client.post(url+'/split',json=request).status_code==409
    assert client.post(url+'/archive',json={'archived':True}).status_code==200
    assert client.post(url+'/split/preview',json=body).status_code==409
    user.is_superuser=False
    assert client.post(url+'/split',json=request).status_code==403
