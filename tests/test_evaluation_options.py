import json
from types import SimpleNamespace

import pytest
from app.core.errors import AppError
from app.models.entities import Dataset, ModelVersion, TrainingRun
from app.models.lifecycle import ModelProfile, EvaluationRun
from app.routers import lifecycle_evaluation as routes
from app.services.dataset_versions import sha
from test_versioned_training import setup


def test_evaluation_options_are_metadata_only(tmp_path, monkeypatch):
    sessions, (run_id, revision_id) = setup(tmp_path, monkeypatch)
    with sessions() as db:
        run = db.get(TrainingRun, run_id)
        profile = db.get(ModelProfile, run.model_id)
        profile.contract = {**profile.contract, 'training_modes': ['head']}
        path = tmp_path / 'weight-integrity-test'
        path.write_bytes(b'file for hash verification')
        v = ModelVersion(model_id=run.model_id, version='V7', source='trained', status='ready',
            training_run_id=run_id, weights_path=str(path), weights_sha256=sha(path),
            params_json={'labels':['a','b'], 'dataset_revision_id':revision_id,
                         'lifecycle_kind':profile.kind, 'unrelated':'not-for-options'})
        db.add(v)
        db.commit()
        user = SimpleNamespace(id='admin')
        with monkeypatch.context() as patch:
            patch.setattr(routes, 'selection_hash', lambda *_: pytest.fail('read weight contents'))
            patch.setattr(routes, 'verified_revision', lambda *_: pytest.fail('read samples'))
            result = routes.evaluation_options(db, user)
        option = result['models'][0]['versions'][0]
        assert option['id'] == v.id and option['weights_state'] == 'registered-local'
        assert option['training_name'] == run.name and option['number'] == 'V7'
        assert option['params']['dataset_revision_id'] == revision_id
        revision = result['datasets'][0]['revisions'][0]
        assert revision['id'] == revision_id and revision['validation']['split_labels']['test'] == ['a','b']
        payload = json.dumps(result)
        for token in ('unrelated', 'image_path', 'weights_path', 'manifest_json', 'artifact_dir', str(path)):
            assert token not in payload
        body = routes.Evaluate(model_version_id=v.id, dataset_revision_id=revision_id)
        path.write_bytes(b'changed')
        with pytest.raises(AppError) as exc:
            routes.create(body, db, user)
        assert exc.value.code == 'WEIGHTS_NOT_VERIFIED'
        db.get(Dataset,run.dataset_id).state = 'archived'
        db.flush()
        assert not routes.evaluation_options(db, user)['datasets']
        with pytest.raises(AppError) as exc:
            routes.create(body, db, user)
        assert exc.value.code == 'REVISION_NOT_READY'
        assert db.query(EvaluationRun).count() == 0
