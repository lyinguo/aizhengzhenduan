"""Existing task categories, real adapters and verified runtime resources."""
from pathlib import Path
from sqlalchemy import select
from app.core.errors import AppError
from app.models.entities import MLModel,ModelVersion
from app.services.evaluation_results import version_metrics, latest_results, version_status
from app.models.lifecycle import ModelProfile,ModelEdition
from app.services.dataset_versions import sha,KINDS

from app.services.preset_tuning import SPECS, DENSE

CLASSIFIERS={'resnet18','resnet34','mobilenet_v3_small','pathmnist_resnet18'}
def sync_catalog(db):
    from app.services.runtime_registry import sync_runtime_registry,contracts
    from app.core.config import get_settings
    from app.services.analysis.fine_tissue import LABELS
    sync_runtime_registry(db)
    for entry in contracts(get_settings()):
        model=db.scalar(select(MLModel).where(MLModel.key==entry['key']))
        if not model:continue
        adapter='pathmnist_resnet18' if entry['kind']=='fine_tissue' else 'lung_unet' if entry['kind']=='lung_segmentation' else 'inference_only'
        spec=SPECS.get(entry['kind'])
        if spec:adapter=spec[0]
        contract={'task':KINDS[entry['kind']],'arch':adapter,'source':entry['source'],'license':entry['license'],'research_only':True,
            'input':'RGB level0 ROI','output':entry['kind'],'training_modes':[],
            'training_blocker': '训练适配器正在接入' if adapter!='inference_only' else '当前仅接入推理；缺匹配的训练适配、标注或配对真值，不提供假训练',
            'commercial_allowed':False if ('non-commercial' in entry['license'] or 'NC-' in entry['license'] or 'unspecified' in entry['license']) else True}
        if adapter=='pathmnist_resnet18':contract.update(input_size=28,normalization='minus_one_one',labels=LABELS)
        if adapter=='lung_unet':contract.update(input_size=128,normalization='unit',labels=['tumor','tumor-associated stroma','normal lung tissue','background'],mask_labels=[0,1,2,3])
        if spec:
            contract.update(input='RGB patch',input_size=spec[1],normalization=spec[2],max_batch_size=spec[3],
                            training_modes=['head'] if adapter=='hovernext' else ['head','full'],
                            checkpoint_pause_resume=True,training_blocker='',labels=[])
            if adapter=='hovernext':
                from app.services.analysis.hovernext import PROFILES
                contract['labels']=list(PROFILES[entry['sha']][1])
        p=db.get(ModelProfile,model.id)
        if not p:db.add(ModelProfile(model_id=model.id,kind=entry['kind'],adapter=adapter,contract=contract))
        elif spec:p.adapter=adapter;p.contract=contract
        else:p.adapter=adapter;p.contract={**contract,**{k:v for k,v in (p.contract or {}).items() if k in {'training_modes','training_blocker'}}}
        if adapter=='pathmnist_resnet18':
            for version in db.scalars(select(ModelVersion).where(ModelVersion.model_id==model.id)):
                if version.source=='pretrained':version.params_json={**(version.params_json or {}),'arch':adapter,'labels':LABELS,'input_size':28,'normalization':'minus_one_one'}
    for arch in ('resnet18','resnet34','mobilenet_v3_small'):
        key='preset-'+arch
        model=db.scalar(select(MLModel).where(MLModel.key==key))
        if not model:
            model=MLModel(key=key,name='Torchvision '+arch,task='classification',framework='pytorch',source_repo='pytorch/vision',source_url='https://github.com/pytorch/vision',license='BSD-3-Clause (code); weight/data terms separate',trainable=False,is_pretrained=False)
            db.add(model);db.flush()
        if not db.get(ModelProfile,model.id):db.add(ModelProfile(model_id=model.id,kind='tissue_semantic',adapter=arch,contract={
            'arch':arch,'task':'classification','normalization':'imagenet','input_size':224,'input':'RGB patches','output':'class probabilities',
            'training_modes':[],'training_blocker':'版本化训练适配器正在接入','source':'https://github.com/pytorch/vision','license':model.license,
            'commercial_allowed':False,'research_only':True,'weights_status':'source-only; no pathology checkpoint claimed'}))
    for key,kind,adapter in [('tissue-classifier','tissue_semantic','resnet18'),('sam-vit-b','nuclei_segmentation','inference_only'),('phikon-v2','patch_index','inference_only')]:
        model=db.scalar(select(MLModel).where(MLModel.key==key))
        if model and not db.get(ModelProfile,model.id):db.add(ModelProfile(model_id=model.id,kind=kind,adapter=adapter,contract={
            'arch':adapter,'task':KINDS[kind],'source':model.source_url,'license':model.license,'training_modes':[],
            'training_blocker':'旧训练入口保留；版本化训练尚未接入' if adapter!='inference_only' else '目前仅提供真实推理，没有版本化训练适配',
            'input':'RGB patches or ROI','output':kind,'input_size':224,'normalization':'imagenet','commercial_allowed':False,'research_only':True}))
    for profile in db.scalars(select(ModelProfile)):
        if profile.adapter in CLASSIFIERS|{'lung_unet'}:
            profile.contract={**profile.contract,'training_modes':['full','head','scratch'],'training_blocker':'','checkpoint_pause_resume':True}
    db.flush()
def version_payload(version):
    exists=bool(version.weights_path and Path(version.weights_path).is_file())
    digest=sha(version.weights_path) if exists else None
    matched=bool(exists and version.weights_sha256 and digest==version.weights_sha256)
    remote=(version.params_json or {}).get('runtime',{}).get('backend')=='http-service'
    return {'id':version.id,'version':version.version,'source':version.source,'status':version.status,'weights_sha256':version.weights_sha256,
        'weights_path':version.weights_path,'weights_state':'verified-local' if matched else 'remote-service' if remote else 'hash-mismatch' if exists else 'missing',
        'params':version.params_json,'dataset_id':version.dataset_id,'training_run_id':version.training_run_id,'metrics':version_metrics(version.metrics_json),'created_at':str(version.created_at)}
def catalog_payload(db,model,p):
    editions={e.version_id:e for e in db.scalars(select(ModelEdition).where(ModelEdition.model_id==model.id))}
    from app.services.model_editions import version_identities
    versions = list(db.scalars(select(ModelVersion).where(ModelVersion.model_id == model.id)
                               .order_by(ModelVersion.created_at.desc())))
    names = version_identities(db, (v.id for v in versions))
    latest = latest_results(db, [v.id for v in versions if v.status == 'evaluation_failed'])
    def describe(v):
        item=editions.get(v.id)
        return {**version_payload(v), **names.get(v.id, {}),
                'status':version_status(v.status, latest.get(v.id)),
                'disease_tags':item.disease_tags if item else []}
    return {'id':model.id,'key':model.key,'name':model.name,'kind':p.kind,'task':model.task,'adapter':p.adapter,'contract':p.contract,
      'source_url':model.source_url,'license':model.license,'versions':[describe(v) for v in versions]}
def check_version(db,id,device='cpu'):
    import torch,numpy as np
    version=db.get(ModelVersion,id)
    if not version:raise AppError('NOT_FOUND','模型版本不存在',404)
    p=db.get(ModelProfile,version.model_id)
    if not p:raise AppError('MODEL_CATEGORY_MISSING','模型缺少任务类别契约',422)
    info=version_payload(version)
    if info['weights_state']!='verified-local':raise AppError('WEIGHTS_NOT_VERIFIED','需要完整、哈希匹配的本地权重',422)
    if device=='cuda' and not torch.cuda.is_available():raise AppError('GPU_UNAVAILABLE','当前运行环境不支持CUDA',422)
    if p.adapter in CLASSIFIERS:
        from app.services.inference import load_bundle
        bundle,labels,_=load_bundle(version,device);values=bundle.predict_proba([np.full((32,32,3),150,np.uint8)])
        if values.shape!=(1,len(labels)) or not np.isfinite(values).all():raise AppError('MODEL_SMOKE_FAILED','真实模型试推理失败',422)
        return {'loaded':True,'real_forward_pass':True,'shape':list(values.shape),'weights_sha256':version.weights_sha256,'device':device}
    if p.adapter=='lung_unet':
        from app.services.lifecycle_training import load_trained
        model,_=load_trained(version,p,device)
        with torch.inference_mode():values=model(torch.zeros((1,3,128,128),device=device))
        if not torch.isfinite(values).all():raise AppError('MODEL_SMOKE_FAILED','真实分割试推理失败',422)
        return {'loaded':True,'real_forward_pass':True,'shape':list(values.shape),'weights_sha256':version.weights_sha256,'device':device}
    if p.adapter in DENSE and version.source=='trained':
        from app.services.lifecycle_training import load_trained
        model,labels=load_trained(version,p,device)
        size=p.contract['input_size']
        with torch.inference_mode():values=model(torch.zeros((1,3,size,size),device=device))
        if not torch.isfinite(values).all():raise AppError('MODEL_SMOKE_FAILED','输出无效',422)
        return {'loaded':True,'real_forward_pass':True,'shape':list(values.shape),'weights_sha256':version.weights_sha256,'device':device}
    raise AppError('INFERENCE_ONLY_RESOURCE','当前适配为独立研究推理服务；不将文件存在冒充训练或新版本加载验收',422)
