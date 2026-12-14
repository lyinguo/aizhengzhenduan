"""End-to-end tile protocol tests with deterministic CPU fixtures, not model validation."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import threading
from types import SimpleNamespace

import numpy as np
import pytest
import tifffile

from app.services.analysis import stain_peers, streaming_stain as stream, virtual_stain
from app.services.analysis.base import AnalysisContext


def context(tmp_path):
    return AnalysisContext('job', 'slide', tmp_path, 32, 32, 5, None, None, tmp_path,
                           device='cuda', worker_name='owner')


def test_one_peer_with_bounded_slots_and_no_stale_or_corrupt_reads(tmp_path):
    ctx = context(tmp_path)
    helper = replace(ctx, worker_name='helper', assisting=True)
    with stain_peers.Exchange(ctx, 'input-A', 12, 'virtual_shg') as owner:
        owner.advance(0)
        with stain_peers.slot(owner.root) as locked:
            assert locked and not stain_peers.available(owner.root)
        assert stain_peers.available(owner.root)
        other = stain_peers.Exchange(helper, 'input-B', 12, 'virtual_shg')
        other.help(lambda i: pytest.fail('unrelated weights'), 30, 0)
        peer = stain_peers.Exchange(helper, 'input-A', 12, 'virtual_shg')
        peer.help(lambda i: pytest.fail('insufficient disk'), 30, 2**62)

        def predict(i):
            if i > 2:
                raise RuntimeError('helper stopped')
            return b'valid'

        with pytest.raises(RuntimeError, match='helper stopped'):
            peer.help(predict, 30, 0)
        assert owner.staged(2)
        assert not owner.staged(2 + stain_peers.WINDOW)
        assert owner.take(2, 30, bytes) == ('helper', b'valid', b'valid')
        assert owner.take(2 + stain_peers.WINDOW, 30, bytes) is None
        assert other.take(2, 30, bytes) is None
        f = owner.path(2)
        f.write_bytes(f.read_bytes()[:-1] + b'!')
        assert owner.take(2, 30, bytes) is None
        f.write_bytes(b'incomplete')
        assert owner.take(2, 30, bytes) is None
    assert not owner.marker.exists()
    assert not list(owner.root.glob('*.tile'))


@pytest.mark.parametrize('stop_peer', [False, True])
def test_stain_order_and_resume_with_assistant(tmp_path, monkeypatch, stop_peer):
    w, h, step = 511, 509, 64
    image = np.random.default_rng(12).integers(0, 256, (h, w, 3), dtype=np.uint8)
    path = tmp_path / 'test.tiff'
    tifffile.imwrite(path, image, photometric='rgb')
    work = tmp_path / 'attempt-1'
    work.mkdir()
    owner = replace(context(work), width0=w, height0=h, slide_path=path)
    helper = replace(owner, worker_name='other', assisting=True)
    first = threading.Event()
    moved = threading.Event()
    orig = stream.plan
    def small(kind, x, y):
        return {**orig(kind, x, y), 'chunk_size': step, 'chunks': 64}
    monkeypatch.setattr(stream, 'plan', small)
    monkeypatch.setattr(virtual_stain, 'available', lambda: True)
    monkeypatch.setattr(virtual_stain, 'load_generator', lambda *args: None)
    monkeypatch.setattr(stream, 'get_settings', lambda: SimpleNamespace(
        her2_weights_path='unused', wsi_streaming_disk_reserve_bytes=0, wsi_her2_gpu_assist=True))
    def fake_predict(model, rgb, device):
        if threading.current_thread() is threading.main_thread():
            first.set()
            assert moved.wait(timeout=8)
        return 255 - rgb
    monkeypatch.setattr(virtual_stain, 'predict', fake_predict)

    def assist():
        assert first.wait(timeout=8)
        def cancelled():
            if (work/'blocks/peer-2.tile').is_file():
                moved.set()
                return stop_peer
            return not (work/'blocks/active').exists()
        helper.is_cancelled = cancelled
        stream.run(helper, 'virtual_her2')

    with ThreadPoolExecutor(max_workers=1) as pool:
        task = pool.submit(assist)
        result = stream.run(owner, 'virtual_her2')
        task.result(timeout=8)
    blocks = result.summary['gpu_blocks']
    assert blocks['other'] >= 1 and sum(blocks.values()) == 64
    assert not (work/'blocks/active').exists()
    assert np.array_equal(tifffile.imread(work/'virtual-her2.tiff'), 255 - image)
    owner.artifact_dir = tmp_path / 'attempt-2'
    owner.artifact_dir.mkdir()
    monkeypatch.setattr(virtual_stain, 'predict', lambda *args: pytest.fail('duplicate prediction'))
    resumed = stream.run(owner, 'virtual_her2')
    assert resumed.summary['streaming']['reused_chunks'] == 64
    assert resumed.summary['streaming']['raw_sha256'] == result.summary['streaming']['raw_sha256']


def test_small_her2_skips_helper_and_exchange_failure_is_optional(tmp_path, monkeypatch):
    ctx = context(tmp_path)
    with stain_peers.Exchange(ctx, 'weights', 35, 'virtual_her2') as small:
        small.advance(0)
        assert not small.marker.exists()
    with stain_peers.Exchange(ctx, 'weights', 64, 'virtual_her2') as large:
        large.advance(0)
        assert large.marker.exists()
        def deny(*args):
            raise PermissionError('temporary coordination file busy')
        monkeypatch.setattr(stain_peers, '_publish', deny)
        large.advance(1)
        assert not large.marker.exists() and large.disabled
        assert large.take(1, 1024, bytes) is None


@pytest.mark.parametrize('kind', ['virtual_shg', 'virtual_her2'])
def test_idle_worker_handoff_honors_attempt_resources_and_selected_weights(tmp_path, monkeypatch, kind):
    from datetime import timedelta
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.core.db import Base
    from app.models.entities import Job, Slide, Project, utcnow
    from app.services import analysis_devices, local_presets, slide_io, gpu_admission
    from app.services.analysis import cooperative

    engine = create_engine('sqlite://')
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine)
    settings = SimpleNamespace(results_path=tmp_path, gpu_assist_min_host_bytes=0)
    loop = SimpleNamespace(name='helper', kinds=[kind], heartbeat=lambda db: None)
    monkeypatch.setattr(analysis_devices, 'gpu_ready', lambda: True)
    monkeypatch.setattr(gpu_admission, 'memory_low', lambda: False)
    meta = SimpleNamespace(width0=30000, height0=20000, mpp_x=None, mpp_y=None)
    monkeypatch.setattr(slide_io, 'get_reader', lambda _: SimpleNamespace(metadata=lambda: meta))
    monkeypatch.setattr(local_presets, 'selected_path', lambda db, k, v: k + '-' + v)
    with sessions() as db:
        project = Project(name='fixture')
        db.add(project)
        db.flush()
        slide = Slide(project_id=project.id, name='fixture', source_path='fixture.tiff')
        db.add(slide)
        db.flush()
        job = Job(project_id=project.id, slide_id=slide.id, kind=kind, requested_device='cuda',
                  attempt=2, model_version_id='base', input_json={}, state='running',
                  lease_until=utcnow() + timedelta(seconds=60))
        db.add(job)
        db.commit()
        root = tmp_path / job.id / 'attempt-2' / 'blocks'
        root.mkdir(parents=True)
        (root / 'active').write_text('identity 0')
        target = cooperative.idle_target(db, [kind], settings)
        assert target == (job.id, 2)
        with stain_peers.slot(root) as locked:
            assert locked and cooperative.idle_target(db, [kind], settings) is None
        settings.gpu_assist_min_host_bytes = 2**62
        assert cooperative.idle_target(db, [kind], settings) is None
        seen = []
        def run(ctx, task):
            assert ctx.assisting and ctx.device == 'cuda' and ctx.artifact_dir == root.parent
            assert not stain_peers.available(root)
            seen.append((task, ctx.local_weights))
        monkeypatch.setattr(stream, 'run', run)
        cooperative.assist(loop, target, sessions, settings)
        assert seen == [(kind, kind + '-base')]
        job.cancel_requested_at = utcnow()
        db.commit()
        cooperative.assist(loop, target, sessions, settings)
        assert len(seen) == 1 and job.state == 'running'
    engine.dispose()
