from pathlib import Path

import pytest

from app.core.errors import AppError
from app.models.entities import Dataset, TrainingRun
from app.models.lifecycle import DatasetRevision, ModelProfile
from app.routers import lifecycle_training as routes
from test_versioned_training import setup


def test_summary_no_file_io_and_rechecks_before_training(tmp_path, monkeypatch):
    sessions, (run_id, revision_id) = setup(tmp_path, monkeypatch)
    with sessions() as db:
        run = db.get(TrainingRun, run_id)
        model = db.get(ModelProfile, run.model_id)
        model.contract = {**model.contract, 'training_modes': ['scratch']}
        def options():
            return routes.training_data(db, None, run.model_id, 'tissue_semantic', catalog_only=True)
        verified = routes.training_data(db, None, run.model_id, 'tissue_semantic')['items']
        assert len(verified) == 1
        with monkeypatch.context() as patch:
            patch.setattr(routes, 'verified_revision', lambda *a, **kw: pytest.fail('read sample files'))
            assert options() == {'items': verified, 'pending_verification': True}
            model.contract = {**model.contract, 'labels': ['a', 'c']}
            assert not options()['items']
            model.contract = {**model.contract, 'labels': ['a', 'b']}
            dataset = db.get(Dataset, run.dataset_id)
            dataset.state = 'archived'
            assert not options()['items']
            dataset.state = 'ready'
        revision = db.get(DatasetRevision, revision_id)
        Path(revision.manifest_json['samples'][0]['image_path']).unlink()
        assert not routes.training_data(db, None, run.model_id, 'tissue_semantic')['items']
        body = routes.Train(name='invalid', model_id=run.model_id, dataset_revision_id=revision_id, mode='scratch')
        with pytest.raises(AppError) as exc:
            routes.create(body, db, None)
        assert exc.value.code == 'REVISION_TAMPERED'


def test_legacy_snapshot_checks_split_coverage(tmp_path, monkeypatch):
    sessions, (run_id, revision_id) = setup(tmp_path, monkeypatch)
    with sessions() as db:
        run = db.get(TrainingRun, run_id)
        model = db.get(ModelProfile, run.model_id)
        model.contract = {**model.contract, 'training_modes': ['scratch']}
        row = db.get(DatasetRevision, revision_id)
        report = dict(row.manifest_json['validation'])
        report.pop('split_labels')
        row.manifest_json = {**row.manifest_json, 'validation': report}
        def options():
            return routes.training_data(db, None, run.model_id, 'tissue_semantic', catalog_only=True)['items']
        assert [item['id'] for item in options()] == [revision_id]
        samples = [{**s, 'label': 'a'} if s['split'] == 'val' else s for s in row.manifest_json['samples']]
        row.manifest_json = {**row.manifest_json, 'samples': samples}
        assert not options()
