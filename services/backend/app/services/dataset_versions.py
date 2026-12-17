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
from app.services.dataset_format import (CUSTOM_CLASSES, classification_labels, labels as class_keys, check_image, parse_manifest, annotate_errors,
                                          preset_labels)
from app.services.dataset_examples import directory_manifest

KINDS = {'tissue_mask':'segmentation','tissue_semantic':'classification','tumor_heatmap':'classification',
 'nuclei_segmentation':'instance','patch_index':'embedding','similar_patches':'embedding',
 'virtual_her2':'paired_image','lung_segmentation':'segmentation','virtual_shg':'paired_image','fine_tissue':'classification'}
def sha(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
    return h.hexdigest()
def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))
# Names and versions can be edited or contain path separators. Only server IDs
# and fixed model families may determine where imported files are stored.
DATASET_FOLDERS = {
    'tissue_semantic': 'tissue', 'fine_tissue': 'tissue', 'tissue_mask': 'tissue',
    'virtual_shg': 'shg', 'nuclei_segmentation': 'nuclei', 'virtual_her2': 'her2',
    'tumor_heatmap': 'tumor', 'lung_segmentation': 'tumor',
    'patch_index': 'patch_index', 'similar_patches': 'similar_patches',
}


def root_for(dataset_id, kind):
    root = get_settings().datasets_path.resolve()
    folder = DATASET_FOLDERS.get(kind)
    if (not folder or not dataset_id or dataset_id in {'.', '..', *DATASET_FOLDERS.values()}
            or '/' in dataset_id or '\\' in dataset_id or ':' in dataset_id):
        raise AppError('INVALID_PATH', '非法数据集路径', 422)
    legacy = root / dataset_id
    if legacy.is_symlink():
        raise AppError('INVALID_PATH', '非法数据集路径', 422)
    # Frozen manifests contain absolute paths. Keep all batches of a legacy
    # dataset together, including future revisions and additional uploads.
    if legacy.is_dir():
        return legacy
    target = root / folder / dataset_id
    if target.parent.is_symlink() or target.is_symlink() or target.resolve() != target:
        raise AppError('INVALID_PATH', '非法数据集路径', 422)
    return target


def batch_dir(dataset_id, kind, section):
    parent = root_for(dataset_id, kind) / section
    if parent.is_symlink() or parent.resolve() != parent:
        raise AppError('INVALID_PATH', '非法数据集批次目录', 422)
    directory = parent / uuid.uuid4().hex
    directory.mkdir(parents=True)
    return directory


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
    errors=[]; warnings=[]; hashes={}; groups={}; splits={'train':0,'val':0,'test':0}; labels={}; records=[]
    split_labels={key:set() for key in splits}
    allowed=set(class_keys(profile.label_schema or []))
    mode=KINDS[profile.kind]
    source=profile.source_info or {}
    strict=source.get("format_version")==2
    contains_wsi=False
    example_files=set()
    def check_example(kind, item):
        if kind:
            if kind != profile.kind:
                raise ValueError("示例与所选模型不匹配，请下载当前模型的示例")
            example_files.add(item.id)
    group_samples={}
    for item in items:
        meta=dict(item.meta_json or {})
        record={'id':item.id,'image_path':item.image_path,'label':item.label,'split':item.split,'meta':meta}
        asset="image"
        try:
            path=Path(item.image_path)
            wsi=meta.get('data_type')=='wsi'
            contains_wsi |= wsi
            if wsi and path.suffix.lower() not in {".tif",".tiff",".svs",".ndpi",".mrxs",".scn",".bif"}:
                raise ValueError("WSI 请使用支持的切片格式，例如 TIFF、SVS 或 NDPI")
            standard=strict or meta.get("format_version")==2
            if not wsi:
                check_example(check_image(path, target="rgb" if standard else None), item)
            width,height,pixel_hash=image_info(path,wsi)
            digest=sha(path)
            meta.update(width=width,height=height,sha256=digest,pixel_sha256=pixel_hash)
            duplicate=hashes.get(pixel_hash or digest)
            if duplicate:
                errors.append({'sample':item.id,'code':'DUPLICATE_IMAGE','other':duplicate})
            hashes[pixel_hash or digest]=item.id
            group=str(meta.get('group_id') or item.slide_id or '').strip()
            if not group:errors.append({'sample':item.id,'code':'MISSING_SOURCE_GROUP'})
            if group and group in groups and groups[group]!=item.split:
                errors.append({'sample':item.id,'code':'GROUP_SPLIT_LEAKAGE','group':group,'other':group_samples[group]})
            if group:
                groups[group]=item.split
                group_samples[group]=item.id
            if item.split not in splits:raise ValueError('划分应为 train、val 或 test')
            if mode=='classification':
                if not item.label or (allowed and item.label not in allowed):
                    raise ValueError(f"类别 {item.label or '（空）'} 不在标签表中，请修改 label 或更新类别定义")
                split_labels[item.split].add(item.label)
            if mode=='segmentation':
                asset="mask_path"
                mask=Path(meta.get(asset,''))
                check_image(mask)
                with Image.open(mask) as im:
                    arr=np.asarray(im)
                    if arr.ndim!=2 or im.size!=(width,height) or arr.dtype.kind not in "biu":
                        raise ValueError(f"请提供与原图同尺寸 {width}×{height} 的单通道整数掩码")
                    expected={int(x) for x in allowed}
                    if not expected or not set(map(int,np.unique(arr)))<=expected:
                        raise ValueError("掩码存在未声明的像素值，请按标签表重新编码")
                meta['mask_sha256']=sha(mask)
            if mode=='paired_image':
                asset="paired_path"
                paired=Path(meta.get(asset,''))
                check_example(check_image(paired,target=profile.kind if standard else None), item)
                pw,ph,pair_hash=image_info(paired)
                if (pw,ph)!=(width,height):
                    raise ValueError(f"配对图尺寸 {pw}×{ph} 不符，请配准至 {width}×{height}")
                if standard and pixel_hash==pair_hash:
                    raise ValueError("配对图与输入图像相同，请提供对应的目标染色图")
                meta['paired_sha256']=sha(paired)
            if mode=='instance':
                asset="annotation_path"
                p=Path(meta.get(asset,''))
                if p.stat().st_size>16*1024**2:
                    raise ValueError("标注超过 16 MiB，请拆分图块及对应标注")
                annotation=json.loads(p.read_text(encoding="utf-8-sig"))
                if not isinstance(annotation,dict) or not isinstance(annotation.get("instances"),list):
                    raise ValueError("请在 JSON 中提供 instances 数组")
                if standard and annotation.get("sample_id")!=meta.get("sample_id"):
                    raise ValueError("标注的 sample_id 与清单 id 不一致，请核对对应关系")
                for index,row in enumerate(annotation["instances"],1):
                    if not isinstance(row,dict):
                        raise ValueError(f"第 {index} 个实例须为含 type 和 points 的对象")
                    points=np.asarray(row.get('points',[]),dtype=float)
                    if points.ndim!=2 or points.shape[0]<3 or points.shape[1]!=2 or not np.isfinite(points).all():
                        raise ValueError(f"第 {index} 个实例请提供至少三个有效 [x,y] 坐标")
                    x,y=points.T
                    if (points<0).any() or (x>=width).any() or (y>=height).any():
                        raise ValueError(f"第 {index} 个轮廓越界，请使用 {width}×{height} 原图坐标")
                    if abs(np.dot(x,np.roll(y,1))-np.dot(y,np.roll(x,1))) < 1e-8:
                        raise ValueError(f"第 {index} 个轮廓面积为零，请修正多边形")
                    if not row.get('type') or (allowed and str(row['type']) not in allowed):
                        raise ValueError(f"第 {index} 个实例类别不符，请按类别表填写 type")
                meta['annotation_sha256']=sha(p)
                meta['instances']=len(annotation["instances"])
            splits[item.split]+=1
            labels[item.label]=labels.get(item.label,0)+1
            if isinstance(item,DatasetItem):
                item.meta_json=meta
            records.append(record)
        except Exception as exc:
            reason=str(exc) if type(exc) is ValueError else "图片或标注无法完整读取，请检查格式、文件内容及对应路径后重新导出"
            errors.append({'sample':item.id,'code':'INVALID_SAMPLE','asset':asset,'reason':reason[:240]})
    if example_files and len(example_files) != len(items):
        errors.append({'code':'MIXED_EXAMPLE','reason':'示例不能和真实图片混用，请单独创建数据集'})
    if not items:errors.append({'code':'EMPTY_DATASET'})
    if not all(splits.values()):errors.append({'code':'INDEPENDENT_SPLITS_REQUIRED'})
    if mode=='classification' and len(labels)<2:errors.append({'code':'AT_LEAST_TWO_CLASSES_REQUIRED'})
    if strict and mode=='classification' and not contains_wsi:
        for split,present in split_labels.items():
            missing=sorted((allowed or set(labels))-present)
            if missing:
                errors.append({'code':'MISSING_SPLIT_LABELS','split':split,'missing':missing,
                               'reason':f"{split} 缺少类别 {', '.join(missing)}，请补充独立来源样本"})
    if strict and profile.kind=='tumor_heatmap' and 'tumor' not in labels:
        errors.append({'code':'TUMOR_REQUIRED','reason':'肿瘤概率图需要 tumor 类别和至少一种非肿瘤类别'})
    warnings.append('来源分组由上传者提供，请核实同一患者未跨划分。')
    if mode=='paired_image':
        warnings.append('已核对配对文件与尺寸，请人工复核组织位置是否配准。')
    annotate_errors(errors,items)
    return {'state':'ready' if not errors else 'invalid','errors':errors,'warnings':warnings,'samples':len(records),
      'splits':splits,'labels':labels,'group_count':len(groups),'records':records,'kind':profile.kind,'task':mode,'source':source,
      'contains_wsi':contains_wsi,'format_example':bool(example_files),'split_labels':{k:sorted(v) for k,v in split_labels.items()}}
def validate_dataset(db,dataset):
    profile=profile_for(db,dataset);items=list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==dataset.id)))
    report=validate_items(sorted(items,key=lambda it:it.created_at),profile)
    if (profile.source_info or {}).get("format_version")==2 and profile.kind in ("nuclei_segmentation","fine_tissue","lung_segmentation"):
        expected=preset_labels(db)[profile.kind]
        if set(class_keys(profile.label_schema))!=set(expected):
            report["errors"].append({"code":"PRESET_CLASSES","reason":"请使用预置类别 " + "、".join(expected)})
            report["state"]="invalid"
    profile.validation={k:v for k,v in report.items() if k!='records'}
    dataset.state=report['state'];db.flush();return report
def check_batch(db,dataset,created):
    report=validate_dataset(db,dataset)
    if any(e['code']=='MIXED_EXAMPLE' for e in report['errors']):
        raise AppError('MIXED_EXAMPLE','示例不能和真实图片混用，请单独创建数据集',422)
    if any((item.meta_json or {}).get("format_version")==2 for item in created) or (profile_for(db,dataset).source_info or {}).get("format_version")==2:
        ids={item.id for item in created}
        issues=[e for e in report["errors"] if (e.get("sample") in ids or e.get("other") in ids) and
                e["code"] in {"INVALID_SAMPLE","DUPLICATE_IMAGE","GROUP_SPLIT_LEAKAGE","MISSING_SOURCE_GROUP"}]
        if issues:
            raise AppError("INVALID_BATCH","本批未保存，请修正后重新上传",422,{"issues":issues})
    return {k:v for k,v in report.items() if k!="records"}


def import_archive(db,dataset,stream):
    """One manifest plus image/mask/pair/instance files. Never extract arbitrary paths."""
    root=batch_dir(dataset.id,profile_for(db,dataset).kind,'imports')
    created=[]
    try:
        with zipfile.ZipFile(stream) as z:
            members=z.infolist()
            if len(members)>5000 or sum(m.file_size for m in members)>512*1024*1024:raise ValueError('ZIP 解压后最多 512 MiB、5000 项，请分批上传')
            files=set()
            for m in members:
                if "\\" in m.filename or ".." in Path(m.filename).parts or len(m.filename)>240 or ":" in m.filename:
                    raise ValueError("ZIP 路径不合法，请使用不含上级目录的短相对路径")
                if not m.is_dir():
                    if m.filename!=Path(m.filename).as_posix() or m.filename in files:
                        raise ValueError(f"ZIP 内路径重复或不规范 {m.filename}")
                    files.add(m.filename)
                target=(root/m.filename).resolve()
                if not target.is_relative_to(root.resolve()) or m.filename.startswith('/') or (m.external_attr>>16)&0o170000==0o120000:raise ValueError(f'{m.filename} 路径不安全，请使用相对路径并移除软链接')
                if m.compress_size and m.file_size/m.compress_size>500:raise ValueError(f'{m.filename} 压缩比过高，请使用存储模式重新打包')
                if not m.is_dir():
                    target.parent.mkdir(parents=True,exist_ok=True)
                    with z.open(m) as src,target.open('wb') as dst:shutil.copyfileobj(src,dst)
        # Accept a single outer folder from a desktop ZIP or a directory picker.
        base=root
        parents={name.split('/')[0] for name in files}
        if len(parents)==1 and all('/' in name for name in files):
            outer=next(iter(parents))
            if (outer not in ('train','val','test') or outer+'/manifest.json' in files
                    or all(len(Path(name).parts)==4 and Path(name).parts[1] in ('train','val','test') for name in files)):
                base=root/outer
                files={name.split('/',1)[1] for name in files}
        profile=profile_for(db,dataset)
        manifest_path=base/'manifest.json'
        flexible = profile.kind in CUSTOM_CLASSES and (profile.source_info or {}).get('format_version') == 2
        existing = class_keys(profile.label_schema or [])
        # Earlier blank drafts were initialized with all preset labels. Never
        # replace a populated dataset's schema or a user-defined category list.
        detect = flexible and (not existing or (
            not dataset.item_count and existing == class_keys(preset_labels(db)[profile.kind])
            and not db.scalar(select(DatasetItem.id).where(DatasetItem.dataset_id == dataset.id).limit(1))
        ))
        if not manifest_path.exists():
            manifest_path.write_text(canonical(directory_manifest(files,profile,detect_classes=detect)),encoding='utf-8')
        if manifest_path.stat().st_size>8*1024**2:
            raise ValueError("manifest.json 超过 8 MiB，请拆分数据包")
        manifest=json.loads(manifest_path.read_text(encoding='utf-8-sig'))
        if flexible and isinstance(manifest, dict):
            keys = classification_labels(manifest)
            if detect:
                if dataset.item_count:
                    previous = db.scalars(select(DatasetItem.label).where(
                        DatasetItem.dataset_id == dataset.id).distinct())
                    keys = class_keys(sorted(set(keys).union(previous)))
                if profile.kind == 'tumor_heatmap' and 'tumor' not in keys:
                    raise ValueError('肿瘤热图需要 tumor 标签，请明确标注肿瘤类别')
                profile.label_schema = keys
            elif not set(keys).issubset(existing):
                raise ValueError('以下类别不在当前数据集内，请核对标注或在数据集设置中添加类别：' +
                                 '、'.join(sorted(set(keys) - set(existing))))
            # A partial batch may contain just a subset. Keep established
            # ordering and check coverage against the entire dataset below.
            manifest['classes'] = profile.label_schema
        known={m.get("sample_id"):m.get("filename") for m in db.scalars(select(DatasetItem.meta_json).where(DatasetItem.dataset_id==dataset.id)) if m}
        strict,used=parse_manifest(manifest,profile,KINDS[profile.kind],known)
        if strict:
            missing=set(used)-(files-{"manifest.json"})
            if missing:
                name=sorted(missing)[0]
                raise ValueError(f"样本 {used[name]} 缺少文件 {name}，请补齐文件或修正 manifest.json 路径和大小写")
            orphan=files-{"manifest.json"}-set(used)
            if orphan:
                raise ValueError(f"{sorted(orphan)[0]} 未列入清单，请补充对应样本或移除多余文件")
        provenance=manifest.get('provenance') or {}
        if not isinstance(provenance,dict) or len(canonical(provenance))>65536:raise ValueError('INVALID_PROVENANCE')
        first_package = strict and not db.scalar(select(DatasetItem.id).where(DatasetItem.dataset_id==dataset.id).limit(1))
        for entry in manifest['samples']:
            def asset(key):
                value=entry.get(key)
                if not value:return None
                if not isinstance(value,str) or value not in files or value=="manifest.json":
                    raise ValueError(f"样本 {entry.get('id',entry.get('image'))} 找不到 {key} 文件 {str(value)[:105]}，请核对清单路径和大小写")
                target=(base/value).resolve()
                if not target.is_relative_to(root.resolve()) or not target.is_file():raise ValueError('MISSING_OR_UNSAFE_ASSET:'+key)
                return str(target)
            meta={'group_id':str(entry.get('group_id','')),'filename':entry.get('image'),'data_type':entry.get('data_type','patch')}
            meta["sample_id"]=entry.get("id") or uuid.uuid4().hex
            meta["format_version"]=2 if strict else 1
            meta["batch_id"]=root.name
            if strict:
                meta["data_type"]=profile.data_type
            if 'source_index' in entry:meta['source_index']=entry['source_index']
            image_path=asset('image')
            if entry.get('sha256') and sha(image_path)!=entry['sha256']:raise ValueError(f"{entry['image']} 摘要不匹配，请核对文件并重新计算 SHA-256")
            for field,key in [('mask_path','mask'),('paired_path','paired_image'),('annotation_path','annotation')]:
                if entry.get(key):
                    meta[field]=asset(key)
                    meta[field+"_name"]=entry[key]
            item=DatasetItem(dataset_id=dataset.id,image_path=image_path,label=str(entry.get('label','')),split=entry.get('split','train'),meta_json=meta)
            db.add(item);created.append(item)
        profile=profile_for(db,dataset)
        history=list((profile.source_info or {}).get('imports',[]))
        history.append({'manifest_sha256':sha(manifest_path),'provenance':provenance,'samples':len(created)})
        info = dict(profile.source_info or {})
        # Only the initial package can supply dataset-wide provenance.
        # A later batch cannot grant rights to earlier unlicensed samples.
        if first_package:
            for key in ("source", "license"):
                value = provenance.get(key, "").strip()
                if value and not info.get(key):
                    info[key] = value
        profile.source_info={**info,'imports':history}
        db.flush();dataset.source='upload';dataset.item_count=db.query(DatasetItem).filter_by(dataset_id=dataset.id).count()
        report=check_batch(db,dataset,created)
        if report.get('format_example'):
            profile.source_info={**profile.source_info,'synthetic':True}
            report={**report,'source':profile.source_info}
            profile.validation=report
        return len(created), report
    except Exception as exc:
        db.rollback()
        # Only this generated import directory is removed, never caller-provided paths.
        shutil.rmtree(root,ignore_errors=True)
        if isinstance(exc,AppError):raise
        message=str(exc)[:320] if isinstance(exc,ValueError) else "请检查 ZIP 是否损坏以及清单中的文件名和类型"
        if isinstance(exc,json.JSONDecodeError):message=f"manifest.json 第 {exc.lineno} 行第 {exc.colno} 列不是合法 JSON，请修正语法"
        raise AppError('DATASET_IMPORT_FAILED',message,422) from exc
def make_revision(db,dataset,version,preprocess,user_id):
    if db.scalar(select(DatasetRevision).where(DatasetRevision.dataset_id==dataset.id,DatasetRevision.version==version)):raise AppError('VERSION_EXISTS','数据集版本已存在',409)
    report=validate_dataset(db,dataset)
    if report.get('format_example'):
        raise AppError('FORMAT_EXAMPLE','合成示例只用于格式校验，请新建数据集上传真实样本。',422)
    if report['errors']:raise AppError('DATASET_INVALID','校验未通过，不能冻结训练版本',422,{'validation':profile_for(db,dataset).validation})
    if any(r['meta'].get('data_type')=='wsi' for r in report['records']):raise AppError('WSI_PATCH_EXTRACTION_REQUIRED','WSI已解析；请先通过切片区域提取接口生成带来源分组的Patch，再冻结训练版本',422)
    allowed={'input_size','patch_size','normalization','augment','label_mapping'}
    if set(preprocess)-allowed:raise AppError('INVALID_PREPROCESS','不支持的预处理参数',422)
    size=int(preprocess.get('input_size') or 0); patch=int(preprocess.get('patch_size') or 0)
    if size and not 16<=size<=2048 or patch and not 16<=patch<=2048:raise AppError('INVALID_PREPROCESS','图像或Patch尺寸超出范围',422)
    target=batch_dir(dataset.id,report['kind'],'revisions')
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
    report["split_labels"]={part:sorted({s["label"] for s in samples if s["split"]==part}) for part in ("train","val","test")}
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
    # HoVer-NeXt rasterizes original coordinates jointly with its input at read time.
    if task=='instance' and size==256 and not patch and not mapping:
        return samples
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
                    im=Image.open(origin)
                    if key=='image_path':im=im.convert('RGB')
                    im=im.crop(box)
                    if size:im=im.resize((size,size),Image.Resampling.NEAREST if key=='mask_path' else Image.Resampling.BILINEAR)
                    if key=='mask_path' and mapping:
                        arr=np.asarray(im).copy();converted=arr.copy()
                        for old,new in mapping.items():converted[arr==int(old)]=int(new)
                        im=Image.fromarray(converted)
                    suffix='.tif' if im.mode in ('F','I','I;16B') else '.png'
                    path=root/f'{sample["id"]}-{x}-{y}-{key}{suffix}';im.save(path)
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
