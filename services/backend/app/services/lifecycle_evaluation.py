"""Independent held-out evaluation; never choose training epochs on test scores."""
from pathlib import Path
from time import monotonic
from sqlalchemy import select
import torch
from torch.utils.data import DataLoader
from app.core.db import SessionLocal
from app.models.entities import ModelVersion,TrainingRun,utcnow
from app.models.lifecycle import EvaluationRun,DatasetRevision,ModelProfile
from app.services.lifecycle_training import verified_revision,load_trained,network,checkpoint_state,VersionedSamples,metric
from app.services.dataset_versions import sha
from app.services import preset_tuning as tune


class EvaluationProgress:
    """Persist observed batches, including the second pass when a baseline exists."""
    def __init__(self, key, total, compare):
        self.key = key
        self.last_write = None
        self.data = dict(test_samples=total, compare=compare, current=0, baseline=0,
                         started_at=utcnow().isoformat()+'Z')

    def update(self, phase, *, force=True):
        now = monotonic()
        if not force and self.last_write is not None and now - self.last_write < 2:
            return
        self.data.update(phase=phase, updated_at=utcnow().isoformat()+'Z')
        with SessionLocal() as db:
            row = db.get(EvaluationRun, self.key)
            if row.state not in ('queued', 'running'):
                raise RuntimeError('EVALUATION_NOT_ACTIVE')
            row.state = 'running'
            row.result = {'progress':dict(self.data)}
            db.commit()
        self.last_write = now

    def measure(self, stage, model, loader, labels, adapter, device):
        self.update(stage)
        progress = self

        class Batches:
            dataset = loader.dataset

            def __iter__(self):
                for batch in loader:
                    yield batch
                    # The metric consumer has finished this batch before requesting another.
                    progress.data[stage] += len(batch[0])
                    progress.update(stage, force=False)

        return metric(model, Batches(), labels, adapter, device)

def assert_independence(target,training):
    observed=[s for s in target['samples'] if s['split']=='test']
    learned=[s for s in training['samples'] if s['split'] in {'train','val'}]
    seen_hash={s['meta']['sha256'] for s in learned};seen_groups={s['meta'].get('group_id') for s in learned}
    if any(s['meta']['sha256'] in seen_hash or s['meta'].get('group_id') in seen_groups for s in observed):raise RuntimeError('EVALUATION_DATA_LEAKAGE')

def process_evaluation(id):
    try:
        with SessionLocal() as db:
            row=db.get(EvaluationRun,id);version=db.get(ModelVersion,row.model_version_id);profile=db.get(ModelProfile,version.model_id);revision=db.get(DatasetRevision,row.dataset_revision_id)
            policy=dict(row.policy);params=version.params_json or {};device=policy['device']
            initial=params.get('initial_checkpoint_path')
            baseline_id=row.baseline_version_id
            samples_count=sum(s['split']=='test' for s in revision.manifest_json['samples'])
            progress=EvaluationProgress(id,samples_count,bool(initial or baseline_id))
            progress.update('verify')
            manifest=verified_revision(revision)
            trained_revision=db.get(DatasetRevision,params.get('dataset_revision_id')) if params.get('dataset_revision_id') else None
            if version.source=='trained' and not trained_revision:raise RuntimeError('TRAINING_DATA_VERSION_NOT_TRACEABLE')
            if trained_revision:
                training = manifest if trained_revision.id==revision.id else verified_revision(trained_revision)
                assert_independence(manifest,training)
            version.status='evaluating';db.commit()
        progress.update('load')
        model,labels=load_trained(version,profile,device);test=[s for s in manifest['samples'] if s['split']=='test']
        if len(test)<policy['min_samples']:raise RuntimeError('INSUFFICIENT_INDEPENDENT_TEST_SAMPLES')
        samples=tune.DenseSamples if profile.adapter in tune.DENSE else VersionedSamples
        loader=DataLoader(samples(test,labels,profile.adapter,int(params.get('input_size') or profile.contract['input_size'])),batch_size=profile.contract.get('max_batch_size',16))
        result=progress.measure('current',model,loader,labels,profile.adapter,device);baseline=None
        del model
        if initial or baseline_id:
            progress.update('load_baseline')
        if initial:
            if not Path(initial).is_file() or sha(initial)!=params.get('initial_checkpoint_sha256'):raise RuntimeError('BASELINE_CHECKPOINT_CHANGED')
            base=network(profile.adapter,labels);base.load_state_dict(checkpoint_state(torch.load(initial,map_location='cpu',weights_only=True),profile.adapter),strict=True);base.to(device).eval()
            baseline=progress.measure('baseline',base,loader,labels,profile.adapter,device)
        elif baseline_id:
            with SessionLocal() as db:original=db.get(ModelVersion,baseline_id)
            base,base_labels=load_trained(original,profile,device)
            if base_labels!=labels:raise RuntimeError('BASELINE_LABELS_MISMATCH')
            baseline=progress.measure('baseline',base,loader,labels,profile.adapter,device)
        progress.update('score')
        score_key=tune.score_key(profile.adapter)
        gates={key:result.get(key,0)>=policy[key] for key in (('mean_iou','mean_dice') if profile.adapter=='lung_unet' else ('accuracy','macro_f1'))}
        if profile.adapter in tune.PAIRS:
            gates={'psnr':result['psnr']>=policy['psnr'],'mae':result['mae']<=policy['max_mae']}
        elif profile.adapter=='hovernext':
            gates={'dice':result['dice']>=policy['mean_dice'],'iou':result['iou']>=policy['mean_iou'],
                   'typed_pixel_accuracy':result['typed_pixel_accuracy']>=policy['typed_pixel_accuracy']}
        if profile.adapter not in tune.PAIRS:
            gates['class_support']=all(r.get('support_pixels',r.get('support',0))>=policy['min_class_support'] for r in result['per_class'])
        gates['baseline_regression']=baseline is None or result[score_key]>=baseline[score_key]-policy['max_regression']
        report={'progress':{**progress.data,'phase':'complete'},'score_key':score_key,'delta':result[score_key]-baseline[score_key] if baseline else None,
            'base_version_id':params.get('base_version_id'),'base_weights_sha256':params.get('base_weights_sha256'),
            'base_head_reinitialized':params.get('base_head_reinitialized',False),'metrics':result,'baseline':baseline,'baseline_definition':'same initial checkpoint before fine-tuning; new classifier head if required' if initial else 'registered baseline' if baseline else 'not available; no fictitious comparison',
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
