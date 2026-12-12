"""Engineering contracts: installed resources do not require a training release."""
import hashlib
from types import SimpleNamespace
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import MLModel, ModelVersion
from app.models.entities import Deployment
from app.services import runtime_registry as registry, model_releases as releases


def test_verified_installed_weights_visible_selectable_and_task_bound(tmp_path,monkeypatch):
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    path=tmp_path/'engineering-resource';path.write_bytes(b'identity-only fixture, not a model')
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    contract=dict(key='virtual-shg',name='Resource fixture',task='image-to-image',kind='virtual_shg',algorithm='fixture-v1',path=str(path),sha=digest,source='https://example.test',license='test',note='engineering')
    monkeypatch.setattr(registry,'contracts',lambda _:[contract])
    monkeypatch.setattr(registry,'get_settings',lambda:SimpleNamespace(research_models_enabled=True))
    # Public choices use the same resource verifier, not a mocked availability flag.
    monkeypatch.setattr('app.core.config.get_settings',lambda:SimpleNamespace(research_models_enabled=True))
    with Session(engine) as db:
        vid=registry.sync_runtime_registry(db)[0];db.commit()
        item=next(x for x in releases.public_bindings(db)['items'] if x['kind']=='virtual_shg')
        assert item['current']['model_version_id']==vid
        assert item['versions'][0]['origin']=='installed' and item['versions'][0]['weights_sha256']==digest
        assert 'path' not in str(item) and str(path) not in str(item)
        assert releases.resolve_release_version(db,'virtual_shg','portal_demo',vid)[1]['origin']=='installed'
        with pytest.raises(AppError):releases.resolve_release_version(db,'virtual_her2','portal_demo',vid)
        model=MLModel(key='unreviewed',name='Unreviewed',task='image-to-image');db.add(model);db.flush()
        unreviewed=ModelVersion(model_id=model.id,version='v1',source='trained',params_json={'dataset_revision_id':'test'});db.add(unreviewed);db.flush()
        with pytest.raises(AppError):releases.resolve_release_version(db,'virtual_shg','portal_demo',unreviewed.id)
        path.write_bytes(b'corrupt')
        item=next(x for x in releases.public_bindings(db)['items'] if x['kind']=='virtual_shg')
        assert item['current'] is None and item['versions']==[]
        with pytest.raises(AppError):releases.resolve_release_version(db,'virtual_shg','portal_demo',vid)


def test_legacy_configured_classifier_reports_actual_hash_without_retraining(tmp_path,monkeypatch):
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    monkeypatch.setattr('app.core.config.get_settings',lambda:SimpleNamespace(research_models_enabled=False))
    path=tmp_path/'identity-only';path.write_bytes(b'engineering legacy checkpoint identity')
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    with Session(engine) as db:
        model=MLModel(key='legacy',name='Legacy classifier',task='classification');db.add(model);db.flush()
        version=ModelVersion(model_id=model.id,version='old',source='trained',weights_path=str(path));db.add(version);db.flush()
        db.add(Deployment(model_version_id=version.id,name='Engineering',endpoint='internal',device='cpu',state='healthy'));db.commit()
        choices=releases.installed_options(db,'tissue_semantic')
        assert choices[0]['weights_sha256']==digest and choices[0]['model_version_id']==version.id
        assert version.weights_sha256 is None  # Preserve the historical registry record.
        assert releases.resolve_release_version(db,'tissue_semantic','portal_demo',version.id)[0]==version.id
        version.weights_sha256='0'*64;db.commit()
        assert releases.installed_options(db,'tissue_semantic')==[]
