from types import SimpleNamespace
import pytest
from app.core.errors import AppError
from app.models.entities import TrainingRun,ModelVersion
from app.models.lifecycle import EvaluationRun,DatasetRevision
from app.services import lifecycle_evaluation as evaluation
from app.services import lifecycle_training as training
from app.routers import lifecycle_evaluation as routes
from test_versioned_training import setup

def test_real_independent_evaluation_records_baseline_metrics_hashes_and_failure(tmp_path,monkeypatch):
 sessions,(id,revision_id)=setup(tmp_path,monkeypatch)
 monkeypatch.setattr(evaluation,'SessionLocal',sessions)
 with sessions() as db:
  run=db.get(TrainingRun,id);run.config_json={**run.config_json,'pause_requested':False,'epochs':1};db.commit()
 training.run_versioned_training(id)
 with sessions() as db:
  run=db.get(TrainingRun,id);assert run.state=='succeeded'
  version=db.get(ModelVersion,run.model_version_id)
  policy={'accuracy':0.,'macro_f1':0.,'mean_iou':0.,'mean_dice':0.,'min_samples':2,'min_class_support':1,'max_regression':1.,'device':'cpu'}
  row=EvaluationRun(model_version_id=version.id,dataset_revision_id=revision_id,policy=policy,created_by='admin');db.add(row);db.commit();eid=row.id
 from sqlalchemy import event
 snapshots=[]
 def capture(mapper,connection,row):
  snapshots.append(dict(row.result['progress']))
 event.listen(EvaluationRun,'after_update',capture)
 try:
  evaluation.process_evaluation(eid)
 finally:
  event.remove(EvaluationRun,'after_update',capture)
 assert list(dict.fromkeys(s['phase'] for s in snapshots))==['verify','load','current','load_baseline','baseline','score','complete']
 assert next(s for s in snapshots if s['phase']=='load_baseline')['current']==4
 assert snapshots[-1]['current']==snapshots[-1]['baseline']==snapshots[-1]['test_samples']==4
 with sessions() as db:
  row=db.get(EvaluationRun,eid);assert row.state=='completed',row.error
  assert row.result['test_samples']==4 and row.result['baseline']['samples']==4
  assert row.result['weights_sha256']==version.weights_sha256 and not row.result['clinical_validated']
  assert row.result['metrics']['samples']==4 and row.result['baseline_definition'].startswith('same initial')
  assert db.get(ModelVersion,version.id).status=='evaluated'
  detail=routes.detail(eid,db,None)
  assert detail['latest_id']==eid and detail['dataset_version']=='v1'
  assert 'test_image_sha256' not in detail['result']
  assert b'test_image_sha256' in routes.export(eid,db,None).body
  rejected=EvaluationRun(model_version_id=version.id,dataset_revision_id=revision_id,policy={**policy,'min_class_support':99},created_by='admin');db.add(rejected);db.commit();rid=rejected.id
 evaluation.process_evaluation(rid)
 with sessions() as db:
  complete=db.get(EvaluationRun,rid)
  assert complete.state=='completed' and 'gates' not in complete.result
  assert complete.result['policy']=={'device':'cpu'}
  assert complete.result['metrics']['macro_f1']>=0
  failed=EvaluationRun(model_version_id=version.id,dataset_revision_id=revision_id,policy={**policy,'min_samples':99},created_by='admin')
  db.add(failed);db.commit();fid=failed.id
  # A broken baseline is a real execution error, independent of scores.
  v=db.get(ModelVersion,version.id)
  v.params_json={**v.params_json,'initial_checkpoint_sha256':'wrong'}
  db.commit()
 evaluation.process_evaluation(fid)
 with sessions() as db:
  failure=db.get(EvaluationRun,fid)
  assert failure.state=='failed' and failure.result['progress']['current']==4 and 'BASELINE_CHECKPOINT_CHANGED' in failure.error
  assert 'metrics' not in failure.result
 with sessions() as db:
  rev=db.get(DatasetRevision,revision_id);manifest=rev.manifest_json
  train_sample=next(s for s in manifest['samples'] if s['split']=='train')
  test_sample=next(s for s in manifest['samples'] if s['split']=='test')
  target={**manifest,'samples':[{**test_sample,'meta':{**test_sample['meta'],'group_id':train_sample['meta']['group_id']}}]}
  with pytest.raises(RuntimeError,match='EVALUATION_DATA_LEAKAGE'):evaluation.assert_independence(target,manifest)

def test_evaluation_api_contract_and_duplicate_guard(tmp_path,monkeypatch):
 sessions,(id,revision_id)=setup(tmp_path,monkeypatch)
 monkeypatch.setattr(routes,'device_status',lambda db,d:{'available':True})
 with sessions() as db:
  run=db.get(TrainingRun,id)
  from app.services.dataset_versions import sha
  checkpoint=tmp_path/'test-checkpoint'
  checkpoint.write_bytes(b'check integrity only')
  version=ModelVersion(model_id=run.model_id,version='test',source='pretrained',status='ready',
                       weights_path=str(checkpoint),weights_sha256=sha(checkpoint));db.add(version);db.commit()
  body=routes.Evaluate(model_version_id=version.id,dataset_revision_id=revision_id,min_samples=2)
  row=routes.create(body,db,SimpleNamespace(id='admin'));assert row['state']=='queued'
  assert row['policy']=={'device':'cpu','request_sequence':1}
  assert row['result']['progress']==dict(phase='queued',current=0,baseline=0,test_samples=4,compare=False)
  with pytest.raises(AppError) as err:routes.create(body,db,SimpleNamespace(id='admin'))
  assert err.value.code=='EVALUATION_ACTIVE'
  db.get(EvaluationRun,row['id']).state='rejected';db.commit()
  second=routes.create(body,db,SimpleNamespace(id='admin'))
  assert second['policy']['request_sequence']==2
  from app.services.model_releases import latest_evaluation
  assert latest_evaluation(db,version.id).id==second['id']
  assert routes.detail(row['id'],db,None)['latest_id']==second['id']


def test_release_picker_includes_versions_older_than_history_page(tmp_path, monkeypatch):
 sessions,_=setup(tmp_path,monkeypatch)
 with sessions() as db:
  for number in range(101):
   db.add(EvaluationRun(model_version_id=str(number), dataset_revision_id='rev', state='completed',
                        created_by='admin', policy={'request_sequence':1}))
  db.add(EvaluationRun(model_version_id='7', dataset_revision_id='rev', state='failed',
                       created_by='admin', policy={'request_sequence':2}))
  db.commit()
  assert len(routes.listing(db,None,compact=True)['items'])==100
  latest=routes.listing(db,None,latest_only=True)['items']
  assert len(latest)==101
  assert next(row for row in latest if row['model_version_id']=='7')['state']=='failed'
  assert all(set(row)=={'id','state','model_version_id'} for row in latest)


def test_progress_counts_only_consumed_batches_including_short_tail(monkeypatch):
 snapshots=[]
 progress=evaluation.EvaluationProgress('unit',5,False)
 monkeypatch.setattr(progress,'update',lambda phase,**kw:snapshots.append((phase,progress.data['current'])))
 class Batches:
  dataset=range(5)
  def __iter__(self):
   for n in [2,2,1]:
    yield list(range(n)),None
 def consume(model,loader,*args):
  assert len(loader.dataset)==5
  for index,(x,y) in enumerate(loader):
   assert progress.data['current']==index*2
 monkeypatch.setattr(evaluation,'metric',consume)
 progress.measure('current',None,Batches(),None,None,'cpu')
 assert snapshots==[('current',n) for n in (0,2,4,5)]

