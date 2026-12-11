"""These checks run in the real PyTorch environment, with pinned existing weights."""
import gc
from types import SimpleNamespace
import numpy as np
import torch
from sqlalchemy import create_engine,select
from sqlalchemy.orm import Session
from app.core.db import Base
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import MLModel,ModelVersion
from app.models.lifecycle import ModelProfile
from app.services.model_catalog import sync_catalog,check_version,catalog_payload
from app.services.model_zoo import build_classifier
from app.routers.lifecycle_models import create,ModelCreate

def test_catalog_keeps_existing_categories_and_real_multi_model_architectures():
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    with Session(engine) as db:
        sync_catalog(db);db.commit()
        profiles=list(db.scalars(select(ModelProfile).where(ModelProfile.kind=='tissue_semantic')))
        assert {'resnet18','resnet34','mobilenet_v3_small'}<={p.adapter for p in profiles}
        created=create(ModelCreate(name='independent tissue model',kind='tissue_semantic',adapter='resnet18'),db,SimpleNamespace(id='admin'))
        assert created['kind']=='tissue_semantic' and created['versions']==[]
        assert all(p.kind!='invented' for p in db.scalars(select(ModelProfile)))
        try:create(ModelCreate(name='wrong',kind='virtual_shg',adapter='resnet18'),db,SimpleNamespace(id='admin'))
        except AppError as exc:assert exc.code=='MODEL_TASK_MISMATCH'
        else:assert False
    for arch in ('resnet18','resnet34','mobilenet_v3_small','pathmnist_resnet18'):
        model=build_classifier(arch,9,pretrained=False).eval()
        with torch.inference_mode():prediction=model(torch.zeros((1,3,28 if arch.startswith('pathmnist') else 64,28 if arch.startswith('pathmnist') else 64)))
        assert prediction.shape==(1,9) and torch.isfinite(prediction).all()
        del model;gc.collect()

def test_real_pathmnist_catalog_load_and_corrupt_hash_rejection():
    settings=get_settings()
    assert settings.fine_tissue_weights_path,'Real pinned PathMNIST weights required for integration acceptance'
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    with Session(engine) as db:
        sync_catalog(db);db.commit()
        p=db.scalar(select(ModelProfile).where(ModelProfile.adapter=='pathmnist_resnet18'))
        version=db.scalar(select(ModelVersion).where(ModelVersion.model_id==p.model_id))
        result=check_version(db,version.id)
        assert result['real_forward_pass'] and result['shape']==[1,9]
        original=version.weights_sha256;version.weights_sha256='0'*64
        try:check_version(db,version.id)
        except AppError as exc:assert exc.code=='WEIGHTS_NOT_VERIFIED'
        else:assert False
        version.weights_sha256=original
