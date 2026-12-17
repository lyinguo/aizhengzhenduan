import io
import json
import zipfile

import pytest
from PIL import Image
from test_dataset_lifecycle import lifecycle_app

ROOT = '/api/v1/lifecycle'
KINDS = ['tissue_semantic','virtual_shg','nuclei_segmentation','virtual_her2','tumor_heatmap']


def draft(client, kind, name):
    classes = next(c['classes'] for c in client.get(ROOT+'/categories').json()['items'] if c['kind']==kind)
    return {'draft':json.dumps(dict(kind=kind,name=name,label_schema=classes,version='v1'))}


def example(client, kind):
    response = client.get(ROOT+'/dataset-examples/'+kind)
    assert response.status_code==200, response.text
    return response.content


def folder(content):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        return [('files',('outer/'+name,archive.read(name))) for name in archive.namelist()]


@pytest.mark.parametrize('kind', KINDS)
@pytest.mark.parametrize('mode',['folder','zip'])
def test_examples_round_trip(lifecycle_app,kind,mode):
    client,_,_=lifecycle_app
    data=example(client,kind)
    if kind in ('tissue_semantic','tumor_heatmap'):
        from collections import Counter
        counts=Counter(path.rsplit('/',1)[0] for _,(path,_) in folder(data))
        assert len(counts) >= 6 and set(counts.values()) == {3}
    files=folder(data) if mode=='folder' else [('file',('package.zip',data))]
    res=client.post(ROOT+'/dataset-packages',data=draft(client,kind,kind),files=files)
    assert res.status_code==201,res.text
    validation=res.json()['validation']
    assert validation['state']=='ready' and validation['format_example']
    assert all(validation['splits'].values())
    url=ROOT+'/datasets/'+res.json()['id']
    detail=client.get(url).json()
    assert detail['kind']==kind and not detail['matching']['can_train']
    assert detail['source_info']['synthetic'] is True
    assert client.get(ROOT+'/datasets?compact=true').json()['items'][0]['format_example']
    assert client.post(url+'/revisions',json={'version':'v1'}).json()['error']['code']=='FORMAT_EXAMPLE'


def test_reject_files_without_orphan_draft(lifecycle_app):
    client,_,_=lifecycle_app
    kind='virtual_her2'
    args=draft(client,kind,'new')
    parts=folder(example(client,kind))
    for files in [parts[:-1], folder(example(client,'virtual_shg')),
                  parts+[('files',('../unsafe.png',b'bad'))],
                  [('files',(parts[0][1][0],b'bad'))]+parts[1:]]:
        res=client.post(ROOT+'/dataset-packages',data=args,files=files)
        assert res.status_code==422, res.text
        assert not client.get(ROOT+'/datasets').json()['items']
    assert client.post(ROOT+'/dataset-packages',data=args,files=parts).status_code==201


def test_demo_matches_six_classes_and_seven_cell_types(lifecycle_app, monkeypatch):
    from app.core.config import get_settings
    from app.services.dataset_examples import example_package
    client,_,user=lifecycle_app
    monkeypatch.setattr(get_settings(),'hovernext_profile','lizard-mitosis')
    classes=['adipose','lymphocyte','necrosis','normal','stroma','tumor']
    for kind in ['tissue_semantic','tumor_heatmap','nuclei_segmentation']:
        args=draft(client,kind,kind)
        if kind=='nuclei_segmentation':
            assert len(json.loads(args['draft'])['label_schema'])==7
            data=example(client,kind)
        else:
            data=example_package(kind,classes)
            args['draft']=json.dumps({**json.loads(args['draft']),'label_schema':classes})
        response=client.post(ROOT+'/dataset-packages',data=args,files=folder(data))
        assert response.status_code==201 and response.json()['validation']['state']=='ready'
    user.is_superuser=False
    assert client.get(ROOT+'/dataset-examples/virtual_shg').status_code==403
    assert client.post(ROOT+'/dataset-packages',data=args,files=folder(data)).status_code==403


def test_group_leakage_and_unmarked_upload(lifecycle_app):
    client,_,_=lifecycle_app
    args=draft(client,'tumor_heatmap','dataset')
    rows=[]
    for split in ['train','val','test']:
        for label in ['tumor','normal']:
            image=io.BytesIO()
            Image.new('RGB',(64,64),(50+len(rows),50,80)).save(image,'PNG')
            rows.append((split+'/'+label+'/case'+str(len(rows))+'.png',image.getvalue()))
    def upload(items):
        buf=io.BytesIO()
        with zipfile.ZipFile(buf,'w') as z:
            for name,data in items:
                z.writestr('dataset/'+name,data)
        return client.post(ROOT+'/dataset-packages',data=args,files={'file':('data.zip',buf.getvalue())})
    leak=upload(rows[:-1]+[('test/normal/case0__tile2.png',rows[-1][1])])
    assert leak.status_code==422 and 'GROUP_SPLIT_LEAKAGE' in leak.text
    response=upload(rows)
    assert response.status_code==201,response.text
    payload=response.json()
    assert not payload['validation']['format_example'] and payload['validation']['state']=='ready'
    assert client.post(ROOT+'/datasets/'+payload['id']+'/revisions',json={'version':'v1'}).status_code==201
    assert client.post(ROOT+'/dataset-packages',data={'dataset_id':payload['id']},
                       files=folder(example(client,'tumor_heatmap'))).status_code==422
