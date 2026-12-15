"""Actual checkpointed classification/segmentation training on immutable data."""
from __future__ import annotations
import hashlib,json,time
from pathlib import Path
import numpy as np
import torch
from PIL import Image
from sqlalchemy import select
from torch.utils.data import Dataset as TorchDataset,DataLoader
from app.core.db import SessionLocal
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import TrainingRun,ModelVersion,utcnow
from app.models.lifecycle import DatasetRevision,ModelProfile
from app.services.dataset_versions import canonical,sha
from app.services.model_zoo import build_classifier,IMAGENET_MEAN,IMAGENET_STD
from app.services.training import evaluate_model
from app.services import preset_tuning as tune

def verified_revision(revision, *, file_hash=None):
    if not revision or revision.state!='ready':raise AppError('REVISION_NOT_READY','数据版本不存在或不可用',422)
    manifest=revision.manifest_json
    if hashlib.sha256(canonical(manifest).encode()).hexdigest()!=revision.manifest_sha256:raise AppError('REVISION_TAMPERED','版本清单哈希不匹配',409)
    for sample in manifest['samples']:
        for key,digest in [('image_path','sha256'),('mask_path','mask_sha256'),('paired_path','paired_sha256'),('annotation_path','annotation_sha256')]:
            path=sample.get(key) if key=='image_path' else sample['meta'].get(key)
            if not path:continue
            try:
                # Workers and evaluators always read regular files in full.
                actual=file_hash(path) if file_hash else (sha(path) if Path(path).is_file() else None)
                valid=actual is not None and actual==sample['meta'][digest]
            except OSError:
                valid=False
            if not valid:raise AppError('REVISION_TAMPERED','不可变版本文件缺失或已改变',409)
    if not all(any(s['split']==part for s in manifest['samples']) for part in ('train','val','test')):raise AppError('INDEPENDENT_SPLITS_REQUIRED','训练/验证/测试集必须独立且非空',422)
    return manifest

class VersionedSamples(TorchDataset):
    def __init__(self,samples,labels,adapter,size,augment=False):self.samples=samples;self.labels=labels;self.adapter=adapter;self.size=size;self.augment=augment
    def __len__(self):return len(self.samples)
    def __getitem__(self,index):
        row=self.samples[index];image=Image.open(row['image_path']).convert('RGB').resize((self.size,self.size),Image.Resampling.BILINEAR)
        target=Image.open(row['meta']['mask_path']).resize((self.size,self.size),Image.Resampling.NEAREST) if self.adapter=='lung_unet' else None
        for operation in (Image.Transpose.FLIP_LEFT_RIGHT,Image.Transpose.FLIP_TOP_BOTTOM):
            if self.augment and torch.rand(())<.5:
                image=image.transpose(operation)
                if target is not None:target=target.transpose(operation)
        array=np.asarray(image,dtype=np.float32).copy()/255
        if self.adapter=='pathmnist_resnet18':array=(array-.5)/.5
        elif self.adapter!='lung_unet':array=(array-np.asarray(IMAGENET_MEAN))/np.asarray(IMAGENET_STD)
        x=torch.from_numpy(array.astype(np.float32).transpose(2,0,1))
        y=torch.from_numpy(np.asarray(target,dtype=np.int64).copy()) if target is not None else self.labels.index(row['label'])
        return x,y

def network(adapter,labels):
    if adapter in tune.DENSE:return tune.network(adapter,labels)
    if adapter=='lung_unet':
        from app.services.lung_network import LungUNet
        return LungUNet()
    return build_classifier(adapter,len(labels),pretrained=False)

def checkpoint_state(payload,adapter):
    if adapter in tune.DENSE:return tune.base_state(payload,adapter)
    if adapter=='pathmnist_resnet18' and 'net' in payload:
        return {k.replace('.shortcut.','.downsample.').replace('linear.','fc.'):v for k,v in payload['net'].items()}
    return payload.get('state_dict',payload)

def load_trained(version,profile,device='cpu'):
    params=version.params_json or {};labels=params.get('labels') or profile.contract.get('labels')
    if not version.weights_path or sha(version.weights_path)!=version.weights_sha256:raise AppError('WEIGHTS_NOT_VERIFIED','权重缺失或哈希不匹配',422)
    model=network(profile.adapter,labels);data=torch.load(version.weights_path,map_location='cpu',weights_only=True)
    model.load_state_dict(checkpoint_state(data,profile.adapter),strict=True)
    return model.to(device).eval(),labels

def segmentation_metrics(model,loader,labels,device):
    matrix=np.zeros((len(labels),len(labels)),dtype=np.int64);loss=0.;pixels=0
    model.eval()
    with torch.inference_mode():
        for x,y in loader:
            logits=model(x.to(device));truth=y.to(device);loss+=float(torch.nn.functional.cross_entropy(logits,truth,reduction='sum'));pixels+=truth.numel()
            predicted=logits.argmax(1).cpu().numpy().ravel();truth=y.numpy().ravel();matrix+=np.bincount(len(labels)*truth+predicted,minlength=len(labels)**2).reshape(len(labels),len(labels))
    intersect=np.diag(matrix);union=matrix.sum(0)+matrix.sum(1)-intersect;denom=matrix.sum(0)+matrix.sum(1)
    iou=np.divide(intersect,union,out=np.zeros(len(labels),float),where=union>0);dice=np.divide(2*intersect,denom,out=np.zeros(len(labels),float),where=denom>0)
    present=union>0
    return {'mean_iou':float(iou[present].mean()) if present.any() else 0.,'mean_dice':float(dice[present].mean()) if present.any() else 0.,
      'per_class':[{'label':label,'iou':float(iou[i]),'dice':float(dice[i]),'support_pixels':int(matrix[i].sum())} for i,label in enumerate(labels)],
      'confusion_matrix':matrix.tolist(),'samples':len(loader.dataset),'pixels':pixels,'loss':loss/max(1,pixels)}

def metric(model,loader,labels,adapter,device):
    if adapter in tune.DENSE:return tune.evaluate(model,loader,labels,adapter,device)
    return segmentation_metrics(model,loader,labels,device) if adapter=='lung_unet' else evaluate_model(model,loader,labels,device)
def frozen_head(model,adapter):
    prefixes=tune.HEADS.get(adapter,('fc.','classifier.'))
    for name,p in model.named_parameters():p.requires_grad=name.startswith(prefixes)
    if not any(p.requires_grad for p in model.parameters()):raise ValueError('没有匹配的输出层')

def run_versioned_training(run_id,heartbeat=None):
    try:_run_versioned_training(run_id,heartbeat)
    except Exception as exc:
        with SessionLocal() as db:
            row=db.get(TrainingRun,run_id)
            if row:row.state='failed';row.error_message=str(exc)[:2000];row.finished_at=utcnow();db.commit()

def _run_versioned_training(run_id,heartbeat=None):
    started=time.monotonic()
    with SessionLocal() as db:
        run=db.get(TrainingRun,run_id)
        if not run or run.model_version_id:return
        config=dict(run.config_json);profile=db.get(ModelProfile,run.model_id);revision=db.get(DatasetRevision,config['dataset_revision_id'])
        manifest=verified_revision(revision);adapter=profile.adapter
        if config.get('adapter',adapter)!=adapter:raise ValueError('模型架构已变化，请重新提交')
        if config.get('dataset_manifest_sha256') and config['dataset_manifest_sha256']!=revision.manifest_sha256:raise RuntimeError('REQUESTED_DATA_VERSION_CHANGED')
        labels=list(profile.contract.get('labels') or ([] if adapter in tune.PAIRS else sorted({s['label'] for s in manifest['samples']})))
        base=db.get(ModelVersion,config.get('base_version_id')) if config.get('base_version_id') else None
        if base:
            base_path,digest=tune.base_file(db,base,config.get('preset_kind'))
            if digest!=config.get('base_weights_sha256'):raise RuntimeError('REQUESTED_BASE_VERSION_CHANGED')
        elif config['mode']!='scratch':raise ValueError('微调基础版本已丢失')
        model_id=run.model_id;dataset_id=run.dataset_id
    try:
        torch.manual_seed(config['seed']);np.random.seed(config['seed']);device=config['device'];torch.set_num_threads(min(torch.get_num_threads(),4))
        root=get_settings().models_path/'runs'/run_id;root.mkdir(parents=True,exist_ok=True)
        model=network(adapter,labels);base_head_changed=False;baseline_steps=0
        if base:
            payload=torch.load(base_path,map_location='cpu',weights_only=True);state=checkpoint_state(payload,adapter);expected=model.state_dict()
            old_labels=payload.get('labels') or (base.params_json or {}).get('labels')
            if old_labels and old_labels!=labels and adapter not in tune.DENSE|{'lung_unet'}:
                base_head_changed=tune.align_classes(state,model,old_labels,labels)
            wrong=[k for k,v in state.items() if k in expected and v.shape!=expected[k].shape]
            if wrong:
                if not all(k.startswith(('fc.','classifier.')) for k in wrong):raise RuntimeError('BASE_ARCHITECTURE_MISMATCH')
                state={k:v for k,v in state.items() if not k.startswith(('fc.','classifier.'))};model.load_state_dict(state,strict=False);base_head_changed=True
            else:model.load_state_dict(state,strict=True)
            baseline_steps=int(payload.get('metadata',{}).get('steps',0))
        if config['mode']=='head':frozen_head(model,adapter)
        model.to(device);optimizer=(torch.optim.SGD if config['optimizer']=='sgd' else torch.optim.AdamW)([p for p in model.parameters() if p.requires_grad],lr=config['learning_rate'],weight_decay=config['weight_decay'])
        initial=root/'initial.pt'
        if not initial.exists():torch.save({'state_dict':{k:v.cpu() for k,v in model.state_dict().items()},'labels':labels,'arch':adapter,'input_size':config['input_size']},initial)
        train=[s for s in manifest['samples'] if s['split']=='train'];val=[s for s in manifest['samples'] if s['split']=='val']
        sample_class=tune.DenseSamples if adapter in tune.DENSE else VersionedSamples
        train_loader=DataLoader(sample_class(train,labels,adapter,config['input_size'],config['augment']=='flips'),batch_size=config['batch_size'],shuffle=True)
        val_loader=DataLoader(sample_class(val,labels,adapter,config['input_size']),batch_size=config['batch_size'])
        baseline=metric(model,val_loader,labels,adapter,device)
        if base:
            del payload,state,expected
        elapsed_offset=0
        history=[];start_epoch=1;best=-1.;stale=0;steps=0;best_state=None
        checkpoint=root/'last.pt'
        if config.get('resume') and checkpoint.exists():
            payload=torch.load(checkpoint,map_location='cpu',weights_only=True);model.load_state_dict(payload['state_dict']);optimizer.load_state_dict(payload['optimizer']);torch.set_rng_state(payload['rng'])
            history=payload['history']
            elapsed_offset=history[-1]['elapsed_seconds']
            start_epoch=payload['epoch']+1;steps=payload['steps'];best=payload['best'];best_state=payload['best_state'];stale=payload['stale']
        def state():
            with SessionLocal() as db:
                row=db.get(TrainingRun,run_id)
                return row.cancel_requested,bool((row.config_json or {}).get('pause_requested'))
        for epoch in range(start_epoch,config['epochs']+1):
            model.train()
            if config['mode']=='head':
                model.eval()
                for name,child in model.named_children():
                    if name in ('head','heads','fc','classifier','output'):child.train()
            total_loss=0.;seen=0
            for x,y in train_loader:
                if state()[0]:raise RuntimeError('CANCELLED')
                if len(x)==1:
                    for layer in model.modules():
                        if isinstance(layer,torch.nn.modules.batchnorm._BatchNorm):layer.eval()
                x,y=x.to(device),y.to(device);optimizer.zero_grad();logits=model(x);loss=tune.objective(adapter,logits,y)
                if not torch.isfinite(loss):raise RuntimeError('NONFINITE_TRAINING_LOSS')
                loss.backward();optimizer.step()
                steps+=1;total_loss+=float(loss.detach())*len(y);seen+=len(y)
                with SessionLocal() as db:
                    row=db.get(TrainingRun,run_id);row.phase='train';row.epoch=epoch;row.progress=((epoch-1)+seen/len(train))/config['epochs']
                    row.metrics_json={**(row.metrics_json or {}),'baseline':baseline,'steps':steps,'loss':float(loss.detach()),'device':device,'gpu_memory_bytes':torch.cuda.memory_allocated() if device=='cuda' else None,'elapsed_seconds':round(elapsed_offset+time.monotonic()-started,2)}
                    if heartbeat:heartbeat(db)
                    db.commit()
            if epoch%config['validation_frequency']==0 or epoch==config['epochs']:
                metrics=metric(model,val_loader,labels,adapter,device);score=metrics[tune.score_key(adapter)]
                if score>best:best=score;stale=0;best_state={k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
                else:stale+=1
            else:metrics={}
            entry={'epoch':epoch,'train_loss':total_loss/max(1,seen),'validation':metrics,'steps':steps,'elapsed_seconds':round(elapsed_offset+time.monotonic()-started,2)};history.append(entry)
            torch.save({'state_dict':model.state_dict(),'optimizer':optimizer.state_dict(),'rng':torch.get_rng_state(),'epoch':epoch,'history':history,'steps':steps,'best':best,'best_state':best_state,'stale':stale},checkpoint)
            with SessionLocal() as db:
                row=db.get(TrainingRun,run_id);row.history_json=history
                if metrics:row.metrics_json={**(row.metrics_json or {}),'validation':metrics,'head_changed':base_head_changed}
                row.logs='\n'.join(f"epoch={h['epoch']} steps={h['steps']} loss={h['train_loss']:.6f} validation={h['validation']}" for h in history)[-50000:];row.artifact_dir=str(root);db.commit()
            if state()[1]:
                with SessionLocal() as db:row=db.get(TrainingRun,run_id);row.state='paused';row.phase='paused';db.commit()
                return
            if config['early_stopping'] and stale>=config['early_stopping']:break
        if state()[0]:raise RuntimeError('CANCELLED')
        if best_state is None:raise RuntimeError('缺少有效验证结果')
        model.load_state_dict(best_state)
        key=tune.score_key(adapter)
        chosen=max((h for h in history if h['validation']),key=lambda h:h['validation'][key])
        validation=chosen['validation']
        summary={'baseline':baseline,'validation':validation,'best_epoch':chosen['epoch'],
                 'score_key':key,'delta':validation[key]-baseline[key],'test_not_used':True,
                 'elapsed_seconds':round(elapsed_offset+time.monotonic()-started,2)}
        weights=root/'model.pt';metadata={'architecture':'lamina-lung-resnet18-unet-v1' if adapter=='lung_unet' else adapter,'labels':labels,'steps':baseline_steps+steps,
            'source':manifest['validation']['source'],'source_license':manifest['validation']['source'].get('license'),'lifecycle_training':True,'dataset_revision_id':revision.id,'new_training_steps':steps,'split_limitations':'Source groups supplied by dataset importer; patient independence unverified'}
        torch.save({'state_dict':{k:v.detach().cpu() for k,v in model.state_dict().items()},'labels':labels,'arch':adapter,'input_size':config['input_size'],'metadata':metadata},weights)
        with SessionLocal() as db:
            row=db.scalar(select(TrainingRun).where(TrainingRun.id==run_id).with_for_update())
            if row.cancel_requested:raise RuntimeError('CANCELLED')
            params={'arch':adapter,'labels':labels,'input_size':config['input_size'],'normalization':profile.contract['normalization'],'train_config':config,
                'dataset_revision_id':revision.id,'dataset_manifest_sha256':revision.manifest_sha256,'base_version_id':base.id if base else None,'base_weights_sha256':config.get('base_weights_sha256'),
                'initial_checkpoint_path':str(initial),'initial_checkpoint_sha256':sha(initial),'base_head_reinitialized':base_head_changed,'training_data':manifest['validation']['source'],'lifecycle_kind':revision.kind}
            from app.services.model_editions import for_completion
            edition=for_completion(db,row)
            version=ModelVersion(model_id=model_id,version=edition.number,source='trained',weights_path=str(weights),weights_sha256=sha(weights),params_json=params,metrics_json=summary,dataset_id=dataset_id,training_run_id=run_id,status='pending_evaluation')
            db.add(version);db.flush();edition.version_id=version.id;row.model_version_id=version.id;row.state='succeeded';row.phase='awaiting_evaluation';row.progress=1.;row.finished_at=utcnow();row.metrics_json={**(row.metrics_json or {}),**summary,'version':version.version,'weights_path':str(weights),'weights_sha256':version.weights_sha256,'head_changed':base_head_changed};db.commit()
    except Exception as exc:
        with SessionLocal() as db:
            row=db.get(TrainingRun,run_id);row.state='canceled' if str(exc)=='CANCELLED' else 'failed';row.error_message=str(exc)[:2000];row.finished_at=utcnow();db.commit()
