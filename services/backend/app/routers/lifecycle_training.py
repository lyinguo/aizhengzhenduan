from pathlib import Path
from fastapi import APIRouter
from pydantic import BaseModel,Field,ConfigDict
from sqlalchemy import select
from app.routers.lifecycle_data import DB,Admin,audit
from app.models.entities import MLModel,TrainingRun,ModelVersion,Dataset
from app.models.lifecycle import ModelEdition,ModelProfile,DatasetRevision
from app.core.config import get_settings
from app.core.errors import AppError
from app.services.model_catalog import sync_catalog,CLASSIFIERS
from app.services.lifecycle_training import verified_revision
from app.services.training_checks import cell_types, selection_hash
from app.services import preset_tuning as tune, training_queue
from app.services.evaluation_results import latest_results, version_status
from app.services.execution_devices import training_device_status as device_status

router=APIRouter(prefix='/lifecycle',tags=['versioned-training'])
def training_models(db):
    """Read selection metadata only. training_data and create verify the chosen files."""
    from app.services.model_editions import model_families, version_identities
    query = (select(MLModel.id, MLModel.name, MLModel.license, ModelProfile.kind,
                    ModelProfile.adapter, ModelProfile.contract)
             .join(ModelProfile, ModelProfile.model_id == MLModel.id))
    rows = db.execute(query).all()
    if not rows:
        # A fresh installation can open training before visiting the catalog.
        sync_catalog(db)
        db.commit()
        rows = db.execute(query).all()
    families = model_families(db)
    models = {}
    for mid, name, license_name, kind, adapter, contract in rows:
        if not contract.get('training_modes'):
            continue
        models[mid] = dict(id=mid, name=name, license=license_name, adapter=adapter, kind=kind,
            family=families.get(mid), versions=[], contract={k:contract[k] for k in
                ('training_modes','max_batch_size','input_size','normalization') if k in contract})
    v = ModelVersion
    versions = db.execute(select(v.id, v.model_id, v.version, v.source, v.status, v.weights_path,
        v.weights_sha256, v.params_json['lifecycle_kind'].as_string(),
        v.params_json['input_size'].as_integer(), v.params_json['normalization'].as_string())
        .where(v.model_id.in_(models), v.status!='archived')
        .order_by(v.created_at.desc(), v.id.desc())).all()
    identities = version_identities(db, (row.id for row in versions))
    latest = latest_results(db, [row.id for row in versions if row.status == 'evaluation_failed'])
    for vid, mid, version, source, status, path, digest, task, size, norm in versions:
        local = bool(path and digest and Path(path).is_file())
        models[mid]['versions'].append(dict(id=vid, version=version, source=source, status=version_status(status, latest.get(vid)),
            weights_state='registered-local' if local else 'missing',
            params=dict(lifecycle_kind=task, input_size=size, normalization=norm), **identities.get(vid, {})))
    return list(models.values())


@router.get('/training-options')
def options(db:DB,user:Admin,include_models:bool=False):
    result = {'models':training_models(db)} if include_models else {}
    return {**result,'presets':tune.preset_options(db),'devices':{name:device_status(db,name) for name in ('cpu','cuda')},'unsupported_modes':['lora'],'pause_boundary':'completed epoch with optimizer/RNG checkpoint'}
class Train(BaseModel):
    model_config=ConfigDict(extra='forbid')
    name:str=Field(min_length=1,max_length=128)
    model_id:str
    dataset_revision_id:str
    base_version_id:str|None=None
    preset_kind:str|None=None
    mode:str=Field(default='full',pattern='^(full|head|scratch)$')
    epochs:int=Field(default=3,ge=1,le=1000)
    batch_size:int=Field(default=8,ge=1,le=128)
    learning_rate:float=Field(default=.0001,gt=0,le=.1)
    optimizer:str=Field(default='adamw',pattern='^(adamw|sgd)$')
    weight_decay:float=Field(default=.0001,ge=0,le=1)
    validation_frequency:int=Field(default=1,ge=1,le=100)
    early_stopping:int=Field(default=3,ge=0,le=100)
    augment:str=Field(default='flips',pattern='^(flips|none)$')
    device:str|None=Field(default=None,pattern='^(cpu|cuda)$')
    seed:int=Field(default=42,ge=0,le=4294967295)

def run_payload(row):return {'id':row.id,'name':row.name,'model_id':row.model_id,'model_version_id':row.model_version_id,'dataset_id':row.dataset_id,
 'state':row.state,'phase':row.phase,'epoch':row.epoch,'total_epochs':row.total_epochs,'progress':row.progress,'config':row.config_json,
 'metrics':row.metrics_json,'history':row.history_json,'logs':row.logs,'artifact_dir':row.artifact_dir,'error':row.error_message,
 'created_at':str(row.created_at),'started_at':str(row.started_at) if row.started_at else None,'finished_at':str(row.finished_at) if row.finished_at else None}
def check_contract(profile,revision,manifest):
    from app.services.dataset_versions import KINDS
    validation=manifest.get('validation') or {}
    if (validation.get('state')!='ready' or validation.get('errors') or validation.get('contains_wsi')
            or manifest.get('kind')!=revision.kind or manifest.get('task')!=KINDS.get(revision.kind)):
        raise AppError('REVISION_NOT_READY','请使用已校验的训练版本',422)
    if not tune.compatible(revision.kind,profile.kind):raise AppError('DATASET_TASK_MISMATCH','模型类别与数据版本类别不匹配',422)
    prep=manifest['preprocess'];size=profile.contract['input_size']
    if prep.get('normalization')!=profile.contract['normalization'] or prep.get('input_size')!=size:raise AppError('PREPROCESS_CONTRACT_MISMATCH','数据版本尺寸/归一化不匹配模型契约',422)

def check_data(profile,revision,manifest):
    check_contract(profile,revision,manifest)
    target={'paired_image':'paired_path','instance':'annotation_path','segmentation':'mask_path'}.get(manifest['task'])
    if any(not s.get('image_path') or (target and not s['meta'].get(target)) for s in manifest['samples']):
        raise AppError('MISSING_TRAINING_DATA','样本缺少图像或对应的训练目标',422)
    if profile.adapter=='hovernext':
        parts=set()
        allowed=set(profile.contract['labels'])
        for sample in manifest['samples']:
            meta=sample['meta']
            observed=cell_types(meta['annotation_path'],meta['annotation_sha256'])
            if not observed <= allowed:
                raise AppError('INVALID_LABELS','细胞类型与模型类别不匹配',422)
            if observed:
                parts.add(sample['split'])
        if not {'train','val','test'} <= parts:
            raise AppError('NO_CELL_TARGETS','各个划分都需要有效的细胞实例',422)
    elif profile.adapter in CLASSIFIERS:
        labels=set(profile.contract.get('labels') or {s['label'] for s in manifest['samples']})
        if len(labels)<2 or (revision.kind=='tumor_heatmap' and 'tumor' not in labels):
            raise AppError('INVALID_LABELS','分类须至少两类，肿瘤分析还须包含 tumor',422)
        if any({s['label'] for s in manifest['samples'] if s['split']==part}!=labels for part in ('train','val','test')):raise AppError('SPLIT_CLASS_MISSING','每个独立划分必须覆盖相同的目标类别',422)

def check_base(db,profile,base_version_id,preset_kind,kind,*,catalog_only=False,file_hash=None):
    base=None
    digest=None
    if base_version_id:
        base=db.get(ModelVersion,base_version_id);source=db.get(ModelProfile,base.model_id) if base else None
        if not source or source.adapter!=profile.adapter or source.kind!=profile.kind:raise AppError('BASE_TASK_MISMATCH','基础版本任务或架构不匹配',422)
        if preset_kind and base.model_id!=profile.model_id:
            raise AppError('BASE_TASK_MISMATCH','本地预置版本不属于所选模型',422)
        if base.status=='archived':raise AppError('MODEL_ARCHIVED','基础权重版本已归档',409)
        if profile.adapter in tune.DENSE and not preset_kind and base.source!='trained':
            raise AppError('PRESET_REQUIRED','请先选择已加载的本地预置模型',422)
        params=base.params_json or {}
        if ((params.get('lifecycle_kind') or kind)!=kind
                or any(params.get(k) is not None and params[k]!=profile.contract.get(k)
                       for k in ('input_size','normalization'))):
            raise AppError('BASE_TASK_MISMATCH','基础权重与任务或输入要求不匹配',422)
        if not catalog_only:
            _,digest=tune.base_file(db,base,preset_kind,file_hash=file_hash)
    return base,digest


def legacy_split_labels(db, revision_id):
    """Older classifiers have totals only. Project split/label pairs, not image files."""
    import json
    from sqlalchemy import func

    doc = DatasetRevision.manifest_json
    match = DatasetRevision.id == revision_id
    if db.get_bind().dialect.name in ('mysql', 'mariadb'):
        parts, labels = db.execute(select(
            func.json_extract(doc, '$.samples[*].split'),
            func.json_extract(doc, '$.samples[*].label')).where(match)).one()
        pairs = zip(json.loads(parts), json.loads(labels), strict=True)
    else:
        samples = db.scalar(select(doc['samples']).where(match))
        pairs = ((s['split'], s['label']) for s in samples)
    result = {part: set() for part in ('train', 'val', 'test')}
    for split, label in pairs:
        result[split].add(label)
    return result


def catalog_items(db, profile, candidates):
    """Read frozen summaries only. Never authorize training from this preview."""
    rev = DatasetRevision
    doc = rev.manifest_json
    # Keep the ORDER BY on small scalar fields, outside the JSON projection.
    rows = db.execute(candidates.order_by(None).add_columns(
        rev.dataset_id, rev.version, rev.kind, rev.created_at,
        doc['kind'].as_string().label('stored_kind'), doc['task'].as_string().label('task'),
        doc['validation'].label('validation'), doc['preprocess'].label('preprocess')))
    items = []
    for row in sorted(rows, key=lambda r: (r.created_at, r.id), reverse=True):
        try:
            check_contract(profile, row, {'kind': row.stored_kind, 'task': row.task,
                'validation': row.validation, 'preprocess': row.preprocess})
            report = row.validation
            splits = {part: report['splits'][part] for part in ('train','val','test')}
            if min(splits.values()) <= 0 or sum(splits.values()) != report['samples']:
                continue
            if profile.adapter in CLASSIFIERS:
                labels = set(profile.contract.get('labels') or report['labels'])
                if len(labels) < 2 or (row.kind == 'tumor_heatmap' and 'tumor' not in labels):
                    continue
                split_labels = report.get('split_labels') or legacy_split_labels(db, row.id)
                if any(set(split_labels[part]) != labels for part in splits):
                    continue
            items.append(dict(id=row.id, dataset_id=row.dataset_id, dataset_name=row.name,
                version=row.version, splits=splits, samples=report['samples'],
                synthetic=bool(report['source'].get('synthetic'))))
        except (AppError, AttributeError, KeyError, TypeError, ValueError):
            # Older snapshots without summaries are handled by the full check.
            continue
    return {'items': items, 'pending_verification': True}


@router.get('/training-data')
def training_data(db:DB,user:Admin,model_id:str,kind:str,base_version_id:str|None=None,preset_kind:str|None=None,catalog_only:bool=False):
    # Only read candidate manifests for this task. Never send paths or sample data to the selector.
    profile=db.get(ModelProfile,model_id)
    if (not profile or not tune.compatible(kind,profile.kind)
            or profile.adapter not in CLASSIFIERS|tune.DENSE|{'lung_unet'}
            or not profile.contract.get('training_modes')):
        return {'items':[]}
    if preset_kind and (preset_kind!=kind or preset_kind not in tune.NAMES):
        return {'items':[]}
    if not base_version_id and (preset_kind or 'scratch' not in profile.contract['training_modes']):
        return {'items':[]}
    check_base(db,profile,base_version_id,preset_kind,kind,catalog_only=catalog_only,file_hash=selection_hash)
    candidates=select(DatasetRevision.id,Dataset.name).join(Dataset,DatasetRevision.dataset_id==Dataset.id).where(
        DatasetRevision.kind==kind,DatasetRevision.state=='ready',Dataset.state.notin_(['archived','deleted'])
    ).order_by(DatasetRevision.created_at.desc(),DatasetRevision.id.desc())
    if catalog_only:
        return catalog_items(db,profile,candidates)
    items=[]
    problems=[]
    for revision_id,name in db.execute(candidates).all():
        revision=db.get(DatasetRevision,revision_id)
        try:
            manifest=verified_revision(revision,file_hash=selection_hash)
            check_data(profile,revision,manifest)
        except (AppError,OSError,KeyError,TypeError,ValueError) as exc:
            # Do not expose file paths or show rejected versions as selectable.
            message = exc.message if isinstance(exc, AppError) else '请核对本地文件及标注是否完整'
            if message not in problems:
                problems.append(message)
            continue
        splits = {part: sum(s['split'] == part for s in manifest['samples'])
                  for part in ('train','val','test')}
        items.append({'id':revision.id,'dataset_id':revision.dataset_id,'dataset_name':name,
                      'version':revision.version,'splits':splits,
                      'samples':len(manifest['samples']),'synthetic':bool(manifest['validation']['source'].get('synthetic'))})
    return {'items':items, 'problems':problems if not items else []}


@router.get('/training')
def listing(db:DB,user:Admin,compact:bool=False):
    if compact:
        # One query for visible fields only. Do not deserialize histories, logs or metrics.
        r = TrainingRun
        config = r.config_json
        revision = config['dataset_revision_id'].as_string()
        rows = db.execute(select(r.id, r.name, r.model_version_id, r.state, r.phase, r.epoch,
            r.total_epochs, r.progress, revision, config['device'].as_string(),
            config['task_kind'].as_string(), config['lifecycle_kind'].as_string(),
            config['version_number'].as_string(), ModelEdition.ordinal, ModelProfile.kind)
            .outerjoin(ModelEdition, ModelEdition.run_id==r.id)
            .outerjoin(ModelProfile, ModelProfile.model_id==r.model_id)
            .where(revision.is_not(None), revision!='')
            .order_by(r.created_at.desc(), r.id.desc()))
        return {'items':[dict(id=rid, training_name=name, model_version_id=vid, state=state,
            phase=phase, epoch=epoch, total_epochs=total, progress=progress,
            kind=task or lifecycle_kind or kind, number=f'V{ordinal}' if ordinal else number,
            config=dict(dataset_revision_id=rev, device=device))
            for rid,name,vid,state,phase,epoch,total,progress,rev,device,task,lifecycle_kind,number,ordinal,kind in rows]}
    from app.services.model_editions import run_identities
    runs = [r for r in db.scalars(select(TrainingRun).order_by(TrainingRun.created_at.desc()))
            if (r.config_json or {}).get("dataset_revision_id")]
    names = run_identities(db, runs)
    return {"items": [{**run_payload(r), **names[r.id]} for r in runs]}
@router.post('/training',status_code=202)
def create(body:Train,db:DB,user:Admin):
    profile=db.get(ModelProfile,body.model_id)
    # The selected profile already carries the training contract. Avoid
    # refreshing unrelated inference history and services on each submission.
    if not profile or not profile.contract.get('training_modes'):
        sync_catalog(db)
        profile=db.get(ModelProfile,body.model_id)
    revision=db.get(DatasetRevision,body.dataset_revision_id)
    if not profile or profile.adapter not in CLASSIFIERS|tune.DENSE|{'lung_unet'}:raise AppError('TRAINING_NOT_SUPPORTED','该模型尚无真实训练适配器',422)
    manifest=verified_revision(revision,file_hash=selection_hash);dataset=db.get(Dataset,revision.dataset_id)
    if not dataset or dataset.state in {'archived','deleted'}:raise AppError('DATASET_ARCHIVED','数据集已归档、已删除或不存在',422)
    check_data(profile,revision,manifest)
    size=profile.contract['input_size']
    if body.preset_kind and body.preset_kind not in tune.NAMES:
        raise AppError('INVALID_PRESET','请从已登记的五款预置模型中选择',422)
    if body.mode not in profile.contract.get('training_modes',['head','full','scratch']):
        raise AppError('INVALID_TRAINING_MODE','该模型不支持此微调方式',422)
    if body.preset_kind and (body.preset_kind!=revision.kind or body.mode=='scratch'):
        raise AppError('INVALID_PRESET','预置微调需要同类数据和本地基础权重',422)
    if body.batch_size>profile.contract.get('max_batch_size',128):
        raise AppError('BATCH_LIMIT','批量超出当前模型的资源上限，请减小批量',422)
    if body.mode!='scratch' and not body.base_version_id:raise AppError('BASE_WEIGHTS_REQUIRED','微调必须选择真实预训练或已训练权重',422)
    if body.mode=='scratch' and body.base_version_id:raise AppError('INVALID_TRAINING_MODE','从头训练不能同时指定预训练权重',422)
    base,digest=check_base(db,profile,body.base_version_id,body.preset_kind,revision.kind)
    device = body.device or ('cuda' if device_status(db, 'cuda')['available'] else 'cpu')
    status = device_status(db, device)
    if not status['available']:
        raise AppError('DEVICE_UNAVAILABLE', status.get('reason') or '所选设备没有可用的训练进程', 422)
    config=body.model_dump(exclude={'name','model_id'});config.update(device=device,input_size=size,adapter=profile.adapter,normalization=profile.contract['normalization'],dataset_manifest_sha256=revision.manifest_sha256,pause_requested=False,
        base_weights_sha256=digest,base_version=base.version if body.base_version_id else None,
        dataset_version=revision.version,dataset_name=dataset.name,task_kind=revision.kind)
    row=TrainingRun(name=body.name,model_id=body.model_id,dataset_id=revision.dataset_id,created_by=user.id,state='queued',config_json=config,total_epochs=body.epochs)
    from app.services.model_editions import reserve
    db.add(row);db.flush()
    reserve(db,row)
    audit(db,user,'training.versioned.create',row.id,{'dataset_revision_id':revision.id});training_queue.submit(db,row);return run_payload(row)
@router.get('/training/{id}')
def detail(id:str,db:DB,user:Admin):
    row=db.get(TrainingRun,id)
    if not row:raise AppError('NOT_FOUND','训练任务不存在',404)
    from app.services.model_editions import run_identities
    return {**run_payload(row), **run_identities(db, [row])[row.id]}
@router.post('/training/{id}/{action}')
def control(id:str,action:str,db:DB,user:Admin):
    row=db.scalar(select(TrainingRun).where(TrainingRun.id==id).with_for_update())
    if not row or not (row.config_json or {}).get('dataset_revision_id'):raise AppError('NOT_FOUND','版本化训练任务不存在',404)
    if row.model_version_id:raise AppError('VERSION_FINALIZED','该版本已经生成，请新建训练任务',409)
    config=dict(row.config_json)
    if action=='pause' and row.state in {'pending_queue','queued','running'}:
        config['pause_requested']=True
        if row.state in training_queue.WAITING:row.state='paused'
    elif action=='resume' and row.state in {'paused','failed'}:
        checkpoint=get_settings().models_path/'runs'/row.id/'last.pt'
        if row.state=='failed' and not checkpoint.is_file():raise AppError('CHECKPOINT_MISSING','失败任务没有可恢复的真实检查点',409)
        config.update(pause_requested=False,resume=checkpoint.is_file());row.cancel_requested=False;row.state='queued';row.error_message=None
    elif action=='cancel' and row.state in {'pending_queue','queued','running','paused'}:
        row.cancel_requested=True
        if row.state!='running':row.state='canceled'
    else:raise AppError('INVALID_TRAINING_STATE','当前状态不支持此操作',409)
    row.config_json=config;audit(db,user,'training.'+action,id);training_queue.submit(db,row);return run_payload(row)
