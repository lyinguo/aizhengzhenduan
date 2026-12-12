"""Actual decoding of user images into the existing slide/inference pipeline."""
from pathlib import Path
import json
import numpy as np
import pytest
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.models.entities import Slide
from app.services import importer
from app.services.slide_io import SlideReader


@pytest.mark.parametrize('suffix',['png','jpg','webp'])
def test_uploaded_raster_preserves_decoded_pixels_and_original_bytes(tmp_path,monkeypatch,suffix):
    monkeypatch.setattr(importer.settings,'data_root',tmp_path)
    folder=tmp_path/'uploads'/'engineering';folder.mkdir(parents=True)
    source=folder/f'source.{suffix}'
    pixels=np.random.default_rng(9).integers(0,256,(79,101,3),dtype=np.uint8)
    Image.fromarray(pixels).save(source)
    original=source.read_bytes()
    with Image.open(source) as image:expected=np.asarray(image.convert('RGB')).copy()
    engine=create_engine('sqlite://');Base.metadata.create_all(engine)
    with Session(engine) as db:
        slide=Slide(project_id='engineering',name=source.name,source_path=str(source));db.add(slide);db.commit()
        importer.import_slide(db,slide)
        assert slide.state=='ready' and (slide.width0,slide.height0)==(101,79)
        assert slide.mpp_x is None and slide.mpp_y is None
        assert source.read_bytes()==original and Path(slide.thumbnail_path).is_file()
        reader=SlideReader(slide.source_path)
        assert np.array_equal(reader.read_region(0,0,101,79),expected)
        assert reader.read_region(-2,-2,2,2).min()==255
        provenance=json.loads((folder/'raster-source.json').read_text())
        assert provenance['analysis_sha256']==slide.source_sha256 and provenance['original_format']==suffix
        reader.close()


def test_raster_alpha_is_white_and_oversized_images_are_rejected(tmp_path,monkeypatch):
    source=tmp_path/'source.png';Image.new('RGBA',(20,30),(10,20,30,0)).save(source)
    target=importer.normalize_raster(source);reader=SlideReader(target)
    assert np.all(reader.read_region(0,0,20,30)==255);reader.close()
    monkeypatch.setattr(importer.settings,'raster_import_max_pixels',599)
    with pytest.raises(ValueError,match='普通图片最多'):importer.normalize_raster(source)


def test_importing_slide_status_does_not_read_the_unconverted_source(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.pool import StaticPool
    from app.core.db import get_db
    from app.core.deps import get_current_user
    from app.models.entities import User,Project
    from app.routers import slides
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        actor=User(username='raster-owner',password_hash='unused',is_superuser=True);project=Project(name='Import status')
        db.add_all([actor,project]);db.flush()
        slide=Slide(project_id=project.id,name='upload.png',state='validating',source_path='not-yet-readable.png')
        db.add(slide);db.commit()
        app=FastAPI();app.include_router(slides.router);app.dependency_overrides[get_db]=lambda:db;app.dependency_overrides[get_current_user]=lambda:actor
        def premature(*args):raise AssertionError('Importing images must not be read by the status endpoint')
        monkeypatch.setattr(slides.tiles,'slide_levels',premature)
        with TestClient(app) as client:
            response=client.get(f'/projects/{project.id}/slides/{slide.id}')
            assert response.status_code==200 and response.json()['state']=='validating' and response.json()['viewer']=={}
