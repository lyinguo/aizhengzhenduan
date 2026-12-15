"""Constructed tile tests verify coordinates/cache; they do not measure pathology accuracy."""
from io import BytesIO
import json
import math
from pathlib import Path
from urllib.parse import parse_qs

import numpy as np
from PIL import Image
import pytest
import httpx

from app.core.config import get_settings
from app.core.errors import AppError
from app.services import gdc_slide_io as gdc
from app.services.slide_io import get_reader, render_dzi_tile


def test_gdc_fetch_retries_transport_and_server_failures(monkeypatch):
    calls, waits = [], []
    def handler(request):
        calls.append(str(request.url))
        if len(calls) == 1:
            raise httpx.ConnectError("Network is unreachable", request=request)
        if len(calls) == 2:
            return httpx.Response(503, headers={"Retry-After": "3"})
        return httpx.Response(200, content=b"real upstream bytes")
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(gdc, "_client", lambda: client)
        monkeypatch.setattr(gdc.time, "sleep", waits.append)
        assert gdc._fetch("metadata/test", 100) == b"real upstream bytes"
    assert len(calls) == 3 and waits == [1, 3]


@pytest.mark.parametrize("status,maximum,expected_attempts", [(404, 100, 1), (429, 100, 4), (200, 2, 1)])
def test_gdc_fetch_bounds_retries_and_never_returns_failed_or_oversized_data(monkeypatch, status, maximum, expected_attempts):
    calls, waits = [], []
    def handler(request):
        calls.append(request)
        return httpx.Response(status, content=b"not a tile", headers={"Retry-After": "999"})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(gdc, "_client", lambda: client)
        monkeypatch.setattr(gdc.time, "sleep", waits.append)
        with pytest.raises(AppError) as caught:
            gdc._fetch("test?level=1&x=2&y=3", maximum)
    assert len(calls) == expected_attempts and all(delay <= 8 for delay in waits)
    assert caught.value.code == "GDC_UNAVAILABLE"
    assert caught.value.details["stage"] == "slide_read"
    assert caught.value.details["http_status"] == status
    assert caught.value.details["attempts"] == expected_attempts


def pattern(x, y, width, height):
    xx, yy = np.meshgrid(np.arange(x, x+width), np.arange(y, y+height))
    return np.stack((xx % 251, yy % 241, (xx+yy) % 239), axis=-1).astype(np.uint8)


@pytest.fixture
def reader(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "data_root", tmp_path)
    path = tmp_path / "source.gdc.json"
    entry = gdc.CATALOG[0]
    path.write_text(json.dumps({"schema_version": 1, "provider": "NCI-GDC", "file_id": entry["file_id"]}))
    result = gdc.GdcSlideReader(path)
    calls = []
    def fetch(url, maximum):
        calls.append(url)
        if url.startswith("metadata/"):
            return json.dumps({"Width": str(result.width), "Height": str(result.height), "TileSize": "512", "Overlap": "1", "Format": "png", "uuid": result.file_id}).encode()
        query = parse_qs(url.split("?", 1)[1])
        z, x, y = (int(query[k][0]) for k in ("level", "x", "y"))
        w, h = math.ceil(result.width/2**(result.zmax-z)), math.ceil(result.height/2**(result.zmax-z))
        left, top = int(x > 0), int(y > 0)
        tw, th = min(512, w-x*512)+left+int((x+1)*512<w), min(512, h-y*512)+top+int((y+1)*512<h)
        stream = BytesIO()
        Image.fromarray(pattern(x*512-left, y*512-top, tw, th)).save(stream, 'PNG')
        return stream.getvalue()
    monkeypatch.setattr(gdc, "_fetch", fetch)
    return result, calls


def test_native_tiles_stitch_without_overlap_shift_and_reuse_cache(reader):
    r, calls = reader
    np.testing.assert_array_equal(r.read_region(500, 505, 40, 30), pattern(500, 505, 40, 30))
    assert len(calls) == 4
    np.testing.assert_array_equal(r.read_region(500, 505, 40, 30), pattern(500, 505, 40, 30))
    assert len(calls) == 4


def test_scaled_read_projects_level_zero_coordinates_exactly(reader):
    r, _ = reader
    np.testing.assert_array_equal(r.read_region(4003, 4047, 321, 243, 3), pattern(500, 505, 41, 31))
    assert r.metadata().mpp_x == .25 and r.metadata().mpp_y == .25
    assert 'MD5-verified raw SVS' in r.metadata().extra['calibration']
    assert r.metadata().extra['file_checksum_locally_verified'] is False


def test_outside_and_native_edges_are_padded_without_inventing_tissue(reader):
    r, calls = reader
    output = r.read_region(-10, -5, 30, 20)
    assert (output[:5] == 255).all() and (output[:, :10] == 255).all()
    np.testing.assert_array_equal(output[5:, 10:], pattern(0, 0, 20, 15))
    output = r.read_region(r.width-4, r.height-2, 10, 8)
    np.testing.assert_array_equal(output[:2, :4], pattern(r.width-4, r.height-2, 4, 2))
    assert (output[2:] == 255).all() and (output[:, 4:] == 255).all()
    before = len(calls)
    assert (r.read_region(r.width+10, r.height, 10, 10) == 255).all()
    assert len(calls) == before


def test_existing_dzi_renderer_and_reader_factory_accept_real_source_pointer(reader):
    r, _ = reader
    assert get_reader(str(r.path)).metadata().backend == 'gdc-streaming'
    image = render_dzi_tile(r, r.zmax, 1, 1)
    np.testing.assert_array_equal(np.asarray(image), pattern(253, 253, 256, 256))
    assert gdc.verify_catalog_metadata(r.file_id)['uuid'] == r.file_id


def test_unknown_descriptors_levels_and_large_reads_are_rejected(reader, tmp_path):
    r, _ = reader
    bad = tmp_path / 'bad.gdc.json'
    bad.write_text(json.dumps({'schema_version': 1, 'provider': 'NCI-GDC', 'file_id': 'http://localhost/private'}))
    with pytest.raises(ValueError, match='Unverified'):
        gdc.GdcSlideReader(bad)
    with pytest.raises(ValueError):
        r.read_region(0, 0, 100, 100, -1)
    with pytest.raises(ValueError, match='bound'):
        r.read_region(0, 0, 10000, 10000)


def test_upstream_failure_never_becomes_a_fake_white_image(reader, monkeypatch):
    r, _ = reader
    def fail(*args):
        raise AppError('GDC_UNAVAILABLE', 'offline', 503)
    monkeypatch.setattr(gdc, '_fetch', fail)
    with pytest.raises(AppError):
        r.read_region(500, 505, 40, 30)


def test_corrupt_or_wrong_sized_upstream_tile_is_explicitly_rejected(reader, monkeypatch):
    r, _ = reader
    data = BytesIO(); Image.new('RGB', (2, 2)).save(data, 'PNG')
    monkeypatch.setattr(gdc, '_fetch', lambda *args: data.getvalue())
    with pytest.raises(AppError):
        r.read_region(100, 100, 20, 20)


def test_catalog_registration_preserves_private_slides_and_is_idempotent(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine, select, func
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from app.core.db import Base, get_db
    from app.models.entities import User, Project, Slide, DemoSlide
    from app.routers import portal
    from app.services import gdc_demos
    monkeypatch.setattr(get_settings(), 'data_root', tmp_path)
    engine = create_engine('sqlite+pysqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    def prepare(entry):
        sid = gdc_demos.slide_id(entry['file_id'])
        directory = tmp_path / sid; directory.mkdir(exist_ok=True)
        descriptor = directory / 'source.gdc.json'
        descriptor.write_text(json.dumps({'schema_version': 1, 'provider': 'NCI-GDC', 'file_id': entry['file_id']}))
        thumb = directory / 'thumbnail.jpg'; Image.new('RGB', (8, 8)).save(thumb)
        return sid, descriptor, gdc.GdcSlideReader(descriptor).metadata(), thumb
    monkeypatch.setattr(gdc_demos, 'prepare_source', prepare)
    with sessions() as db:
        db.add(User(id='admin', username='admin', password_hash='unused', is_superuser=True, is_active=True))
        db.add(Project(id='existing', name='Existing'))
        db.add(Slide(id='synthetic', project_id='existing', name='Synthetic protocol example', state='ready', width0=1, height0=1))
        db.add(Slide(id='private', project_id='existing', name='Private', state='ready', width0=1, height0=1))
        db.add(DemoSlide(slide_id='synthetic', title='Existing example', visible=True))
        db.commit()
        first = gdc_demos.register(db, 'admin')
        assert len(first) == 6
        existing = db.get(Slide, first[0]['slide_id'])
        existing.mpp_x = existing.mpp_y = existing.objective_power = None
        db.commit()
        gdc_demos.register(db, 'admin')
        db.refresh(existing)
        assert existing.mpp_x == .25 and existing.mpp_y == .25 and existing.objective_power == 40
        assert db.scalar(select(func.count()).select_from(Project)) == 2
        assert db.scalar(select(func.count()).select_from(Slide)) == 8
        assert db.scalar(select(func.count()).select_from(DemoSlide)) == 7
        assert db.get(Slide, 'private').name == 'Private'
    app = FastAPI(); app.include_router(portal.router, prefix='/api/v1')
    from app.core.errors import install_error_handlers
    install_error_handlers(app)
    def session():
        with sessions() as db: yield db
    app.dependency_overrides[get_db] = session
    client = TestClient(app)
    catalog = client.get('/api/v1/portal/demo/slides').json()
    assert catalog['total'] == 0  # Registration alone does not publish a slide.
    with sessions() as db:
        from app.models.entities import SiteSetting
        from app.services.portal_demo import KEY
        db.add(SiteSetting(key=KEY, value_json={"slide_id": first[0]["slide_id"], "jobs": {}}))
        db.commit()
    assert client.get('/api/v1/portal/demo/slides').json()['total'] == 1
    assert client.get('/api/v1/portal/demo/slides/'+first[1]['slide_id']).status_code == 404
    assert client.get('/api/v1/portal/demo/slides/private').status_code == 404
    payload = client.get('/api/v1/portal/demo/slides/'+first[0]['slide_id']).json()
    assert payload['slide']['width'] == 101184 and payload['slide']['levels']['source']['provider'] == 'NCI-GDC'
    assert payload['results'] == []
    with sessions() as db:
        hidden = db.scalar(select(DemoSlide).where(DemoSlide.slide_id == first[0]['slide_id']))
        hidden.visible = False; db.commit()
        gdc_demos.register(db, 'admin')
        assert not hidden.visible  # Do not silently republish an administrator's hidden entry.
    engine.dispose()


def test_failed_preflight_publishes_no_new_project_or_slides(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, select, func
    from sqlalchemy.orm import Session
    from app.core.db import Base
    from app.models.entities import User, Project, Slide
    from app.services import gdc_demos
    engine = create_engine('sqlite+pysqlite://')
    Base.metadata.create_all(engine)
    def fail(*args): raise RuntimeError('GDC unavailable during preflight')
    monkeypatch.setattr(gdc_demos, 'prepare_source', fail)
    with Session(engine) as db:
        db.add(User(id='admin', username='admin', password_hash='unused', is_superuser=True, is_active=True)); db.commit()
        with pytest.raises(RuntimeError, match='preflight'):
            gdc_demos.register(db, 'admin')
        assert db.scalar(select(func.count()).select_from(Project)) == 0
        assert db.scalar(select(func.count()).select_from(Slide)) == 0
        with pytest.raises(PermissionError): gdc_demos.register(db, 'unknown-user')
    engine.dispose()


def test_optional_real_public_svs_native_reader():
    import os
    from app.services.slide_io import SlideReader
    path = os.environ.get('LAMINA_TEST_SVS')
    if not path:
        pytest.skip('Set the verified public TCGA-05-4244 raw SVS path')
    reader = SlideReader(path)
    try:
        meta = reader.metadata()
        assert meta.backend == 'openslide'
        assert (meta.width0, meta.height0) == (46336, 44288)
        rgb = reader.read_region(15900, 12840, 400, 300)
        assert rgb.shape == (300, 400, 3) and rgb.dtype == np.uint8
        assert np.isfinite(rgb).all()
        assert (reader.read_region(-5, -5, 10, 10)[:5] == 255).all()
    finally:
        reader.close()
