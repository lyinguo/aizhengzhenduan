from pathlib import Path

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import DatasetItem
from app.models.lifecycle import DatasetRevision
from app.services.dataset_versions import batch_dir, root_for
from test_dataset_lifecycle import lifecycle_app, archive, create


@pytest.mark.parametrize('kind, folder', [
    ('tissue_semantic', 'tissue'), ('fine_tissue', 'tissue'), ('virtual_shg', 'shg'),
    ('nuclei_segmentation', 'nuclei'), ('virtual_her2', 'her2'),
    ('tumor_heatmap', 'tumor'), ('lung_segmentation', 'tumor'),
])
def test_model_folders(lifecycle_app, kind, folder):
    client, _, _ = lifecycle_app
    data = client.post('/api/v1/lifecycle/datasets', json={'name': kind, 'kind': kind}).json()
    root = get_settings().datasets_path / folder / data['id']
    assert data['storage_path'] == str(root)
    assert batch_dir(data['id'], kind, 'patches').parent == root / 'patches'


@pytest.mark.parametrize('legacy', [True, False])
def test_import_and_snapshot_stay_together(lifecycle_app, legacy):
    client, db, _ = lifecycle_app
    key = create(client)
    root = get_settings().datasets_path
    if legacy:
        root = root / key
        root.mkdir(parents=True)
    else:
        root = root / 'tissue' / key
    url = f'/api/v1/lifecycle/datasets/{key}'
    assert client.post(url+'/import', files={'file': ('data.zip', archive())}).status_code == 201
    assert client.get(url).json()['storage_path'] == str(root)
    item = db.scalar(select(DatasetItem).where(DatasetItem.dataset_id == key))
    assert Path(item.image_path).is_relative_to(root/'imports')
    frozen = client.post(url+'/revisions', json={'version': 'v1', 'preprocess': {'input_size': 16}})
    assert frozen.status_code == 201
    snapshot = db.get(DatasetRevision, frozen.json()['id'])
    assert (Path(snapshot.storage_path)/'manifest.json').is_file()
    assert Path(snapshot.storage_path).is_relative_to(root/'revisions')


def test_storage_rejects_redirects(lifecycle_app, tmp_path):
    for key in ('../outside', 'tissue', 'a/b', '..'):
        with pytest.raises(AppError):
            root_for(key, 'fine_tissue')
    with pytest.raises(AppError):
        root_for('valid-id', '../fake')
    link = get_settings().datasets_path / 'nuclei'
    link.parent.mkdir(exist_ok=True)
    link.symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(AppError):
        batch_dir('key', 'nuclei_segmentation', 'imports')
