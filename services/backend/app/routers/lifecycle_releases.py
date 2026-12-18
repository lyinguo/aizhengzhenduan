from fastapi import APIRouter,Depends,Query
from pydantic import BaseModel,Field,ConfigDict
from sqlalchemy import select
from app.routers.lifecycle_data import DB,Admin,audit
from app.core.errors import AppError
from app.models.entities import ModelVersion,Job
from app.models.lifecycle import ModelRelease,PortalModelBinding,EvaluationRun
from app.services import model_releases as service
router=APIRouter(prefix='/lifecycle',tags=['reviewed-model-publication'])

class ReleaseCreate(BaseModel):
    model_config=ConfigDict(extra='forbid')
    kind:str
    model_version_id:str
    evaluation_id:str
    environment:str=Field(default='portal_demo',pattern='^(portal_demo|production)$')
    intended_use:str=Field(default='research',pattern='^(research|commercial)$')
    demo_slide_id:str|None=None
    notes:str=Field(default='',max_length=4000)
class Generation(BaseModel):
    expected_generation:int=Field(ge=0)
def get_release(db,id):
    row=db.get(ModelRelease,id)
    if not row:raise AppError('NOT_FOUND','发布记录不存在',404)
    return row
@router.get('/portal-models')
def portal_models(db:DB,environment:str=Query(default='portal_demo',pattern='^(portal_demo|production)$')):return service.public_bindings(db,environment)
@router.get('/model-cards')
def managed_cards(db: DB, user: Admin):
    from app.services.portal_cards import model_cards
    return model_cards(db, public=False)


@router.get('/releases')
def listing(db:DB,user:Admin):
    from app.models.entities import MLModel, TrainingRun
    from sqlalchemy.orm import load_only
    installed = service.binding_options(db)
    query = (select(ModelRelease, ModelVersion, MLModel, TrainingRun.name)
             .outerjoin(ModelVersion,ModelVersion.id==ModelRelease.model_version_id)
             .outerjoin(MLModel,MLModel.id==ModelVersion.model_id)
             .outerjoin(TrainingRun,TrainingRun.id==ModelVersion.training_run_id)
             .options(load_only(ModelVersion.version,ModelVersion.weights_sha256),load_only(MLModel.name))
             .order_by(ModelRelease.created_at.desc()).limit(200))
    result = {
        'slides':[{'id':s.id,'title':title or s.name} for s,title in db.execute(service.release_preview.sources())],
        'items':[service.release_payload(db,row,(v,m,name)) for row,v,m,name in db.execute(query)],
        'bindings':[binding for env in ('portal_demo','production')
                    for binding in service.public_bindings(db,env,installed=installed)['items']],
    }
    from app.services.model_editions import version_identities
    # Enrich the authenticated release history only, never the anonymous bindings.
    entries = result["items"] + [b["current"] for b in result["bindings"] if b["current"]]
    names = version_identities(db, (entry["model_version_id"] for entry in entries))
    for entry in entries:
        entry.update(names.get(entry["model_version_id"], {}))
    return result


@router.post('/releases',status_code=201)
def create(body:ReleaseCreate,db:DB,user:Admin):
    row=ModelRelease(**body.model_dump(exclude={'intended_use','demo_slide_id'}),created_by=user.id)
    row.checks={'demo_slide_id':body.demo_slide_id,'license':service.license_check(db,row,body.intended_use)}
    if not service.binding_for(db,row.kind,row.environment):db.add(PortalModelBinding(kind=row.kind,environment=row.environment))
    db.add(row);db.flush();audit(db,user,'release.request',row.id);db.commit();return service.release_payload(db,row)
@router.post('/releases/{id}/check')
def check(id:str,db:DB,user:Admin):
    row=get_release(db,id);result=service.smoke(db,row);row.checks={**row.checks,'preflight':result};audit(db,user,'release.check',id);db.commit();return result
@router.post('/releases/{id}/approve')
def approve(id:str,db:DB,user:Admin):
    row=get_release(db,id)
    if row.state!='pending_review':raise AppError('REVIEW_STATE','只能审核待发布申请',409)
    service.license_check(db,row,row.checks['license']['intended_use']);row.state='approved';row.approved_by=user.id;audit(db,user,'release.approve',id);db.commit();return service.release_payload(db,row)
@router.post('/releases/{id}/list')
def stage(id:str,db:DB,user:Admin):
    row=get_release(db,id)
    service.stage(db,row)
    audit(db,user,'release.list',id)
    db.commit()
    return service.release_payload(db,row)

@router.post('/releases/{id}/publish')
def publish(id:str,body:Generation,db:DB,user:Admin):
    row=get_release(db,id)
    if row.state!='listed':raise AppError('LIST_REQUIRED','请先上架通过审核的版本',409)
    binding=service.publish(db,row,body.expected_generation);audit(db,user,'release.publish',id,{'environment':row.environment,'generation':binding.generation});db.commit();return service.release_payload(db,row)
@router.post('/releases/{id}/rollback')
def rollback(id:str,body:Generation,db:DB,user:Admin):
    row=get_release(db,id);binding=service.rollback(db,row,body.expected_generation);audit(db,user,'release.rollback',id,{'generation':binding.generation});db.commit();return service.release_payload(db,row)
@router.post('/versions/{id}/archive')
def archive(id:str,db:DB,user:Admin,archived:bool=True):
    version=db.get(ModelVersion,id)
    if not version:raise AppError('NOT_FOUND','模型版本不存在',404)
    if version.source!='trained' or (version.params_json or {}).get('runtime'):raise AppError('PRESET_RESOURCE_MANAGED','原始预置权重由资源配置管理；此入口归档独立训练版本',409)
    if archived:
        active=db.scalar(select(PortalModelBinding.id).join(ModelRelease,ModelRelease.id==PortalModelBinding.release_id).where(ModelRelease.model_version_id==id))
        busy=db.scalar(select(Job.id).where(Job.model_version_id==id,Job.state.in_(['waiting_resources','queued','running','cancel_requested'])))
        evaluating=db.scalar(select(EvaluationRun.id).where(EvaluationRun.model_version_id==id,EvaluationRun.state.in_(['queued','running'])))
        if active or busy or evaluating:raise AppError('MODEL_IN_USE','当前绑定、执行或评估中的版本不能归档',409)
    latest=service.latest_evaluation(db,id)
    version.status='archived' if archived else 'evaluated' if latest and latest.state in service.COMPLETED and latest.result.get('weights_sha256')==version.weights_sha256 else 'pending_evaluation'
    audit(db,user,'model.version.archive',id,{'archived':archived});db.commit();return {'id':id,'status':version.status}

