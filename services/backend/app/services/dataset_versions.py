"""Validated, immutable dataset snapshots. Files are copied, not mutable pointers."""
from __future__ import annotations
import hashlib, io, json, random, shutil, uuid, zipfile
from pathlib import Path
import numpy as np
from PIL import Image
from sqlalchemy import select
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import Dataset, DatasetItem, TrainingRun, ModelVersion
from app.models.lifecycle import DatasetProfile, DatasetRevision

KINDS = {'tissue_mask':'segmentation','tissue_semantic':'classification','tumor_heatmap':'classification',
 'nuclei_segmentation':'instance','patch_index':'embedding','similar_patches':'embedding',
 'virtual_her2':'paired_image','lung_segmentation':'segmentation','virtual_shg':'paired_image','fine_tissue':'classification'}
def sha(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
    return h.hexdigest()
def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))
def root_for(dataset_id):
    root=get_settings().datasets_path.resolve(); target=(root/dataset_id).resolve()
    if target.parent!=root:raise AppError('INVALID_PATH','非法数据集路径',422)
    return target
def profile_for(db,dataset):
    profile=db.get(DatasetProfile,dataset.id)
    if not profile:
        profile=DatasetProfile(dataset_id=dataset.id,kind='tissue_semantic',data_type='patch',
          source_info={'source':dataset.source,'license':'synthetic' if dataset.source=='sample' else '', 'synthetic':dataset.source=='sample'})
        db.add(profile);db.flush()
    return profile
def image_info(path,wsi=False):
    if wsi:
        from app.services.slide_io import get_reader
        reader=get_reader(str(path)); meta=reader.metadata();reader.read_region(0,0,min(64,meta.width0),min(64,meta.height0),0)
        return meta.width0,meta.height0,None
    with Image.open(path) as im:
        im.load(); arr=np.asarray(im.convert('RGB'))
        return im.width,im.height,hashlib.sha256(arr.tobytes()+str(arr.shape).encode()).hexdigest()
def validate_items(items,profile):
    errors=[];warnings=[]; hashes={}; groups={};splits={'train':0,'val':0,'test':0};labels={};records=[]
    schema=profile.label_schema or []
    allowed={str(v['key'] if isinstance(v,dict) else v) for v in schema}
    mode=KINDS[profile.kind]
    for item in items:
        meta=dict(item.meta_json or {}); record={'id':item.id,'image_path':item.image_path,'label':item.label,'split':item.split,'meta':meta}
        try:
            path=Path(item.image_path)
            width,height,pixel_hash=image_info(path,meta.get('data_type')=='wsi')
            digest=sha(path); meta.update(width=width,height=height,sha256=digest,pixel_sha256=pixel_hash)
            duplicate=hashes.get(pixel_hash or digest)
            if duplicate: errors.append({'sample':item.id,'code':'DUPLICATE_IMAGE','other':duplicate})
            hashes[pixel_hash or digest]=item.id
            group=str(meta.get('group_id') or item.slide_id or '')
            if not group:errors.append({'sample':item.id,'code':'MISSING_SOURCE_GROUP'})
            if group and group in groups and groups[group]!=item.split:errors.append({'sample':item.id,'code':'GROUP_SPLIT_LEAKAGE','group':group})
            if group:groups[group]=item.split
            if item.split not in splits:raise ValueError('INVALID_SPLIT')
            splits[item.split]+=1;labels[item.label]=labels.get(item.label,0)+1
            if mode=='classification' and (not item.label or (allowed and item.label not in allowed)):raise ValueError('LABEL_SCHEMA_MISMATCH')
            if mode=='segmentation':
                mask=Path(meta.get('mask_path',''))
                with Image.open(mask) as im:
                    arr=np.asarray(im);im.load()
                    if arr.ndim!=2 or im.size!=(width,height):raise ValueError('MASK_SHAPE_MISMATCH')
                    values=set(map(int,np.unique(arr)))
                    expected={int(x) for x in allowed}
                    if not expected or not values<=expected:raise ValueError('MASK_LABEL_MISMATCH')
                meta['mask_sha256']=sha(mask)
            if mode=='paired_image':
                paired=Path(meta.get('paired_path',''));pw,ph,_=image_info(paired)
                if (pw,ph)!=(width,height):raise ValueError('PAIRED_IMAGE_SHAPE_MISMATCH')
                meta['paired_sha256']=sha(paired)
            if mode=='instance':
                p=Path(meta.get('annotation_path',''));annotation=json.loads(p.read_text())
                for row in annotation.get('instances',[]):
                    points=np.asarray(row.get('points',[]),dtype=float)
                    if points.ndim!=2 or points.shape[0]<3 or points.shape[1]!=2 or not np.isfinite(points).all():raise ValueError('INVALID_INSTANCE_POLYGON')
                    if (points<0).any() or (points[:,0]>=width).any() or (points[:,1]>=height).any():raise ValueError('INSTANCE_OUTSIDE_IMAGE')
                    if allowed and str(row.get('type')) not in allowed:raise ValueError('INSTANCE_LABEL_MISMATCH')
                if 'instances' not in annotation:raise ValueError('MISSING_INSTANCE_ANNOTATIONS')
                meta['annotation_sha256']=sha(p)
            record['meta']=meta;records.append(record)
        except Exception as exc:errors.append({'sample':item.id,'code':'INVALID_SAMPLE','reason':str(exc)[:180]})
    if not items:errors.append({'code':'EMPTY_DATASET'})
    if not all(splits.values()):errors.append({'code':'INDEPENDENT_SPLITS_REQUIRED'})
    if mode=='classification' and len(labels)<2:errors.append({'code':'AT_LEAST_TWO_CLASSES_REQUIRED'})
    source=profile.source_info or {}
    if not source.get('source') or not source.get('license'):errors.append({'code':'SOURCE_AND_LICENSE_REQUIRED'})
    warnings.append('分组隔离依据上传者提供的来源分组；未经患者身份核验，不构成患者独立性或临床验证。')
    return {'state':'ready' if not errors else 'invalid','errors':errors,'warnings':warnings,'samples':len(records),
      'splits':splits,'labels':labels,'group_count':len(groups),'records':records,'kind':profile.kind,'task':mode,'source':source}
def validate_dataset(db,dataset):
    profile=profile_for(db,dataset);items=list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==dataset.id)))
    report=validate_items(items,profile);profile.validation={k:v for k,v in report.items() if k!='records'}
    dataset.state=report['state'];db.flush();return report
def import_archive(db,dataset,stream):
    """One manifest plus image/mask/pair/instance files. Never extract arbitrary paths."""
    root=root_for(dataset.id)/'imports'/uuid.uuid4().hex;root.mkdir(parents=True)
    created=[]
    try:
        with zipfile.ZipFile(stream) as z:
            members=z.infolist()
            if len(members)>5000 or sum(m.file_size for m in members)>512*1024*1024:raise ValueError('ARCHIVE_LIMIT_EXCEEDED')
            for m in members:
                target=(root/m.filename).resolve()
                if not target.is_relative_to(root.resolve()) or m.filename.startswith('/') or (m.external_attr>>16)&0o170000==0o120000:raise ValueError('UNSAFE_ARCHIVE_PATH')
                if m.compress_size and m.file_size/m.compress_size>500:raise ValueError('ARCHIVE_COMPRESSION_LIMIT')
                if not m.is_dir():
                    target.parent.mkdir(parents=True,exist_ok=True)
                    with z.open(m) as src,target.open('wb') as dst:shutil.copyfileobj(src,dst)
        if not (root/'manifest.json').is_file():raise ValueError('ZIP根目录缺少manifest.json；普通分类图片可使用直接上传图片入口。')
        manifest=json.loads((root/'manifest.json').read_text(encoding='utf-8'))
        provenance=manifest.get('provenance') or {}
        if not isinstance(provenance,dict) or len(canonical(provenance))>65536:raise ValueError('INVALID_PROVENANCE')
        for entry in manifest['samples']:
            def asset(key):
                value=entry.get(key)
                if not value:return None
                target=(root/value).resolve()
                if not target.is_relative_to(root.resolve()) or not target.is_file():raise ValueError('MISSING_OR_UNSAFE_ASSET:'+key)
                return str(target)
            meta={'group_id':str(entry.get('group_id','')),'filename':entry.get('image'),'data_type':entry.get('data_type','patch')}
            if 'source_index' in entry:meta['source_index']=entry['source_index']
            image_path=asset('image')
            if entry.get('sha256') and sha(image_path)!=entry['sha256']:raise ValueError('DECLARED_IMAGE_HASH_MISMATCH')
            for field,key in [('mask_path','mask'),('paired_path','paired_image'),('annotation_path','annotation')]:
                if entry.get(key):meta[field]=asset(key)
            item=DatasetItem(dataset_id=dataset.id,image_path=image_path,label=str(entry.get('label','')),split=entry.get('split','train'),meta_json=meta)
            db.add(item);created.append(item)
        profile=profile_for(db,dataset)
        history=list((profile.source_info or {}).get('imports',[]))
        history.append({'manifest_sha256':sha(root/'manifest.json'),'provenance':provenance,'samples':len(created)})
        profile.source_info={**(profile.source_info or {}),'imports':history}
        db.flush();dataset.source='upload';dataset.item_count=db.query(DatasetItem).filter_by(dataset_id=dataset.id).count()
        return len(created)
    except Exception as exc:
        # Only this generated import directory is removed, never caller-provided paths.
        if root.parent==root_for(dataset.id)/'imports':shutil.rmtree(root,ignore_errors=True)
        raise AppError('DATASET_IMPORT_FAILED',str(exc)[:240],422) from exc
def make_revision(db,dataset,version,preprocess,user_id):
    if db.scalar(select(DatasetRevision).where(DatasetRevision.dataset_id==dataset.id,DatasetRevision.version==version)):raise AppError('VERSION_EXISTS','数据集版本已存在',409)
    report=validate_dataset(db,dataset)
    if report['errors']:raise AppError('DATASET_INVALID','校验未通过，不能冻结训练版本',422,{'validation':profile_for(db,dataset).validation})
    if any(r['meta'].get('data_type')=='wsi' for r in report['records']):raise AppError('WSI_PATCH_EXTRACTION_REQUIRED','WSI已解析；请先通过切片区域提取接口生成带来源分组的Patch，再冻结训练版本',422)
    allowed={'input_size','patch_size','normalization','augment','label_mapping'}
    if set(preprocess)-allowed:raise AppError('INVALID_PREPROCESS','不支持的预处理参数',422)
    size=int(preprocess.get('input_size') or 0); patch=int(preprocess.get('patch_size') or 0)
    if size and not 16<=size<=2048 or patch and not 16<=patch<=2048:raise AppError('INVALID_PREPROCESS','图像或Patch尺寸超出范围',422)
    target=root_for(dataset.id)/'revisions'/uuid.uuid4().hex;target.mkdir(parents=True)
    samples=[]
    for record in report.pop('records'):
        paths=[('image_path','sha256'),('mask_path','mask_sha256'),('paired_path','paired_sha256'),('annotation_path','annotation_sha256')]
        for key,hash_key in paths:
            origin=record.get(key) if key=='image_path' else record['meta'].get(key)
            if not origin:continue
            destination=target/(record['id']+'-'+key+Path(origin).suffix)
            shutil.copyfile(origin,destination)
            if sha(destination)!=record['meta'].get(hash_key):raise AppError('DATA_CHANGED','文件在冻结时发生变化，请重新校验',409)
            if key=='image_path':record[key]=str(destination)
            else:record['meta'][key]=str(destination)
        samples.append(record)
    samples=preprocess_samples(target,samples,preprocess,report['task'])
    processed_hashes={}
    for sample in samples:
        _,_,digest=image_info(sample['image_path'])
        if digest in processed_hashes:raise AppError('PREPROCESS_DUPLICATE','预处理后出现重复图像，请去重后重新冻结',422,{'first':processed_hashes[digest],'second':sample['id']})
        processed_hashes[digest]=sample['id']
    report['samples']=len(samples);report['splits']={key:sum(x['split']==key for x in samples) for key in ('train','val','test')}
    report['labels']={key:sum(x['label']==key for x in samples) for key in sorted({x['label'] for x in samples})}
    manifest={'schema_version':1,'kind':report['kind'],'task':report['task'],'samples':samples,'validation':report,'preprocess':preprocess}
    digest=hashlib.sha256(canonical(manifest).encode()).hexdigest()
    (target/'manifest.json').write_text(canonical(manifest),encoding='utf-8')
    revision=DatasetRevision(dataset_id=dataset.id,version=version,kind=report['kind'],manifest_sha256=digest,manifest_json=manifest,storage_path=str(target),created_by=user_id)
    db.add(revision);db.flush();return revision
def preprocess_samples(root,samples,config,task):
    """Aligned crops and transforms; tensor normalization/augmentation occur in training."""
    size=int(config.get('input_size') or 0);patch=int(config.get('patch_size') or 0);mapping=config.get('label_mapping') or {}
    if config.get('normalization','imagenet') not in {'imagenet','minus_one_one','unit','none'}:raise AppError('INVALID_NORMALIZATION','不支持的归一化',422)
    if config.get('augment','flips') not in {'flips','none'}:raise AppError('INVALID_AUGMENTATION','仅支持已实现的翻转增强或不增强',422)
    if task=='instance' and (size or patch):raise AppError('INSTANCE_TRANSFORM_UNSUPPORTED','实例标注不能按图片坐标直接缩放；请使用原始实例数据，当前不开放未经实现的实例变换',422)
    output=[]
    for sample in samples:
        image=Image.open(sample['image_path']).convert('RGB');w,h=image.size
        for y in range(0,h,patch or h):
            for x in range(0,w,patch or w):
                if len(output)>=5000:raise AppError('PATCH_LIMIT','单版本最多5000图块，请分批建立数据集',422)
                record={**sample,'meta':dict(sample['meta'])};record['meta']['original_image_sha256']=record['meta']['sha256']
                box=(x,y,min(w,x+(patch or w)),min(h,y+(patch or h)))
                for key,hash_key in [('image_path','sha256'),('mask_path','mask_sha256'),('paired_path','paired_sha256')]:
                    origin=sample['image_path'] if key=='image_path' else sample['meta'].get(key)
                    if not origin:continue
                    im=Image.open(origin);im=im.convert('RGB') if key!='mask_path' else im
                    im=im.crop(box)
                    if size:im=im.resize((size,size),Image.Resampling.NEAREST if key=='mask_path' else Image.Resampling.BILINEAR)
                    if key=='mask_path' and mapping:
                        arr=np.asarray(im).copy();converted=arr.copy()
                        for old,new in mapping.items():converted[arr==int(old)]=int(new)
                        im=Image.fromarray(converted)
                    path=root/f'{sample["id"]}-{x}-{y}-{key}.png';im.save(path)
                    if key=='image_path':record[key]=str(path)
                    else:record['meta'][key]=str(path)
                    record['meta'][hash_key]=sha(path)
                record['id']=f'{sample["id"]}:{x}:{y}';record['meta']['crop']={'x':x,'y':y,'width':box[2]-x,'height':box[3]-y}
                if task=='classification':record['label']=str(mapping.get(record['label'],record['label']))
                output.append(record)
    return output
def revision_payload(row):return {'id':row.id,'dataset_id':row.dataset_id,'version':row.version,'kind':row.kind,'state':row.state,
 'manifest_sha256':row.manifest_sha256,'storage_path':row.storage_path,'validation':row.manifest_json['validation'],
 'preprocess':row.manifest_json['preprocess'],'created_at':row.created_at.isoformat()}
