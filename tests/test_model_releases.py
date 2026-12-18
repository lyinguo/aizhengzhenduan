from types import SimpleNamespace
from pathlib import Path
import pytest
from app.core.errors import AppError
from app.models.entities import TrainingRun,ModelVersion,MLModel
from app.models.lifecycle import EvaluationRun,ModelRelease,ModelEdition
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

def test_compact_lists_preserve_details(tmp_path,monkeypatch):
 from app.routers import lifecycle_evaluation as evaluations
 from app.services import model_editions
 sessions,vid,eid=ready(tmp_path,monkeypatch)
 user=SimpleNamespace(id='admin')
 with sessions() as db:
  record=evaluations.listing(db,user,compact=True)['items'][0]
  assert record['id']==eid and set(record['result'])=={'progress'}
  assert 'metrics' in evaluations.listing(db,user)['items'][0]['result']
  model_editions.index_existing(db)
  entry=next(r for r in model_editions.history(db,compact=True) if r['version_id']==vid)
  detail,=model_editions.history(db,edition_id=entry['id'])
  assert detail['version_id']==vid and detail['metrics']
  created=routes.create(routes.ReleaseCreate(kind='tissue_semantic',model_version_id=vid,evaluation_id=eid),db,user)
  assert [r['id'] for r in routes.listing(db,user)['items']]==[created['id']]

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

def test_legacy_rejected_score_can_be_listed_without_changing_the_default(tmp_path, monkeypatch):
 from app.routers import lifecycle_evaluation as evaluations
 from app.services import model_editions
 sessions,vid,eid=ready(tmp_path,monkeypatch)
 user=SimpleNamespace(id='admin')
 with sessions() as db:
  ev=db.get(EvaluationRun,eid)
  ev.state='rejected'
  ev.result={**ev.result,'gates':{'accuracy':False},'policy':{'accuracy':1,'min_samples':999,'device':'cpu'}}
  version=db.get(ModelVersion,vid)
  version.status='evaluation_failed'
  db.commit()
  model_editions.index_existing(db)
  history=next(e for e in model_editions.history(db) if e['version_id']==vid)
  assert history['status']=='evaluated' and history['evaluation']['state']=='completed'
  record=evaluations.detail(eid,db,user)
  assert record['state']=='completed' and record['result']['metrics']==ev.result['metrics']
  assert next(v for m in evaluations.evaluation_options(db,user)['models'] for v in m['versions'] if v['id']==vid)['status']=='evaluated'
  assert 'gates' not in evaluations.export(eid,db,user).body.decode()
  assert 'gates' not in record['result'] and record['result']['policy']=={'device':'cpu'}
  assert evaluations.listing(db,user,latest_only=True)['items']==[dict(model_version_id=vid,id=eid,state='completed')]
  rid=routes.create(routes.ReleaseCreate(kind='tissue_semantic',model_version_id=vid,evaluation_id=eid),db,user)['id']
  routes.approve(rid,db,user)
  routes.stage(rid,db,user)
  options=release.analysis_options(db,'production')['tissue_semantic']
  assert any(v['model_version_id']==vid for v in options['model_versions'])
  assert not options['current_model'] or options['current_model']['model_version_id']!=vid
  assert ev.state=='rejected' and ev.result['gates']=={'accuracy':False}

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
        assert db.get(EvaluationRun, eid).state == "completed"
        row = ModelRelease(kind="tissue_semantic", model_version_id=vid, evaluation_id=eid,
                           environment="portal_demo")
        with pytest.raises(AppError) as error:
            release.license_check(db, row, "research")
        assert error.value.code == "LICENSE_UNSPECIFIED"


@pytest.mark.parametrize("environment", ["production", "portal_demo"])
def test_select_listed_for_one_slide_without_switching_defaults(tmp_path, monkeypatch, environment):
    from app.services.inference import resolve_classifier
    from app.models.entities import Project, Job
    from app.routers import jobs
    from starlette.requests import Request
    import numpy as np

    sessions, vid, eid = ready(tmp_path, monkeypatch)
    admin = SimpleNamespace(id="admin", is_superuser=True)
    with sessions() as db:
        db.add(Project(id="test", name="isolated"))
        db.commit()
        body = routes.ReleaseCreate(kind="tissue_semantic", model_version_id=vid,
                                    evaluation_id=eid, environment=environment)
        rid = routes.create(body, db, admin)["id"]
        routes.approve(rid, db, admin)
        with pytest.raises(AppError):
            release.resolve_release_version(db, body.kind, environment, vid)
        assert routes.stage(rid, db, admin)["training_name"] == "real cpu test"
        binding = release.binding_for(db, body.kind, environment)
        assert binding.release_id is None and binding.generation == 0
        assert release.resolve_release_version(db, body.kind, environment) == (None, None)
        assert not next(b for b in release.public_bindings(db,environment)["items"]
                        if b["kind"] == body.kind)["versions"]
        catalog = jobs.list_kinds("test", db, admin, "production")["items"]
        item = next(o for o in catalog if o["kind"] == body.kind)
        option = next(o for o in item["model_versions"] if o["model_version_id"] == vid)
        assert option["state"] == "listed" and option["training_name"] == "real cpu test"
        assert option["environment"] == environment and item["current_model"] is None
        other = "portal_demo" if environment == "production" else "production"
        with pytest.raises(AppError):
            release.resolve_release_version(db, body.kind, other, vid)
        with pytest.raises(AppError):
            release.resolve_release_version(db, "tumor_heatmap", environment, vid)
        req = Request({"type":"http","headers":[],"client":("127.0.0.1", 1234)})
        result = jobs.create_job("test", "public", jobs.JobCreate(kind=body.kind, model_version_id=vid,
                                 params={"model_environment":environment}), req, db, admin)
        job = db.get(Job, result["id"])
        assert job.model_version_id == vid and job.input_json["model_release"]["id"] == rid
        bundle, _, meta = resolve_classifier(db, job.model_version_id, "cpu", kind=job.kind)
        assert meta["weights_sha256"] == option["weights_sha256"]
        scores = bundle.predict_proba([np.zeros((32, 32, 3), dtype=np.uint8)])
        assert scores.shape == (1, 2) and np.isfinite(scores).all()
        assert binding.release_id is None and binding.generation == 0
        db.add(EvaluationRun(model_version_id=vid, dataset_revision_id=db.get(EvaluationRun,eid).dataset_revision_id,
                             policy={"request_sequence":99}, created_by="admin", state="rejected"))
        db.commit()
        assert not release.analysis_options(db, "production")[body.kind]["model_versions"]
        with pytest.raises(AppError) as failure:
            release.resolve_release_version(db, body.kind, environment, vid)
        assert failure.value.code == "EVALUATION_REQUIRED"


def test_specialists_are_explicit_trials_only(tmp_path, monkeypatch):
    sessions, _ = setup(tmp_path, monkeypatch)
    with sessions() as db:
        model = db.query(MLModel).first()
        for ordinal, kind in enumerate(("fine_tissue", "lung_segmentation", "virtual_shg", "virtual_her2", "nuclei_segmentation"), 1):
            version = ModelVersion(model_id=model.id, version=kind, source="trained", status="evaluated")
            db.add(version)
            db.flush()
            db.add(ModelEdition(model_id=model.id, version_id=version.id, ordinal=ordinal))
            evaluation = EvaluationRun(model_version_id=version.id, dataset_revision_id="test",
                                       state="passed", created_by="admin")
            db.add(evaluation)
            db.flush()
            row = ModelRelease(kind=kind, model_version_id=version.id, evaluation_id=evaluation.id,
                               environment="portal_demo", state="listed", created_by="admin",
                               checks={"publish_smoke": {"api_smoke": True}})
            db.add(row)
            db.flush()
            def choices():
                entry = release.analysis_options(db, "production")[kind]
                assert not entry["current_model"] or entry["current_model"]["model_version_id"] != version.id
                return [v for v in entry["model_versions"] if v["model_version_id"] == version.id]

            if kind in ("fine_tissue", "lung_segmentation"):
                assert choices()[0]["number"] == f"V{ordinal}"
                assert choices()[0]["environment"] == "portal_demo"
                row.state = "published"
                db.flush()
                assert choices()[0]["state"] == "published"
                version.status = "archived"
                db.flush()
                assert not choices()
                version.status = "evaluated"
                row.state = "rolled_back"
                db.flush()
            assert not choices()
            with pytest.raises(AppError):
                release.resolve_release_version(db, kind, "portal_demo", version.id)
