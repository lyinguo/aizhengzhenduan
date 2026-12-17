"""Administrator dataset lifecycle, layered over the existing dataset tables."""
from typing import Annotated
from pathlib import Path
import hashlib
from fastapi import APIRouter, Depends, File, UploadFile, Form, Query, Response, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile as MultipartFile
from app.services.dataset_examples import example_package, folder_zip
from app.services.dataset_format import labels, matching, preset_labels, NAMES, CUSTOM_CLASSES
from pydantic import BaseModel,Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.core.db import get_db
from app.core.deps import get_current_user,record_audit
from app.core.errors import AppError
from app.services.dataset_names import checked_name
from app.services.dataset_split import plan_split
from app.services.model_editions import model_families
from app.models.entities import Dataset,DatasetItem,User,TrainingRun,ModelVersion,Slide
from app.models.lifecycle import DatasetProfile,DatasetRevision
from app.services.dataset_versions import KINDS,profile_for,validate_dataset,import_archive,make_revision,revision_payload,root_for,batch_dir

router=APIRouter(prefix='/lifecycle',tags=['dataset-lifecycle'])
DB=Annotated[Session,Depends(get_db)]
def admin(user:Annotated[User,Depends(get_current_user)]):
    if not user.is_superuser:raise AppError('FORBIDDEN','数据及模型生命周期管理需要管理员权限',403)
    return user
Admin=Annotated[User,Depends(admin)]
def get_dataset(db,id):
    row=db.get(Dataset,id)
    if not row:raise AppError('NOT_FOUND','数据集不存在',404)
    return row
def editable(db,id):
    row=db.scalar(select(Dataset).where(Dataset.id==id).with_for_update())
    if not row:raise AppError('NOT_FOUND','数据集不存在',404)
    if row.state in {'archived','deleted'}:raise AppError('DATASET_ARCHIVED','请先恢复归档或回收站数据集',409)
    return row
def audit(db,user,action,id,detail=None):record_audit(db,actor_id=user.id,action=action,resource_type='dataset',resource_id=id,detail=detail or {})
def revision_summaries(db, dataset_id):
    # The sample manifest can be hundreds of MB. Select just the summary
    # fields, and never ask MySQL to filesort JSON documents (error 1038).
    rev = DatasetRevision
    query = select(
        rev.id, rev.dataset_id, rev.version, rev.kind, rev.state, rev.manifest_sha256,
        rev.storage_path, rev.created_at, rev.manifest_json["validation"].label("validation"),
        rev.manifest_json["preprocess"].label("preprocess"),
    ).where(rev.dataset_id == dataset_id)
    rows = sorted(db.execute(query).mappings(), key=lambda r: (r.created_at, r.id), reverse=True)
    return [{**row, "created_at": row.created_at.isoformat()} for row in rows]


def payload(db,row):
    p=profile_for(db,row)
    return {'id':row.id,'name':row.name,'description':row.description,'kind':p.kind,'task_type':KINDS[p.kind],
      'data_type':p.data_type,'source_info':p.source_info,'label_schema':p.label_schema,'state':row.state,'validation':p.validation,
      'item_count':db.query(DatasetItem).filter_by(dataset_id=row.id).count(),'created_at':str(row.created_at),'storage_path':str(root_for(row.id,p.kind)),
      'revisions':revision_summaries(db,row.id)}
class Create(BaseModel):
    name:str=Field(min_length=1,max_length=128)
    kind:str
    data_type:str=Field(default='patch',pattern='^(wsi|patch|image|annotation)$')
    description:str=''
    source_info:dict=Field(default_factory=dict)
    label_schema:list=Field(default_factory=list)
    version:str|None=Field(default=None,max_length=64,pattern=r'^[a-zA-Z0-9][a-zA-Z0-9._-]*$')


def metadata_for(body,previous=None):
    try:
        keys=labels(body.label_schema)
    except ValueError as exc:
        raise AppError("INVALID_CLASSES",str(exc),422) from exc
    info = {**(previous or {}), **body.source_info}
    if previous:
        info["imports"]=previous.get("imports",[])
    for key in ("source", "license"):
        if key in info:
            if not isinstance(info[key], str):
                raise AppError("INVALID_PROVENANCE", "数据出处和授权记录应为文字", 422)
            info[key] = info[key].strip()
    if previous and previous.get("license") and not info.get("license"):
        info["license"] = previous["license"]
    if body.version or (previous or {}).get("format_version")==2:
        info.update(format_version=2,draft_version=body.version or previous.get("draft_version", "v1"))
        if body.kind not in CUSTOM_CLASSES and KINDS[body.kind] in ("classification","instance","segmentation") and not keys:
            raise AppError("MISSING_LABELS","请填写类别表或使用预置标签",422)
        if body.kind=="tumor_heatmap" and keys and "tumor" not in keys:
            raise AppError("MISSING_TUMOR","肿瘤分析类别须包含 tumor",422)
    return info

class RevCreate(BaseModel):
    version:str=Field(min_length=1,max_length=64,pattern=r'^[a-zA-Z0-9._-]+$')
    preprocess:dict=Field(default_factory=dict)
class State(BaseModel):
    archived:bool
class Split(BaseModel):
    train:float=Field(default=.7,gt=0,lt=1)
    val:float=Field(default=.15,gt=0,lt=1)
    test:float=Field(default=.15,ge=0,lt=1)
    seed:int=42
    keep_test:bool=False
    preview_id:str|None=Field(default=None,pattern='^[0-9a-f]{64}$')
class SlideImport(BaseModel):
    slide_id:str
    label:str
    split:str=Field(default='train',pattern='^(train|val|test)$')
    group_id:str=Field(min_length=1,max_length=128)
    x:int=Field(ge=0);y:int=Field(ge=0)
    width:int=Field(ge=16,le=4096);height:int=Field(ge=16,le=4096)
    patch_size:int=Field(default=256,ge=16,le=1024)

@router.get('/categories')
def categories(db:DB,user:Admin):
    from app.routers.jobs import KIND_LABELS
    suggested=preset_labels(db)
    return {"items":[{"kind":key,"name":NAMES.get(key,KIND_LABELS[key]),"task":KINDS[key],
                      "classes":suggested.get(key,[])} for key in [*NAMES,*[k for k in KINDS if k not in NAMES]]]}
@router.get('/datasets')
def listing(db: DB, user: Admin, compact: bool = False):
    if not compact:
        return {'items': [payload(db, x) for x in db.scalars(select(Dataset).order_by(Dataset.created_at.desc()))]}

    # Count samples and versions separately to avoid multiplying rows. Do not
    # load manifests, paths or individual validation issues for the list.
    samples = select(DatasetItem.dataset_id, func.count().label("n")).group_by(DatasetItem.dataset_id).subquery()
    versions = select(DatasetRevision.dataset_id, func.count().label("n")).group_by(DatasetRevision.dataset_id).subquery()
    query = (select(Dataset.id, Dataset.name, Dataset.state, DatasetProfile.kind,
                    DatasetProfile.validation["state"].as_string().label("validation_state"),
                    DatasetProfile.validation["format_example"].as_boolean().label("format_example"),
                    func.coalesce(samples.c.n, 0).label("item_count"),
                    func.coalesce(versions.c.n, 0).label("version_count"))
             .outerjoin(DatasetProfile, DatasetProfile.dataset_id == Dataset.id)
             .outerjoin(samples, samples.c.dataset_id == Dataset.id)
             .outerjoin(versions, versions.c.dataset_id == Dataset.id)
             .order_by(Dataset.created_at.desc(), Dataset.id))
    return {"items": [{**row, "kind": row["kind"] or "tissue_semantic"} for row in db.execute(query).mappings()]}
def create_draft(body,db,user):
    if body.kind not in KINDS:raise AppError('INVALID_CATEGORY','只能使用现有功能类别',422)
    info=metadata_for(body)
    row=Dataset(name=checked_name(db,body.name,kind=body.kind),description=body.description,task_type=KINDS[body.kind],state='pending',source='upload',created_by=user.id)
    db.add(row);db.flush();db.add(DatasetProfile(dataset_id=row.id,kind=body.kind,data_type=body.data_type,source_info=info,label_schema=body.label_schema))
    audit(db,user,'dataset.lifecycle.create',row.id)
    db.flush()
    return row

@router.post('/datasets',status_code=201)
def create(body:Create,db:DB,user:Admin):
    row=create_draft(body,db,user)
    db.commit()
    return payload(db,row)


@router.get('/dataset-examples/{kind}')
def example(kind:str,db:DB,user:Admin):
    try:
        data=example_package(kind,labels(preset_labels(db).get(kind,[])))
    except ValueError as exc:
        raise AppError('EXAMPLE_UNAVAILABLE',str(exc),422) from exc
    return Response(data,media_type='application/zip',
                    headers={'Content-Disposition':f'attachment; filename="{kind}-example.zip"'})


def import_package(form,db,user):
    draft, dataset_id = form.get('draft'), form.get('dataset_id')
    files, archive = form.getlist('files'), form.get('file')
    if (bool(draft)==bool(dataset_id) or bool(files)==bool(archive) or
            any(len(form.getlist(key))>1 for key in ('draft','dataset_id','file')) or
            not all(isinstance(value,str) for value in (draft,dataset_id) if value is not None)):
        raise AppError('INVALID_PACKAGE','请选择一个文件夹或一个 ZIP 文件',422)
    try:
        if draft:
            body=Create.model_validate_json(draft)
            row=create_draft(body,db,user)
        else:
            row=editable(db,str(dataset_id))
        if archive:
            if not isinstance(archive,MultipartFile) or not (archive.filename or '').lower().endswith('.zip'):
                raise AppError('NOT_ZIP','请上传 ZIP 格式的数据包',415)
            if (archive.size or 0) > 512*1024**2:
                raise AppError('PACKAGE_TOO_LARGE','压缩包超过 512 MiB，请分批上传',413)
            count,report=import_archive(db,row,archive.file)
        else:
            if not all(isinstance(f,MultipartFile) for f in files):
                raise ValueError('请重新选择文件夹')
            with folder_zip(files) as stream:
                count,report=import_archive(db,row,stream)
        audit(db,user,'dataset.lifecycle.import',row.id,{'samples':count})
        db.commit()
        return {'id':row.id,'created':count,'validation':report}
    except ValueError as exc:
        db.rollback()
        raise AppError('INVALID_PACKAGE',str(exc)[:250],422) from exc
    except Exception:
        db.rollback()
        raise


@router.post('/dataset-packages',status_code=201)
async def package(request:Request,db:DB,user:Admin):
    # Keep the files open until the synchronous validator finishes. Creation
    # and first import share a transaction so rejected uploads leave no draft.
    if int(request.headers.get('content-length') or 0) > 520*1024**2:
        raise AppError('PACKAGE_TOO_LARGE','每批最多 512 MiB，请分批上传',413)
    async with request.form(max_files=5000,max_fields=3) as form:
        return await run_in_threadpool(import_package,form,db,user)


@router.get('/datasets/{id}')
def detail(id:str,db:DB,user:Admin):
    row=get_dataset(db,id)
    result=payload(db,row)
    profile=profile_for(db,row)
    result["matching"]=matching(db,profile,profile.validation or {})
    families = model_families(db)
    for candidate in result["matching"]["models"]:
        candidate["family"] = families.get(candidate["id"])
    for revision in result["revisions"]:
        match=matching(db,profile,revision["validation"])
        params=revision["preprocess"]
        revision["training_models"]=[m["id"] for m in match["models"] if m["trainable"]
            and m["size"]==params.get("input_size") and m["normalization"]==params.get("normalization")]
        # Both the quick link and the version tab should start on the compatible
        # built-in family, never whichever custom UUID happens to sort first.
        revision["training_models"].sort(key=lambda mid: families.get(mid, {}).get("role") != "preset")
    return result
@router.patch('/datasets/{id}')
def update(id:str,body:Create,db:DB,user:Admin):
    name=checked_name(db,body.name,id)
    row=editable(db,id);p=profile_for(db,row)
    if body.kind!=p.kind:raise AppError('CATEGORY_IMMUTABLE','数据集类别不能变更，请创建新的数据集',422)
    row.name=name;row.description=body.description;p.source_info=metadata_for(body,p.source_info);p.label_schema=body.label_schema;p.data_type=body.data_type;p.validation={};row.state='pending'
    audit(db,user,'dataset.lifecycle.update',id);db.commit();return payload(db,row)
@router.post('/datasets/{id}/import',status_code=201)
def upload(id:str,db:DB,user:Admin,file:Annotated[UploadFile,File()]):
    if not (file.filename or "").lower().endswith(".zip"):
        raise AppError("NOT_ZIP","请上传 ZIP 格式的数据包",415)
    row=editable(db,id);count,report=import_archive(db,row,file.file)
    audit(db,user,'dataset.lifecycle.import',id,{'samples':count});db.commit()
    return {'created':count,'validation':{k:v for k,v in report.items() if k!='records'}}
@router.post('/datasets/{id}/import-slide',status_code=201)
def import_slide(id:str,body:SlideImport,db:DB,user:Admin):
    from app.services.slide_io import get_reader
    from PIL import Image
    row=editable(db,id);slide=db.get(Slide,body.slide_id)
    if KINDS[profile_for(db,row).kind]!='classification':raise AppError('ANNOTATIONS_REQUIRED','该提取入口只接受已人工标注的分类区域；分割和配对任务须导入对应标注文件',422)
    import math
    if math.ceil(body.width/body.patch_size)*math.ceil(body.height/body.patch_size)>1024:raise AppError('PATCH_LIMIT','单次提取最多1024图块',422)
    if not slide or slide.state!='ready':raise AppError('SLIDE_NOT_READY','切片不存在或不可读',422)
    if body.x+body.width>slide.width0 or body.y+body.height>slide.height0:raise AppError('INVALID_ROI','提取范围超出切片',422)
    reader=get_reader(slide.source_path);root=batch_dir(row.id,profile_for(db,row).kind,'patches')
    count=0
    for y in range(body.y,body.y+body.height,body.patch_size):
        for x in range(body.x,body.x+body.width,body.patch_size):
            if count>=1024:raise AppError('PATCH_LIMIT','单次提取最多1024图块，请缩小范围',422)
            path=root/f'{x}-{y}.png';w=min(body.patch_size,body.x+body.width-x);h=min(body.patch_size,body.y+body.height-y)
            Image.fromarray(reader.read_region(x,y,w,h,0)[:,:,:3]).save(path)
            db.add(DatasetItem(dataset_id=id,slide_id=slide.id,label=body.label,split=body.split,image_path=str(path),patch_x=x,patch_y=y,patch_size=body.patch_size,
                meta_json={'group_id':body.group_id,'data_type':'patch','source_slide_sha256':slide.source_sha256,'label_source':'administrator supplied; not inferred ground truth'}));count+=1
    db.flush();row.source='slide';row.item_count=db.query(DatasetItem).filter_by(dataset_id=id).count();row.state='pending'
    validate_dataset(db,row)
    audit(db,user,'dataset.lifecycle.extract',id,{'slide_id':slide.id,'patches':count});db.commit();return {'created':count}

@router.post('/datasets/{id}/images',status_code=201)
def upload_images(id:str,db:DB,user:Admin,
                  files:Annotated[list[UploadFile],File()],
                  label:Annotated[str,Form(min_length=1,max_length=64)],
                  group_id:Annotated[str,Form(min_length=1,max_length=128)],
                  split:Annotated[str,Form(pattern='^(train|val|test)$')]='train'):
    from app.services.dataset_images import import_images
    row=editable(db,id);count,report=import_images(db,row,files,label.strip(),group_id.strip(),split)
    audit(db,user,'dataset.lifecycle.images',id,{'samples':count,'label':label,'group_id':group_id,'split':split});db.commit()
    return {'created':count,'item_count':row.item_count,'validation':{k:v for k,v in report.items() if k!='records'}}
@router.post('/datasets/{id}/validate')
def validate(id:str,db:DB,user:Admin):
    report=validate_dataset(db,editable(db,id));db.commit();return {k:v for k,v in report.items() if k!='records'}
def split_plan(db, row, body):
    items=list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id==row.id)))
    profile=db.get(DatasetProfile,row.id)
    classification=KINDS[profile.kind]=='classification' if profile else row.task_type=='classification'
    assignments,preview=plan_split(items,body,classification)
    return items,assignments,preview

@router.post('/datasets/{id}/split/preview')
def preview_split(id:str,body:Split,db:DB,user:Admin):
    return split_plan(db,editable(db,id),body)[2]

@router.post('/datasets/{id}/split')
def split(id:str,body:Split,db:DB,user:Admin):
    row=editable(db,id)
    items,assignments,preview=split_plan(db,row,body)
    if body.preview_id is not None and body.preview_id!=preview['preview_id']:
        raise AppError('STALE_SPLIT','样本或划分已变化，请重新预览后再应用',409)
    for item in items:
        item.split=assignments[item.id]
    validate_dataset(db,row)
    audit(db,user,'dataset.lifecycle.split',id,{**body.model_dump(),'splits':preview['splits']})
    db.commit()
    return preview
@router.post('/datasets/{id}/revisions',status_code=201)
def freeze(id:str,body:RevCreate,db:DB,user:Admin):
    revision=make_revision(db,editable(db,id),body.version,body.preprocess,user.id);audit(db,user,'dataset.revision.freeze',id,{'revision_id':revision.id});db.commit();return revision_payload(revision)
@router.post('/datasets/{id}/archive')
def archive(id:str,body:State,db:DB,user:Admin):
    row=get_dataset(db,id);row.state='archived' if body.archived else 'pending';audit(db,user,'dataset.archive',id,{'archived':body.archived});db.commit();return payload(db,row)
@router.post('/datasets/{id}/trash')
def trash(id:str,body:State,db:DB,user:Admin):
    row=get_dataset(db,id);row.state='deleted' if body.archived else 'pending'
    audit(db,user,'dataset.trash',id,{'deleted':body.archived});db.commit();return payload(db,row)
@router.get('/source-slides')
def source_slides(db:DB,user:Admin):
    return {'items':[{'id':s.id,'name':s.name,'width':s.width0,'height':s.height0,'project_id':s.project_id} for s in db.scalars(select(Slide).where(Slide.state=='ready'))]}
@router.get('/datasets/{id}/usage')
def usage(id:str,db:DB,user:Admin):
    get_dataset(db,id)
    from app.services.model_editions import run_identities
    runs = list(db.scalars(select(TrainingRun).where(TrainingRun.dataset_id == id)))
    names = run_identities(db, runs)
    return {'training_runs':[{**names[r.id], 'id':r.id,'created_at':str(r.created_at),'model_id':r.model_id,'name':r.name,'state':r.state,'revision_id':(r.config_json or {}).get('dataset_revision_id')} for r in runs],
     'model_versions':[{'id':v.id,'version':v.version,'status':v.status} for v in db.scalars(select(ModelVersion).where(ModelVersion.dataset_id==id))]}

@router.get("/datasets/{id}/samples")
def samples(id:str, db:DB, user:Admin, offset:int=Query(0,ge=0), limit:int=Query(12,ge=1,le=60)):
    row=get_dataset(db,id)
    query=select(DatasetItem).where(DatasetItem.dataset_id==row.id).order_by(DatasetItem.created_at,DatasetItem.id)
    results=[]
    for item in db.scalars(query.offset(offset).limit(limit)):
        m=item.meta_json or {}
        asset=next((key for key in ("mask","paired","annotation") if m.get(key+"_path")),None)
        results.append({"id":item.id,"sample_id":m.get("sample_id") or item.id,
                        "filename":m.get("filename") or Path(item.image_path).name,
                        "label":item.label,"split":item.split,"group":m.get("group_id") or item.slide_id,
                        "width":m.get("width"),"height":m.get("height"),"instances":m.get("instances"),
                        "annotation":asset,"target":m.get(str(asset)+"_path_name")})
    return {"items":results,"total":db.query(DatasetItem).filter_by(dataset_id=id).count()}


@router.get("/datasets/{id}/samples/{sample}/preview")
def preview(id:str,sample:str,db:DB,user:Admin,annotated:bool=False):
    from app.services.dataset_format import preview_png
    item=db.get(DatasetItem,sample)
    if not item or item.dataset_id!=id:
        raise AppError("SAMPLE_NOT_FOUND","样本不存在",404)
    try:
        data=preview_png(item,annotated)
    except Exception as exc:
        raise AppError("PREVIEW_UNAVAILABLE","无法生成预览，请核实原图及标注文件",422) from exc
    return Response(data,media_type="image/png",headers={"Cache-Control":"private, no-store"})
