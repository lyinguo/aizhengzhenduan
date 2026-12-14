from types import SimpleNamespace
from pathlib import Path
import pytest
from app.core.errors import AppError
from app.models.entities import TrainingRun,ModelVersion,MLModel
from app.models.lifecycle import EvaluationRun,ModelRelease
from app.services import lifecycle_training as training
from app.services import lifecycle_evaluation as evaluation
from app.services import model_releases as release
from app.routers import lifecycle_releases as routes
from test_versioned_training import setup

def demo(db,tmp_path):
 from app.models.entities import Slide,DemoSlide
 from app.services.synthetic import generate_slide
 path=tmp_path/'public.tif'
 generate_slide(path,width=512,height=512,levels=2)
 db.add(Slide(id='public',name='Synthetic',project_id='test',width0=512,height0=512,state='ready',source_path=str(path),tags=['synthetic']))
 db.flush()
 db.add(DemoSlide(slide_id='public',title='Synthetic',visible=True))
 db.commit()

def ready(tmp_path,monkeypatch,*,with_license=True):
 sessions,(id,rid)=setup(tmp_path,monkeypatch,with_license=with_license);monkeypatch.setattr(evaluation,'SessionLocal',sessions)
 with sessions() as db:
  demo(db,tmp_path)
  row=db.get(TrainingRun,id);row.config_json={**row.config_json,'pause_requested':False,'epochs':1};m=db.get(MLModel,row.model_id);m.license='BSD-3-Clause';db.commit()
 training.run_versioned_training(id)
 with sessions() as db:
  version=db.get(TrainingRun,id).model_version_id
  row=EvaluationRun(model_version_id=version,dataset_revision_id=rid,policy={'accuracy':0.,'macro_f1':0.,'min_samples':2,'min_class_support':1,'max_regression':1.,'device':'cpu'},created_by='admin');db.add(row);db.commit();eid=row.id
 evaluation.process_evaluation(eid)
 return sessions,version,eid

def test_review_real_smoke_atomic_publication_environment_and_rollback(tmp_path,monkeypatch):
 sessions,vid,eid=ready(tmp_path,monkeypatch);user=SimpleNamespace(id='admin')
 with sessions() as db:
  body=routes.ReleaseCreate(kind='tissue_semantic',model_version_id=vid,evaluation_id=eid)
  created=routes.create(body,db,user);row=db.get(ModelRelease,created['id'])
  with pytest.raises(AppError) as e:release.publish(db,row,0)
  assert e.value.code=='REVIEW_REQUIRED'
  check=routes.check(row.id,db,user);assert check['api_smoke'] and check['real_forward_pass'] and check['output_shape']==[1,2]
  routes.approve(row.id,db,user)
  binding=release.publish(db,row,0);assert binding.generation==1 and binding.release_id==row.id
  assert release.resolve_release_version(db,'tissue_semantic','portal_demo')[0]==vid
  assert release.resolve_release_version(db,'tissue_semantic','production')==(None,None)
  assert next(x for x in release.public_bindings(db)['items'] if x['kind']=='tissue_semantic')['current'] is not None
  with pytest.raises(AppError) as e:routes.archive(vid,db,user,True)
  assert e.value.code=='MODEL_IN_USE'
  release.rollback(db,row,1);assert binding.generation==2 and binding.release_id is None
  assert routes.archive(vid,db,user,True)['status']=='archived'
  assert routes.archive(vid,db,user,False)['status']=='evaluated'
  assert release.resolve_release_version(db,'tissue_semantic','portal_demo')==(None,None)
  with pytest.raises(AppError):release.rollback(db,row,1)
  row2=db.get(ModelRelease,routes.create(body,db,user)['id']);routes.approve(row2.id,db,user)
  original=Path(db.get(ModelVersion,vid).weights_path).read_bytes()
  Path(db.get(ModelVersion,vid).weights_path).write_bytes(b'bad-checkpoint')
  with pytest.raises(AppError) as e:release.publish(db,row2,2)
  assert e.value.code=='RELEASE_SMOKE_FAILED' and row2.state=='failed'
  assert release.binding_for(db,'tissue_semantic','portal_demo').release_id is None
  Path(db.get(ModelVersion,vid).weights_path).write_bytes(original)

def test_latest_failed_evaluation_blocks_publish_and_commercial_requires_license(tmp_path,monkeypatch):
 sessions,vid,eid=ready(tmp_path,monkeypatch);user=SimpleNamespace(id='admin')
 with sessions() as db:
  body=routes.ReleaseCreate(kind='tissue_semantic',model_version_id=vid,evaluation_id=eid,intended_use='commercial')
  with pytest.raises(AppError) as e:routes.create(body,db,user)
  assert e.value.code=='COMMERCIAL_LICENSE_REQUIRED'
  body.intended_use='research';row=routes.create(body,db,user)
  v=db.get(ModelVersion,vid)
  failed=EvaluationRun(model_version_id=vid,dataset_revision_id=v.params_json['dataset_revision_id'],created_by='admin',state='rejected');db.add(failed);db.commit()
  with pytest.raises(AppError) as e:routes.approve(row['id'],db,user)
  assert e.value.code=='EVALUATION_REQUIRED'


def test_invisible_demo_aborts_switch_and_rolls_back_transaction(tmp_path,monkeypatch):
 from app.models.entities import DemoSlide
 sessions,vid,eid=ready(tmp_path,monkeypatch)
 user=SimpleNamespace(id='admin')
 with sessions() as db:
  def staged():
   body=routes.ReleaseCreate(kind='tissue_semantic',model_version_id=vid,evaluation_id=eid)
   key=routes.create(body,db,user)['id']
   routes.approve(key,db,user)
   routes.stage(key,db,user)
   return db.get(ModelRelease,key)
  first=staged()
  release.publish(db,first,0)
  second=staged()
  with pytest.raises(AppError) as e:release.publish(db,second,0)
  assert e.value.code=='RELEASE_CONFLICT'
  db.query(DemoSlide).one().visible=False
  db.commit()
  with pytest.raises(AppError):release.publish(db,second,1)
  assert second.state=='failed' and second.checks['binding_unchanged']
  binding=release.binding_for(db,first.kind,first.environment)
  assert binding.generation==1 and binding.release_id==first.id


def test_no_license_allows_training_and_evaluation_but_blocks_publication(tmp_path, monkeypatch):
    sessions, vid, eid = ready(tmp_path, monkeypatch, with_license=False)
    with sessions() as db:
        assert db.get(EvaluationRun, eid).state == "passed"
        row = ModelRelease(kind="tissue_semantic", model_version_id=vid, evaluation_id=eid,
                           environment="portal_demo")
        with pytest.raises(AppError) as error:
            release.license_check(db, row, "research")
        assert error.value.code == "LICENSE_UNSPECIFIED"
