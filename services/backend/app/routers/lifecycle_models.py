from fastapi import APIRouter
from pydantic import BaseModel,Field
from sqlalchemy import select
from app.routers.lifecycle_data import DB,Admin,audit
from app.models.entities import MLModel,ModelVersion
from app.models.lifecycle import ModelProfile
from app.core.errors import AppError
from app.services.model_catalog import sync_catalog,catalog_payload,check_version,CLASSIFIERS
from app.services.dataset_versions import KINDS
from app.services import model_editions
router=APIRouter(prefix='/lifecycle',tags=['model-lifecycle'])

class LocalLoad(BaseModel):
    directory: str = Field(min_length=1, max_length=512)
    version_id: str = Field(min_length=1, max_length=36)


@router.get("/local-presets/{kind}")
def local_config(kind: str, db: DB, user: Admin):
    from app.services.local_presets import describe
    return describe(db, kind)


@router.post("/local-presets/{kind}/load")
def local_load(kind: str, body: LocalLoad, db: DB, user: Admin):
    from app.services.local_presets import load
    return load(db, kind, body.directory, body.version_id, user.id)


class ModelCreate(BaseModel):
    name:str=Field(min_length=1,max_length=128)
    kind:str
    adapter:str
@router.get('/catalog')
def catalog(db:DB,user:Admin):
    sync_catalog(db);model_editions.index_existing(db);db.commit()
    families = model_editions.model_families(db)
    return {"items": [
        {**catalog_payload(db, db.get(MLModel, p.model_id), p), "family": families.get(p.model_id)}
        for p in db.scalars(select(ModelProfile))
    ]}
@router.get('/catalog/{id}')
def detail(id:str,db:DB,user:Admin):
    sync_catalog(db);model_editions.index_existing(db);db.commit();model=db.get(MLModel,id);profile=db.get(ModelProfile,id)
    if not model or not profile:raise AppError('NOT_FOUND','预置模型不存在',404)
    return catalog_payload(db,model,profile)
@router.post('/catalog',status_code=201)
def create(body:ModelCreate,db:DB,user:Admin):
    import uuid
    if body.kind not in KINDS or body.adapter not in CLASSIFIERS|{'lung_unet'}:raise AppError('UNSUPPORTED_ADAPTER','不支持的任务或真实适配器',422)
    task='segmentation' if body.adapter=='lung_unet' else 'classification'
    if KINDS[body.kind]!=task or body.adapter=='lung_unet' and body.kind!='lung_segmentation' or body.adapter=='pathmnist_resnet18' and body.kind!='fine_tissue':raise AppError('MODEL_TASK_MISMATCH','架构与任务类别不匹配',422)
    template=db.scalar(select(ModelProfile).where(ModelProfile.adapter==body.adapter))
    if not template:sync_catalog(db);template=db.scalar(select(ModelProfile).where(ModelProfile.adapter==body.adapter))
    if not template:raise AppError('ADAPTER_NOT_CONFIGURED','适配器尚无可用契约',422)
    original=db.get(MLModel,template.model_id)
    model=MLModel(key='custom-'+uuid.uuid4().hex[:16],name=body.name,task=task,framework='pytorch',source_url=original.source_url,license=original.license,is_pretrained=False,trainable=False)
    db.add(model);db.flush();p=ModelProfile(model_id=model.id,kind=body.kind,adapter=body.adapter,contract=dict(template.contract));db.add(p)
    audit(db,user,'model.catalog.create',model.id);db.commit();return catalog_payload(db,model,p)
@router.post('/versions/{id}/check')
def check(id:str,db:DB,user:Admin):return check_version(db,id)


class DiseaseTags(BaseModel):
    tags: list[str] = Field(max_length=20)
    expected_revision: int = Field(ge=0)


@router.get("/version-history")
def version_history(db: DB, user: Admin, compact: bool = False, edition_id: str | None = None):
    model_editions.index_existing(db)
    db.commit()
    return {"items": model_editions.history(db, compact=compact, edition_id=edition_id)}


@router.patch("/versions/{id}/disease-tags")
def update_tags(id: str, body: DiseaseTags, db: DB, user: Admin):
    tags = model_editions.set_tags(db, id, body.tags, body.expected_revision)
    from app.core.deps import record_audit
    record_audit(db, actor_id=user.id, action="model.version.tags", resource_type="model_version",
                 resource_id=id, detail={"tags": tags, "revision": body.expected_revision + 1})
    db.commit()
    return {"version_id": id, "disease_tags": tags, "tag_revision": body.expected_revision + 1}
