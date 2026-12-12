"""Engineering contracts: installed resources do not require a training release."""
import hashlib
from types import SimpleNamespace
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import MLModel, ModelVersion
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
