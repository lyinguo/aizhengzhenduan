"""Reviewed, evaluated releases and isolated portal/production bindings."""
from pathlib import Path
import hashlib,json
import numpy as np
from PIL import Image
from sqlalchemy import select
from app.core.errors import AppError
from app.models.entities import ModelVersion,MLModel,TrainingRun
from app.models.lifecycle import EvaluationRun,DatasetRevision,ModelProfile,ModelRelease,PortalModelBinding,ModelEdition
from app.services.dataset_versions import sha
from app.services.lifecycle_training import verified_revision,load_trained,VersionedSamples
from app.services.model_catalog import check_version

from app.services import preset_tuning as tune, release_preview

SUPPORTED={'tissue_semantic','tumor_heatmap','fine_tissue','lung_segmentation'}

def latest_evaluation(db,version_id):
    rows=list(db.execute(select(EvaluationRun.id,EvaluationRun.policy,EvaluationRun.created_at).where(EvaluationRun.model_version_id==version_id)))
    row=max(rows,key=lambda r:(int(r.policy.get('request_sequence',0)),r.created_at,r.id)) if rows else None
    return db.get(EvaluationRun,row.id) if row else None

def release_requirements(db,release,require_latest=True):
    version=db.get(ModelVersion,release.model_version_id);profile=db.get(ModelProfile,version.model_id) if version else None
    evaluation=latest_evaluation(db,release.model_version_id) if require_latest else db.get(EvaluationRun,release.evaluation_id)
    if not profile or not tune.compatible(release.kind,profile.kind) or (version.params_json or {}).get('lifecycle_kind',profile.kind)!=release.kind or (release.kind not in SUPPORTED and not (release.environment=='portal_demo' and release.kind in tune.SPECS and profile.adapter==tune.SPECS[release.kind][0])):raise AppError('RELEASE_TASK_MISMATCH','任务类别或推理适配不匹配',422)
    labels=(version.params_json or {}).get('labels') or profile.contract.get('labels') or []
    if release.kind=='fine_tissue':
        from app.services.analysis.fine_tissue import LABELS
        if labels!=LABELS:raise AppError('LABEL_CONTRACT_MISMATCH','九类组织显示契约不匹配，不能上架',422)
    if release.kind=='tumor_heatmap' and 'tumor' not in labels:raise AppError('LABEL_CONTRACT_MISMATCH','肿瘤热图需要真实 tumor 标签，不能用其他类别冒充',422)
    if not evaluation or evaluation.id!=release.evaluation_id or evaluation.state!='passed':raise AppError('EVALUATION_REQUIRED','必须通过最新独立评估后才能发布',422)
    if (evaluation.result or {}).get('weights_sha256')!=version.weights_sha256 or not version.weights_path or sha(version.weights_path)!=version.weights_sha256:raise AppError('WEIGHTS_CHANGED','当前权重与通过评估的权重不一致',409)
    revision=db.get(DatasetRevision,evaluation.dataset_revision_id);manifest=verified_revision(revision)
    if evaluation.result.get('dataset_manifest_sha256')!=revision.manifest_sha256:raise AppError('EVALUATION_DATA_CHANGED','评估数据版本已改变',409)
    if version.status=='archived':raise AppError('MODEL_ARCHIVED','已归档版本不能发布',409)
    return version,profile,evaluation,manifest

def license_check(db,release,intended_use):
    version,profile,evaluation,manifest=release_requirements(db,release)
    model=db.get(MLModel,version.model_id)
    licenses=[model.license or '',(manifest['validation']['source'] or {}).get('license','')]
    train_id=(version.params_json or {}).get('dataset_revision_id')
    if train_id and train_id!=evaluation.dataset_revision_id:
        training=verified_revision(db.get(DatasetRevision,train_id))
        licenses.append(training['validation']['source'].get('license',''))
    if not all(licenses):raise AppError('LICENSE_UNSPECIFIED','模型及数据必须提供授权来源',422)
    restricted=any(any(marker in value.lower() for marker in ['non-commercial','noncommercial','-nc','research only','unspecified','unknown','未指定']) for value in licenses)
    if intended_use=='commercial' and (restricted or not profile.contract.get('commercial_allowed')):raise AppError('COMMERCIAL_LICENSE_REQUIRED','当前模型或数据未证明允许商业使用',422)
    return {'intended_use':intended_use,'licenses':licenses,'commercial_allowed':bool(not restricted and profile.contract.get('commercial_allowed'))}

def smoke(db,release,require_latest=True,preview=False):
    import torch
    version,profile,evaluation,manifest=release_requirements(db,release,require_latest)
    check=check_version(db,version.id,'cpu')
    sample=next(s for s in manifest['samples'] if s['split']=='test')
    model,labels=load_trained(version,profile)
    samples=tune.DenseSamples if profile.adapter in tune.DENSE else VersionedSamples
    x,_=samples([sample],labels,profile.adapter,profile.contract['input_size'])[0]
    with torch.inference_mode():output=model(x.unsqueeze(0))
    expected=(1,len(labels),profile.contract['input_size'],profile.contract['input_size']) if profile.adapter=='lung_unet' else (1,len(labels))
    size=profile.contract['input_size']
    if profile.adapter in tune.DENSE:
        channels={'shg_generator':1,'bci_generator':3,'hovernext':6+len(labels)}
        expected=(1,channels[profile.adapter],size,size)
    if tuple(output.shape)!=expected or not torch.isfinite(output).all():raise AppError('MODEL_SMOKE_FAILED','真实测试样本推理输出无效',422)
    if preview:
        data=release_preview.render(db,release,model,labels,profile.adapter,size,expected)
        release.checks={**release.checks,'preview':data,'preview_sha256':release_preview.digest(data)}
    return {**check,'api_smoke':True,'test_sample_sha256':sample['meta']['sha256'],'dataset_manifest_sha256':evaluation.result['dataset_manifest_sha256'],'output_shape':list(output.shape),'output_sha256':hashlib.sha256(output.numpy().tobytes()).hexdigest()}

def binding_for(db,kind,environment,lock=False):
    stmt=select(PortalModelBinding).where(PortalModelBinding.kind==kind,PortalModelBinding.environment==environment)
    return db.scalar(stmt.execution_options(populate_existing=True).with_for_update() if lock else stmt)

def release_payload(db,row,related=None):
    if related is not None:
        version,model,name = related
    else:
        version=db.get(ModelVersion,row.model_version_id);model=db.get(MLModel,version.model_id) if version else None
        name = db.scalar(select(TrainingRun.name).where(TrainingRun.id == version.training_run_id)) if version and version.training_run_id else None
    return {'id':row.id,'kind':row.kind,'training_name':name,'model_version_id':row.model_version_id,'model_name':model.name if model else None,'version':version.version if version else None,'weights_sha256':version.weights_sha256 if version else None,'evaluation_id':row.evaluation_id,'environment':row.environment,'state':row.state,'previous_release_id':row.previous_release_id,'checks':{k:v for k,v in row.checks.items() if k!='preview'},'notes':row.notes,'created_by':row.created_by,'approved_by':row.approved_by,'created_at':str(row.created_at)}

def stage(db,row):
    if row.state!='approved':raise AppError('REVIEW_REQUIRED','发布前必须完成管理员审核',409)
    try:
        license_info=license_check(db,row,row.checks['license']['intended_use'])
        check=smoke(db,row,preview=row.environment=='portal_demo')
        row.checks={**row.checks,'license':license_info,'publish_smoke':check}
        row.state='listed'
        db.commit()
    except Exception as exc:
        record_failure(db,row,exc)

def record_failure(db,row,exc):
    db.rollback()
    if row.state in ('approved','listed'):
        row.state='failed'
        row.checks={**row.checks,'publish_error':str(exc)[:500],'binding_unchanged':True}
        db.commit()
    raise AppError('RELEASE_SMOKE_FAILED','发布校验失败，保留原版本：'+str(exc)[:200],422) from exc

def verify_binding(db,row):
    db.flush()
    if row.environment=='portal_demo':
        release_preview.validate(db,row)
    current=next(x['current'] for x in public_bindings(db,row.environment)['items'] if x['kind']==row.kind)
    if not current or current['release_id']!=row.id or current['model_version_id']!=row.model_version_id:
        raise AppError('BINDING_MISMATCH','发布后读取的版本与选择不符',409)

def publish(db,row,expected_generation):
    if row.state=='approved':stage(db,row)
    if row.state!='listed':raise AppError('REVIEW_REQUIRED','请先审核并上架',409)
    try:
        license_check(db,row,row.checks['license']['intended_use'])
        check=smoke(db,row)
        binding=binding_for(db,row.kind,row.environment,True)
        if not binding:
            binding=PortalModelBinding(kind=row.kind,environment=row.environment,generation=0);db.add(binding);db.flush()
        if binding.generation!=expected_generation:
            raise AppError('RELEASE_CONFLICT','当前版本已被其他发布修改，请刷新后重试',409)
        row.previous_release_id=binding.release_id
        row.state='published'
        binding.release_id=row.id
        binding.generation+=1
        verify_binding(db,row)
        row.checks={**row.checks,'activation_smoke':check,'verified_generation':binding.generation}
        db.commit()
        return binding
    except Exception as exc:
        if getattr(exc,'code',None)=='RELEASE_CONFLICT':
            db.rollback()
            raise
        record_failure(db,row,exc)

def rollback(db,row,expected_generation):
    binding=binding_for(db,row.kind,row.environment,True)
    if not binding or binding.release_id!=row.id or binding.generation!=expected_generation:raise AppError('RELEASE_CONFLICT','仅能回滚当前绑定版本，请刷新',409)
    prior=db.get(ModelRelease,row.previous_release_id) if row.previous_release_id else None
    if prior:
        smoke(db,prior,False)
        if prior.checks.get('preview_sha256'):release_preview.validate(db,prior)
    row.state='rolled_back';row.checks={**row.checks,'rollback_target':prior.id if prior else 'original-configured-model'}
    binding.release_id=prior.id if prior else None;binding.generation+=1;db.commit();return binding

# These tasks have project-slide adapters for the trained checkpoint.
# Stain and nuclei fine-tunes still require the separate preview pipeline.
SLIDE_TRAINED_KINDS = SUPPORTED


def analysis_options(db, environment):
    """Private project catalog. A listed checkpoint never becomes the default here."""
    bindings = public_bindings(db, environment)["items"]
    options = {}
    for binding in bindings:
        kind = binding["kind"]
        versions = [v for v in binding["versions"] if v["origin"] == "installed"]
        current = binding["current"]
        # Preview-only releases cannot be run against arbitrary user slides.
        if kind in tune.SPECS:
            current = next(iter(versions), None)
        options[kind] = dict(model_environment=environment, current_model=current, model_versions=versions)

    # Explicit trials run under the demo release, never via a production binding.
    environments = [environment] if environment == "portal_demo" else [environment, "portal_demo"]
    for env in environments:
        query = (select(ModelRelease.kind, ModelRelease.id, ModelRelease.state, ModelRelease.evaluation_id, ModelVersion.id,
                        ModelVersion.version, ModelVersion.weights_sha256, MLModel.name, TrainingRun.name)
                 .join(ModelVersion, ModelVersion.id == ModelRelease.model_version_id)
                 .join(MLModel, MLModel.id == ModelVersion.model_id)
                 .outerjoin(TrainingRun, TrainingRun.id == ModelVersion.training_run_id)
                 .where(ModelRelease.environment == env, ModelRelease.kind.in_(SLIDE_TRAINED_KINDS),
                        ModelRelease.state.in_(("listed", "published")), ModelVersion.status != "archived")
                 .order_by((ModelRelease.state == "published").desc(), ModelRelease.created_at.desc(), ModelRelease.id.desc()))
        for kind, release_id, state, eid, vid, number, digest, model, name in db.execute(query):
            versions = options[kind]["model_versions"]
            if any(v["model_version_id"] == vid for v in versions):
                continue
            if state == "listed":
                evaluation = latest_evaluation(db, vid)
                if not evaluation or evaluation.id != eid or evaluation.state != "passed":
                    continue
            versions.append(dict(model_version_id=vid, release_id=release_id, state=state,
                                 version=number, model_name=model, training_name=name,
                                 weights_sha256=digest, origin="published", environment=env))
    # Use the same V numbers as the catalog, including legacy training runs.
    entries = [v for item in options.values() for v in item["model_versions"]]
    ids = {v["model_version_id"] for v in entries}
    if ids:
        editions = {row.version_id: row.number for row in db.scalars(
            select(ModelEdition).where(ModelEdition.version_id.in_(ids)))}
        for entry in entries:
            entry["number"] = editions.get(entry["model_version_id"])
    return options


def resolve_release_version(db,kind,environment='production',requested=None):
    if requested:
        installed=next((x for x in installed_options(db,kind) if x['model_version_id']==requested),None)
        if installed:
            return requested,{'origin':'installed','environment':environment,'weights_sha256':installed['weights_sha256']}
    binding=binding_for(db,kind,environment)
    row=db.get(ModelRelease,binding.release_id) if binding and binding.release_id else None
    if requested:
        eligible = ("listed", "published") if kind in SLIDE_TRAINED_KINDS else ("published",)
        row = db.scalar(select(ModelRelease).where(
            ModelRelease.kind == kind, ModelRelease.environment == environment,
            ModelRelease.model_version_id == requested, ModelRelease.state.in_(eligible),
        ).order_by((ModelRelease.state == "published").desc(), ModelRelease.created_at.desc(), ModelRelease.id.desc()).limit(1))
        if not row:
            raise AppError('MODEL_NOT_RELEASED','该版本未在所选环境上架或已撤回，请刷新可用版本',422)
        if row.state == "listed":
            if not (row.checks.get("publish_smoke") or {}).get("api_smoke"):
                raise AppError("RELEASE_CHECK_REQUIRED", "版本尚未通过上架检查", 422)
            # Recheck latest evaluation, license, checkpoint and frozen dataset before scheduling.
            license_check(db, row, row.checks["license"]["intended_use"])
            return requested, {"id": row.id, "environment": environment, "origin": "listed",
                               "weights_sha256": db.get(ModelVersion, requested).weights_sha256}
    if not row:return None,None
    if kind in tune.SPECS:raise AppError('PREVIEW_ONLY','此微调版本仅支持门户预置演示',422)
    version,_,_,_=release_requirements(db,row,False)
    return version.id,{'id':row.id,'environment':environment,'generation':binding.generation if binding else None,'weights_sha256':version.weights_sha256}

def installed_options(db,kind,*,registry=None,shared=None):
    """Configured, hash-verified weights are usable independently of training releases."""
    from app.services.runtime_registry import contracts,resource_status
    from app.core.config import get_settings
    settings=get_settings();choices=[]
    if settings.research_models_enabled:
        for contract in contracts(settings):
            if contract['kind']!=kind:continue
            if registry is None:
                model=db.scalar(select(MLModel).where(MLModel.key==contract['key']))
                version=db.scalar(select(ModelVersion).where(ModelVersion.model_id==model.id,ModelVersion.version==contract['algorithm'])) if model else None
            else:
                model,version=registry.get((contract['key'],contract['algorithm']), (None,None))
            if not version or version.status=='archived' or version.weights_sha256!=contract['sha']:continue
            available,verification=resource_status(contract)
            if available:choices.append({'release_id':None,'model_version_id':version.id,'model_name':model.name,'version':version.version,'weights_sha256':contract['sha'],'state':'installed','origin':'installed','verification':verification,'license':contract['license']})
    if shared is not None and "classifier" in shared:
        return choices + [dict(v) for v in shared["classifier"]]
    if kind in {'tissue_semantic','tumor_heatmap'}:
        from app.services.inference import active_deployment
        deployment=active_deployment(db,device='cpu')
        version=db.get(ModelVersion,deployment.model_version_id) if deployment else None
        if version and not (version.params_json or {}).get('dataset_revision_id') and version.weights_path and Path(version.weights_path).is_file():
            actual_sha=sha(version.weights_path)
            if version.weights_sha256 and actual_sha!=version.weights_sha256:return choices
            model=db.get(MLModel,version.model_id)
            # Only the verified deployment is shared.
            choices.append({'release_id':None,'model_version_id':version.id,'model_name':model.name,'version':version.version,'weights_sha256':actual_sha,'state':'installed','origin':'installed','verification':'weights-sha256' if version.weights_sha256 else 'configured-deployment-file-sha256','license':model.license})
            if shared is not None:
                shared["classifier"] = [choices[-1]]
    return choices


def binding_options(db):
    """Reuse one verified installation snapshot per request, never across releases."""
    from app.services.runtime_registry import contracts
    from app.core.config import get_settings
    settings = get_settings()
    keys = {c["key"] for c in contracts(settings)} if settings.research_models_enabled else set()
    registry = {(m.key,v.version):(m,v) for m,v in db.execute(
        select(MLModel, ModelVersion).join(ModelVersion,ModelVersion.model_id==MLModel.id)
        .where(MLModel.key.in_(keys)))} if keys else {}
    kinds = sorted(SUPPORTED | {"virtual_shg","virtual_her2","nuclei_segmentation"})
    shared = {}
    return {kind:installed_options(db,kind,registry=registry,
            shared=shared if kind in ("tumor_heatmap","tissue_semantic") else None) for kind in kinds}


def public_bindings(db,environment='portal_demo',*,installed=None):
    items=[]
    installed = binding_options(db) if installed is None else installed
    bindings = {b.kind:b for b in db.scalars(select(PortalModelBinding).where(
        PortalModelBinding.environment==environment))}
    records = {}
    for row,v,m in db.execute(select(ModelRelease,ModelVersion,MLModel)
            .join(ModelVersion,ModelRelease.model_version_id==ModelVersion.id)
            .join(MLModel,ModelVersion.model_id==MLModel.id)
            .where(ModelRelease.environment==environment,ModelRelease.state.in_(["published","rolled_back"]))
            .order_by(ModelRelease.created_at.desc(),ModelRelease.id.desc())):
        records.setdefault(row.kind,[]).append((row,v,m))
    for kind in sorted(installed):
        binding=bindings.get(kind)
        versions=records.get(kind,[])
        release=next((row for row,_,_ in versions if binding and binding.release_id==row.id),None)
        if binding and binding.release_id and not release:
            release=db.get(ModelRelease,binding.release_id)
        presets=installed[kind]
        choices=[]
        seen=set()
        for row,v,m in versions:
            if v.status!='archived' and v.id not in seen:
                choices.append({'release_id':row.id,'model_version_id':v.id,'model_name':m.name,'version':v.version,'weights_sha256':v.weights_sha256,'state':row.state,'origin':'published'});seen.add(v.id)
        current=next((dict(x,release_id=release.id,state=release.state) for x in choices if release and x['model_version_id']==release.model_version_id),None)
        choices.extend(x for x in presets if x['model_version_id'] not in seen)
        if current is None and not release:current=next(iter(presets),None)
        items.append({'kind':kind,'environment':environment,'generation':binding.generation if binding else 0,'current':current,'versions':choices,'fallback':'original-configured-model' if current is None else None})
    return {'items':items}

