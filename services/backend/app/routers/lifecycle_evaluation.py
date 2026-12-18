import json
from pathlib import Path
from fastapi import APIRouter,Response
from pydantic import BaseModel,Field,ConfigDict,model_validator
from app.services.evaluation_results import evaluation_state, execution_options, report_values, latest_results, version_status
from sqlalchemy import select
from app.routers.lifecycle_data import DB,Admin,audit
from app.core.errors import AppError
from app.models.entities import Dataset,ModelVersion
from app.models.lifecycle import DatasetRevision,ModelProfile,EvaluationRun
from app.services.lifecycle_training import verified_revision
from app.services.model_editions import version_identities
from app.services.training_checks import selection_hash
from app.services import preset_tuning as tune
from app.services.execution_devices import training_device_status as device_status
router=APIRouter(prefix='/lifecycle',tags=['independent-evaluation'])
class Evaluate(BaseModel):
    model_config=ConfigDict(extra='forbid')
    model_version_id:str
    dataset_revision_id:str
    baseline_version_id:str|None=None
    device:str=Field(default='cpu',pattern='^(cpu|cuda)$')

    @model_validator(mode='before')
    @classmethod
    def ignore_retired_limits(cls, data):
        # Older browser tabs may still send the old form. Keep rejecting unknown fields.
        return execution_options(data) if isinstance(data, dict) else data


def evaluation_payload(row):
    return dict(id=row.id, model_version_id=row.model_version_id, baseline_version_id=row.baseline_version_id,
                dataset_revision_id=row.dataset_revision_id, state=evaluation_state(row.state),
                policy=execution_options(row.policy), result=report_values(row.result), error=row.error,
                created_at=str(row.created_at), finished_at=str(row.finished_at) if row.finished_at else None)

@router.get('/evaluations')
def listing(db:DB,user:Admin,compact:bool=False,latest_only:bool=False):
    if latest_only:
        # The 100-row history page may omit valid versions. Use the same order as release checks.
        return {"items": [dict(model_version_id=vid, **row) for vid, row in latest_results(db).items()]}
    if compact:
        r = EvaluationRun
        query = select(r.id, r.model_version_id, r.dataset_revision_id, r.state,
                       r.created_at, r.policy, r.result['progress'].label('progress')
                       ).order_by(r.created_at.desc(), r.id.desc()).limit(100)
        items = [{**dict(row), "created_at":str(row.created_at),
                  "result":{"progress":row.progress}} for row in db.execute(query).mappings()]
        for item in items:
            item.pop('progress')
            item['state'] = evaluation_state(item['state'])
            item['policy'] = execution_options(item['policy'])
        items.sort(key=lambda x:(x["created_at"],int(x["policy"].get("request_sequence",0)),x["id"]),reverse=True)
        return {"items":items}
    rows=list(db.scalars(select(EvaluationRun).order_by(EvaluationRun.created_at.desc(),EvaluationRun.id.desc()).limit(100)))
    rows.sort(key=lambda r:(r.created_at,int(r.policy.get('request_sequence',0)),r.id),reverse=True)
    return {'items':[evaluation_payload(r) for r in rows]}
@router.get('/evaluation-devices')
def devices(db:DB,user:Admin):
    return {device:device_status(db,device) for device in ('cuda','cpu')}


@router.get('/evaluation-options')
def evaluation_options(db: DB, user: Admin):
    """One read-only form snapshot. No model loading, history indexing or file hashing."""
    models = {}
    v = ModelVersion
    params = v.params_json
    versions = db.execute(select(
        v.id, v.model_id, v.version, v.source, v.status, v.weights_path, v.weights_sha256,
        params['lifecycle_kind'].as_string().label('kind'),
        params['dataset_revision_id'].as_string().label('revision_id'),
        params['labels'].label('labels'),
    ).order_by(v.created_at.desc(), v.id.desc())).all()
    identities = version_identities(db, (row.id for row in versions))
    for model in db.scalars(select(ModelProfile)):
        contract = model.contract or {}
        models[model.model_id] = dict(id=model.model_id, kind=model.kind, adapter=model.adapter,
            contract=dict(training_modes=contract.get('training_modes') or [],
                          input_size=contract.get('input_size'), normalization=contract.get('normalization')),
            versions=[])
    latest = latest_results(db, [row.id for row in versions if row.status == 'evaluation_failed'])
    for row in versions:
        model = models.get(row.model_id)
        if not model:
            continue
        local = row.weights_path and row.weights_sha256 and Path(row.weights_path).is_file()
        model['versions'].append(dict(id=row.id, version=row.version, source=row.source, status=version_status(row.status, latest.get(row.id)),
            weights_state='registered-local' if local else 'missing',
            params=dict(lifecycle_kind=row.kind, dataset_revision_id=row.revision_id, labels=row.labels),
            **identities.get(row.id, {})))

    rev = DatasetRevision
    report = rev.manifest_json['validation']
    prep = rev.manifest_json['preprocess']
    query = select(rev.id, rev.version, rev.dataset_id, rev.kind, Dataset.name,
        report['state'].as_string().label('validation_state'), report['task'].as_string().label('task'),
        report['contains_wsi'].label('contains_wsi'), report['errors'].label('errors'),
        report['labels'].label('labels'), report['split_labels']['test'].label('test_labels'),
        prep['normalization'].as_string().label('normalization'),
        prep['input_size'].as_integer().label('input_size'), rev.created_at
    ).join(Dataset, Dataset.id == rev.dataset_id).where(
        rev.state == 'ready', Dataset.state.notin_(['archived', 'deleted']))
    datasets = {}
    for row in sorted(db.execute(query), key=lambda r: (r.created_at, r.id), reverse=True):
        if row.validation_state != 'ready' or row.contains_wsi or row.errors:
            continue
        data = datasets.setdefault(row.dataset_id, dict(name=row.name, revisions=[]))
        data['revisions'].append(dict(id=row.id, version=row.version, kind=row.kind, state='ready',
            validation=dict(state='ready', task=row.task, labels=row.labels,
                            split_labels=dict(test=row.test_labels)),
            preprocess=dict(input_size=row.input_size, normalization=row.normalization)))
    active = db.scalars(select(EvaluationRun.model_version_id).where(
        EvaluationRun.state.in_(['running', 'queued']))).all()
    return dict(models=list(models.values()), datasets=list(datasets.values()),
                devices=devices(db, user), active_versions=active)


@router.post('/evaluations',status_code=202)
def create(body:Evaluate,db:DB,user:Admin):
    version=db.scalar(select(ModelVersion).where(ModelVersion.id==body.model_version_id).with_for_update());revision=db.get(DatasetRevision,body.dataset_revision_id)
    profile=db.get(ModelProfile,version.model_id) if version else None
    if not version or not profile or profile.adapter not in tune.DENSE|{'resnet18','resnet34','mobilenet_v3_small','pathmnist_resnet18','lung_unet'}:raise AppError('EVALUATION_NOT_SUPPORTED','该模型尚无对应的独立评估适配',422)
    if version.status=='archived':raise AppError('MODEL_ARCHIVED','请先恢复模型版本',409)
    dataset = db.get(Dataset, revision.dataset_id) if revision else None
    if not dataset or dataset.state in ('archived','deleted') or revision.state != 'ready':
        raise AppError('REVISION_NOT_READY','测试数据版本不可用，请重新选择',422)
    try:
        valid = version.weights_path and version.weights_sha256 and selection_hash(version.weights_path) == version.weights_sha256
    except OSError:
        valid = False
    if not valid:
        raise AppError('WEIGHTS_NOT_VERIFIED','所选权重缺失或哈希不匹配，请在模型库检查',422)
    manifest=verified_revision(revision)
    if profile.adapter in tune.DENSE and version.source!='trained':
        raise AppError('TRAINED_VERSION_REQUIRED','请选择微调后的版本，系统将自动对照原始权重',422)
    expected=(version.params_json or {}).get('lifecycle_kind',profile.kind)
    if revision.kind!=expected:raise AppError('EVALUATION_TASK_MISMATCH','评估数据与模型任务类别不符',422)
    if any(manifest['preprocess'].get(key)!=profile.contract.get(key) for key in ('input_size','normalization')):raise AppError('PREPROCESS_CONTRACT_MISMATCH','评估数据预处理不符合模型契约',422)
    if db.scalar(select(EvaluationRun.id).where(EvaluationRun.model_version_id==version.id,EvaluationRun.state.in_(['queued','running']))):raise AppError('EVALUATION_ACTIVE','该版本已有进行中的评估',409)
    if body.baseline_version_id:
        base=db.get(ModelVersion,body.baseline_version_id);bp=db.get(ModelProfile,base.model_id) if base else None
        if not bp or bp.kind!=profile.kind or bp.adapter!=profile.adapter:raise AppError('BASE_TASK_MISMATCH','对照模型类别或架构不一致',422)
    if not any(s['split']=='test' for s in manifest['samples']):
        raise AppError('EMPTY_INDEPENDENT_TEST_SET','该数据集没有独立测试样本',422)
    if not device_status(db,body.device)['available']:raise AppError('DEVICE_UNAVAILABLE','评估设备不可用',422)
    prior=list(db.scalars(select(EvaluationRun.policy).where(EvaluationRun.model_version_id==version.id)))
    policy=body.model_dump(exclude={'model_version_id','dataset_revision_id','baseline_version_id'});policy['request_sequence']=max([int(p.get('request_sequence',0)) for p in prior]+[0])+1
    progress=dict(phase='queued',current=0,baseline=0,
                  test_samples=sum(s['split']=='test' for s in manifest['samples']),
                  compare=bool((version.params_json or {}).get('initial_checkpoint_path') or body.baseline_version_id))
    row=EvaluationRun(model_version_id=version.id,dataset_revision_id=revision.id,baseline_version_id=body.baseline_version_id,policy=policy,created_by=user.id,result={'progress':progress})
    db.add(row);db.flush();audit(db,user,'evaluation.create',row.id);db.commit();return evaluation_payload(row)
@router.get('/evaluations/{id}')
def detail(id:str,db:DB,user:Admin):
    row=db.get(EvaluationRun,id)
    if not row:raise AppError('NOT_FOUND','评估记录不存在',404)
    from app.services.model_editions import version_identities
    from app.services.model_releases import latest_evaluation
    dataset=db.execute(select(Dataset.name,DatasetRevision.version,DatasetRevision.kind)
        .select_from(DatasetRevision).outerjoin(Dataset,Dataset.id==DatasetRevision.dataset_id)
        .where(DatasetRevision.id==row.dataset_revision_id)).first()
    latest=latest_evaluation(db,row.model_version_id)
    payload=evaluation_payload(row)
    # Keep sample hashes available in the full export, out of the polling response.
    payload['result']={k:v for k,v in payload['result'].items() if k!='test_image_sha256'}
    return {**payload,'latest_id':latest.id if latest else row.id,
            'dataset_name':dataset.name if dataset else None,'dataset_version':dataset.version if dataset else None,
            'kind':dataset.kind if dataset else None,
            'model_identity':version_identities(db,[row.model_version_id]).get(row.model_version_id)}
@router.get('/evaluations/{id}/export')
def export(id:str,db:DB,user:Admin):
    row=db.get(EvaluationRun,id)
    if not row:raise AppError('NOT_FOUND','评估记录不存在',404)
    return Response(json.dumps(evaluation_payload(row),ensure_ascii=False,indent=2),media_type='application/json',headers={'Content-Disposition':f'attachment; filename="evaluation-{id}.json"'})
