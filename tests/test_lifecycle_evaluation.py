from types import SimpleNamespace
import pytest
from app.core.errors import AppError
from app.models.entities import TrainingRun,ModelVersion
from app.models.lifecycle import EvaluationRun,DatasetRevision
from app.services import lifecycle_evaluation as evaluation
from app.services import lifecycle_training as training
from app.routers import lifecycle_evaluation as routes
from test_versioned_training import setup

def test_real_independent_evaluation_records_baseline_gates_hashes_and_failure(tmp_path,monkeypatch):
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
 evaluation.process_evaluation(eid)
 with sessions() as db:
  row=db.get(EvaluationRun,eid);assert row.state=='passed',row.error
  assert row.result['test_samples']==4 and row.result['baseline']['samples']==4
  assert row.result['weights_sha256']==version.weights_sha256 and not row.result['clinical_validated']
  assert row.result['metrics']['samples']==4 and row.result['baseline_definition'].startswith('same initial')
  assert db.get(ModelVersion,version.id).status=='evaluated'
  rejected=EvaluationRun(model_version_id=version.id,dataset_revision_id=revision_id,policy={**policy,'min_class_support':99},created_by='admin');db.add(rejected);db.commit();rid=rejected.id
 evaluation.process_evaluation(rid)
 with sessions() as db:assert db.get(EvaluationRun,rid).state=='rejected'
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
  version=ModelVersion(model_id=run.model_id,version='test',source='pretrained',status='ready');db.add(version);db.commit()
  body=routes.Evaluate(model_version_id=version.id,dataset_revision_id=revision_id,min_samples=2)
  row=routes.create(body,db,SimpleNamespace(id='admin'));assert row['state']=='queued'
  with pytest.raises(AppError) as err:routes.create(body,db,SimpleNamespace(id='admin'))
  assert err.value.code=='EVALUATION_ACTIVE'
  db.get(EvaluationRun,row['id']).state='rejected';db.commit()
  second=routes.create(body,db,SimpleNamespace(id='admin'))
  assert second['policy']['request_sequence']==2
  from app.services.model_releases import latest_evaluation
  assert latest_evaluation(db,version.id).id==second['id']

