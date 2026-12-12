import hashlib
from pathlib import Path
from types import SimpleNamespace
import pytest
from app.services import native_sources as native


def test_native_cache_identity_geometry_and_calibration_are_checked(tmp_path,monkeypatch):
    # Engineering file identity only; real SVS + OpenSlide are verified on the server.
    path=tmp_path/'public.svs';path.write_bytes(b'engineering source identity')
    entry={'file_name':path.name,'file_size':path.stat().st_size,'md5':hashlib.md5(path.read_bytes()).hexdigest(),'width':95615,'height':74462,'mpp_x':.2527,'mpp_y':.2527}
    class CatalogReader:
        file_id='whitelisted-fixture'
    reader=CatalogReader();reader.entry=entry
    monkeypatch.setattr(native,'GdcSlideReader',CatalogReader)
    monkeypatch.setattr(native,'get_settings',lambda:SimpleNamespace(gdc_native_sources_dir=str(tmp_path)))
    meta=SimpleNamespace(width0=95615,height0=74462,mpp_x=.2527,mpp_y=.2527)
    actual=SimpleNamespace(metadata=lambda:meta)
    monkeypatch.setattr(native,'get_reader',lambda p:actual)
    resolved,provenance=native.verified_analysis_reader(reader)
    assert resolved is actual and provenance['checksum_verified'] and provenance['dimensions_verified']
    assert provenance['sha256']==hashlib.sha256(path.read_bytes()).hexdigest() and str(tmp_path) not in str(provenance)
    meta.width0=1
    with pytest.raises(RuntimeError,match='尺寸'):native.verified_analysis_reader(reader)
    meta.width0=95615;meta.mpp_x=.5
    with pytest.raises(RuntimeError,match='标定'):native.verified_analysis_reader(reader)
    meta.mpp_x=.2527;path.write_bytes(b'wrong-size')
    with pytest.raises(RuntimeError,match='大小'):native.verified_analysis_reader(reader)
    path.write_bytes(b'X'*entry['file_size'])
    with pytest.raises(RuntimeError,match='校验和'):native.verified_analysis_reader(reader)


def test_absent_native_file_keeps_real_tile_reader(tmp_path,monkeypatch):
    class CatalogReader:
        file_id='fixture';entry={'file_name':'missing.svs'}
    reader=CatalogReader()
    monkeypatch.setattr(native,'GdcSlideReader',CatalogReader)
    monkeypatch.setattr(native,'get_settings',lambda:SimpleNamespace(gdc_native_sources_dir=str(tmp_path)))
    resolved,provenance=native.verified_analysis_reader(reader)
    assert resolved is reader and provenance['mode']=='official-native-tile-streaming'
