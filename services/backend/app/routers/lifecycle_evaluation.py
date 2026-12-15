import json
from fastapi import APIRouter,Response
from pydantic import BaseModel,Field,ConfigDict
from sqlalchemy import select
from app.routers.lifecycle_data import DB,Admin,audit
from app.core.errors import AppError
from app.models.entities import Dataset,ModelVersion
from app.models.lifecycle import DatasetRevision,ModelProfile,EvaluationRun
from app.services.lifecycle_training import verified_revision
from app.services import preset_tuning as tune
from app.services.execution_devices import training_device_status as device_status
router=APIRouter(prefix='/lifecycle',tags=['independent-evaluation'])
class Evaluate(BaseModel):
    model_config=ConfigDict(extra='forbid')
    model_version_id:str
    dataset_revision_id:str
    baseline_version_id:str|None=None
    psnr:float=Field(default=20,ge=0,le=120)
    max_mae:float=Field(default=.15,ge=0,le=1)
    typed_pixel_accuracy:float=Field(default=.5,ge=0,le=1)
    accuracy:float=Field(default=.7,ge=0,le=1)
    macro_f1:float=Field(default=.6,ge=0,le=1)
    mean_iou:float=Field(default=.5,ge=0,le=1)
    mean_dice:float=Field(default=.6,ge=0,le=1)
    min_samples:int=Field(default=30,ge=2,le=5000)
    min_class_support:int=Field(default=1,ge=1)
    max_regression:float=Field(default=.05,ge=0,le=1)
    device:str=Field(default='cpu',pattern='^(cpu|cuda)$')
def evaluation_payload(row):return {'id':row.id,'model_version_id':row.model_version_id,'baseline_version_id':row.baseline_version_id,'dataset_revision_id':row.dataset_revision_id,'state':row.state,'policy':row.policy,'result':row.result,'error':row.error,'created_at':str(row.created_at),'finished_at':str(row.finished_at) if row.finished_at else None}
@router.get('/evaluations')
def listing(db:DB,user:Admin):
    rows=list(db.scalars(select(EvaluationRun).order_by(EvaluationRun.created_at.desc(),EvaluationRun.id.desc()).limit(100)))
    rows.sort(key=lambda r:(r.created_at,int(r.policy.get('request_sequence',0)),r.id),reverse=True)
    return {'items':[evaluation_payload(r) for r in rows]}
@router.get('/evaluation-devices')
def devices(db:DB,user:Admin):
    return {device:device_status(db,device) for device in ('cuda','cpu')}
@router.post('/evaluations',status_code=202)
def create(body:Evaluate,db:DB,user:Admin):
    version=db.scalar(select(ModelVersion).where(ModelVersion.id==body.model_version_id).with_for_update());revision=db.get(DatasetRevision,body.dataset_revision_id)
    profile=db.get(ModelProfile,version.model_id) if version else None
    if not version or not profile or profile.adapter not in tune.DENSE|{'resnet18','resnet34','mobilenet_v3_small','pathmnist_resnet18','lung_unet'}:raise AppError('EVALUATION_NOT_SUPPORTED','该模型尚无对应的独立评估适配',422)
    if version.status=='archived':raise AppError('MODEL_ARCHIVED','请先恢复模型版本',409)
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
    payload['result']={k:v for k,v in (row.result or {}).items() if k!='test_image_sha256'}
    return {**payload,'latest_id':latest.id if latest else row.id,
            'dataset_name':dataset.name if dataset else None,'dataset_version':dataset.version if dataset else None,
            'kind':dataset.kind if dataset else None,
            'model_identity':version_identities(db,[row.model_version_id]).get(row.model_version_id)}
@router.get('/evaluations/{id}/export')
def export(id:str,db:DB,user:Admin):
    row=db.get(EvaluationRun,id)
    if not row:raise AppError('NOT_FOUND','评估记录不存在',404)
    return Response(json.dumps(evaluation_payload(row),ensure_ascii=False,indent=2),media_type='application/json',headers={'Content-Disposition':f'attachment; filename="evaluation-{id}.json"'})
