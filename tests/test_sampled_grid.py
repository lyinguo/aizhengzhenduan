from pathlib import Path
from types import SimpleNamespace

import numpy as np
from PIL import Image

from app.services.analysis import semantic
from app.services.analysis.base import AnalysisContext
from app.services.analysis.semantic_grid import dimensions, limits, sampled_layout, window_plan, SAMPLED
from app.services.jobview import progress_units


def test_progress_uses_partitions_not_gpu_groups():
    assert limits(*dimensions(129479, 70141, 512))[0] == 576
    row = SimpleNamespace(kind="tissue_semantic", state="succeeded", done_units=144, total_units=144,
                          result_json={"partition_count":576})
    assert progress_units(row) == (576, 576)
    row.state = "running"
    assert progress_units(row) == (144, 144)
    row.state, row.kind = "succeeded", "virtual_her2"
    assert progress_units(row) == (144, 144)
    assert sampled_layout(129479, 70141, 512, 8, 224) == (4257, 112)


def test_sampling_is_continuous_across_partitions(tmp_path, monkeypatch):
    # The same physical grid under two different schedules must give the same
    # class and heatmap pixels, even for the partial final group and white cells.
    width, height = 768, 384
    class Reader:
        level_dimensions = [(width, height)]
        def level_downsample(self, i):
            return 1
        def read_region(self, x, y, w, h, level):
            yy, xx = np.indices((h,w))
            yy, xx = yy+y, xx+x
            a = ((xx//33 + yy//33)%2 * 140 + 50).astype(np.uint8)
            a[(xx < 0)|(yy < 0)|(xx >= width)|(yy >= height)|(xx//33 == 5)] = 255
            return np.repeat(a[:,:,None], 3, axis=2)
    class Model:
        device = "cuda"  # select the grouped scheduling branch only
        input_size = 16
        def predict_proba(self, images, batch_size):
            assert all(0 < im.shape[0] <= 20 and 0 < im.shape[1] <= 20 for im in images)
            return np.array([[.8,.2] if im[im.shape[0]//2,im.shape[1]//2,0]<120 else [.2,.8] for im in images])
    monkeypatch.setattr(semantic, "get_reader", lambda _: Reader())
    for mode in ("classes","heatmap"):
        for count in (7,8):
            assert sampled_layout(width,height,4,count,16) == (33,16)
            root = tmp_path / f"{mode}-{count}"
            root.mkdir()
            progress = []
            ctx = AnalysisContext("test","s",Path("unused"),width,height,10,None,None,root,
                params=dict(_classifier=Model(),_labels=["other","tumor"],patch_size=4,
                            partition_mode=SAMPLED,partition_count=count),
                worker_name="test-owner",progress=lambda _,n,total:progress.append((n,total)))
            out = semantic.run(ctx,mode)
            assert progress == [(i,count) for i in range(1,count+1)]
            assert out.summary["read_windows"] == len(list(window_plan(24,12,8,count)))
            assert out.summary["tissue_cells"] == 23*12
            assert sum(r["cells"] for r in out.summary["distribution"]) == 23*12
            mask = np.array(Image.open(root/"overlay"/str(out.overlay["max_level"])/"0_0.png"))
            yy, xx = np.indices((12,24))
            expected = (xx+yy)%2
            expected = expected+1 if mode=="classes" else 51+expected*153
            expected[:,5] = 0
            np.testing.assert_array_equal(mask,expected)


def test_exact_progress_with_partial_final_batch(tmp_path, monkeypatch):
    class Reader:
        def read_region(self, x, y, w, h, level):
            return np.full((h,w,3),255,np.uint8)
    monkeypatch.setattr(semantic,"get_reader",lambda _:Reader())
    progress = []
    ctx = AnalysisContext("test","s",Path("unused"),288,288,9,None,None,tmp_path,
        params=dict(_classifier=SimpleNamespace(device="cuda"),_labels=["a","b"],patch_size=4),
        worker_name="test-owner",progress=lambda _,n,total:progress.append((n,total)))
    out = semantic.run(ctx)
    assert out.summary["partition_count"] == 9
    assert progress == [(i,9) for i in range(1,10)]
