"""Independent held-out evaluation; never choose training epochs on test scores."""
from pathlib import Path
from sqlalchemy import select
import torch
from torch.utils.data import DataLoader
from app.core.db import SessionLocal
from app.models.entities import ModelVersion,TrainingRun,utcnow
from app.models.lifecycle import EvaluationRun,DatasetRevision,ModelProfile
from app.services.lifecycle_training import verified_revision,load_trained,network,checkpoint_state,VersionedSamples,metric
from app.services.dataset_versions import sha

def assert_independence(target,training):
    observed=[s for s in target['samples'] if s['split']=='test']
    learned=[s for s in training['samples'] if s['split'] in {'train','val'}]
    seen_hash={s['meta']['sha256'] for s in learned};seen_groups={s['meta'].get('group_id') for s in learned}
    if any(s['meta']['sha256'] in seen_hash or s['meta'].get('group_id') in seen_groups for s in observed):raise RuntimeError('EVALUATION_DATA_LEAKAGE')

def process_evaluation(id):
    try:
        with SessionLocal() as db:
            row=db.get(EvaluationRun,id);version=db.get(ModelVersion,row.model_version_id);profile=db.get(ModelProfile,version.model_id);revision=db.get(DatasetRevision,row.dataset_revision_id)
            policy=dict(row.policy);manifest=verified_revision(revision);params=version.params_json or {};device=policy['device']
            trained_revision=db.get(DatasetRevision,params.get('dataset_revision_id')) if params.get('dataset_revision_id') else None
            if version.source=='trained' and not trained_revision:raise RuntimeError('TRAINING_DATA_VERSION_NOT_TRACEABLE')
            if trained_revision:assert_independence(manifest,verified_revision(trained_revision))
            version.status='evaluating';db.commit()
        model,labels=load_trained(version,profile,device);test=[s for s in manifest['samples'] if s['split']=='test']
        if len(test)<policy['min_samples']:raise RuntimeError('INSUFFICIENT_INDEPENDENT_TEST_SAMPLES')
        loader=DataLoader(VersionedSamples(test,labels,profile.adapter,int(params.get('input_size') or profile.contract['input_size'])),batch_size=16)
        result=metric(model,loader,labels,profile.adapter,device);baseline=None
        initial=params.get('initial_checkpoint_path')
        if initial:
            if not Path(initial).is_file() or sha(initial)!=params.get('initial_checkpoint_sha256'):raise RuntimeError('BASELINE_CHECKPOINT_CHANGED')
            base=network(profile.adapter,labels);base.load_state_dict(checkpoint_state(torch.load(initial,map_location='cpu',weights_only=True),profile.adapter),strict=True);base.to(device).eval()
            baseline=metric(base,loader,labels,profile.adapter,device)
        elif row.baseline_version_id:
            with SessionLocal() as db:original=db.get(ModelVersion,row.baseline_version_id)
            base,base_labels=load_trained(original,profile,device)
            if base_labels!=labels:raise RuntimeError('BASELINE_LABELS_MISMATCH')
            baseline=metric(base,loader,labels,profile.adapter,device)
        score_key='mean_iou' if profile.adapter=='lung_unet' else 'macro_f1'
        gates={key:result.get(key,0)>=policy[key] for key in (('mean_iou','mean_dice') if profile.adapter=='lung_unet' else ('accuracy','macro_f1'))}
        gates['class_support']=all(r.get('support_pixels',r.get('support',0))>=policy['min_class_support'] for r in result['per_class'])
        gates['baseline_regression']=baseline is None or result[score_key]>=baseline[score_key]-policy['max_regression']
        report={'metrics':result,'baseline':baseline,'baseline_definition':'same initial checkpoint before fine-tuning; new classifier head if required' if initial else 'registered baseline' if baseline else 'not available; no fictitious comparison',
            'gates':gates,'policy':policy,'weights_sha256':version.weights_sha256,'dataset_revision_id':revision.id,'dataset_manifest_sha256':revision.manifest_sha256,
            'test_samples':len(test),'test_image_sha256':[s['meta']['sha256'] for s in test],'data_source':manifest['validation']['source'],
            'scope':'held-out supplied dataset; source grouping does not prove patient-independent or clinical validity','clinical_validated':False}
        with SessionLocal() as db:
            row=db.get(EvaluationRun,id);row.result=report;row.state='passed' if all(gates.values()) else 'rejected';row.finished_at=utcnow()
            version=db.get(ModelVersion,row.model_version_id);version.status='evaluated' if row.state=='passed' else 'evaluation_failed';version.metrics_json={**(version.metrics_json or {}),'independent_evaluation':report};db.commit()
    except Exception as exc:
        with SessionLocal() as db:
            row=db.get(EvaluationRun,id);row.state='failed';row.error=str(exc)[:2000];row.finished_at=utcnow()
            version=db.get(ModelVersion,row.model_version_id)
            if version:version.status='evaluation_failed'
            db.commit()

def process_next_evaluation(device='cpu'):
    with SessionLocal() as db:
        rows=list(db.scalars(select(EvaluationRun).where(EvaluationRun.state=='queued').order_by(EvaluationRun.created_at).with_for_update(skip_locked=True)))
        row=next((r for r in rows if r.policy.get('device','cpu')==device),None)
        if not row:return False
        row.state='running';id=row.id;db.commit()
    process_evaluation(id);return True
