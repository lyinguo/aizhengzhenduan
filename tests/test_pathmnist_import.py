"""Offline format tests only. Test pixels are generated and never registered."""
import io
import json
import zipfile
from pathlib import Path
import sys

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import prepare_pathmnist_subset as source
import import_pathmnist_training as importer


def fixture(tmp_path, monkeypatch, side=224, missing=False):
    src = io.BytesIO()
    parts = {}
    for i, split in enumerate(('train', 'val', 'test')):
        parts[split+'_images'] = np.full((9, side, side, 3), i, dtype=np.uint8)
        labels = np.arange(9)
        if missing and split == 'test':
            labels[8] = 1
        parts[split+'_labels'] = labels
    np.savez_compressed(src, **parts)
    data = src.getvalue()
    monkeypatch.setattr(source, "PLUS_SIZE" if side == 224 else "SIZE", len(data))
    monkeypatch.setattr(source, "read_range", lambda url, start, stop, total: data[start:stop+1])
    dest = tmp_path / 'fixture.zip'
    assert source.prepare(dest, 9, side=side)['samples'] == 27
    return dest


def test_convert_preserves_splits_and_labels(tmp_path, monkeypatch):
    path = fixture(tmp_path, monkeypatch)
    for kind in importer.TASKS:
        out, classes, info = importer.convert(path, kind)
        with zipfile.ZipFile(out) as archive:
            body = json.loads(archive.read('manifest.json'))
        assert body['classes'] == classes
        assert len(classes) == (5 if kind == 'tissue_semantic' else 2)
        assert not info['full_npz_md5_verified']
        assert 'debris' not in info['label_mapping']
        assert len(body['samples']) == 15
        for row in body['samples']:
            assert row['image'] == f"{row['split']}/{row['source_index']}.png"
            assert (row['label'] == 'tumor') == (row['source_index'] == 8)


def test_reject_legacy_resolution_and_missing_class(tmp_path, monkeypatch):
    with pytest.raises(ValueError, match='224'):
        importer.convert(fixture(tmp_path, monkeypatch, 28), 'tissue_semantic')
    with pytest.raises(ValueError, match='test'):
        importer.convert(fixture(tmp_path, monkeypatch, missing=True), 'tumor_heatmap')
