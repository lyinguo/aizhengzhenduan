"""Constructed coordinates verify ROI reads; real-model validation is recorded separately."""
from pathlib import Path
import numpy as np
from app.services.analysis import semantic
from app.services.analysis.base import AnalysisContext


class Classifier:
    device = "cpu"

    def predict_proba(self, patches, batch_size):
        return np.tile([.2, .8], (len(patches), 1))


def test_semantic_roi_skips_unrelated_blocks_and_keeps_native_coordinates(tmp_path, monkeypatch):
    calls, progress = [], []
    class Reader:
        def read_region(self, x, y, width, height, level):
            calls.append((x, y, width, height, level))
            return np.full((height, width, 3), (150, 70, 140), np.uint8)
    monkeypatch.setattr(semantic, "get_reader", lambda _: Reader())
    ctx = AnalysisContext(job_id="test", slide_id="test", slide_path=Path("unused"), width0=4096,
        height0=4096, zmax=12, mpp_x=None, mpp_y=None, artifact_dir=tmp_path,
        roi={"type": "rectangle", "geometry": {"min_x": 2112, "min_y": 2304, "max_x": 2240, "max_y": 2432}},
        params={"_classifier": Classifier(), "_labels": ["stroma", "tumor"], "patch_size": 64},
        progress=lambda *args: progress.append(args))
    output = semantic.run(ctx)
    assert calls == [(2112, 2304, 128, 128, 0)]
    assert output.summary["tissue_cells"] == 4 and output.summary["positive_cells"] == 4
    assert output.summary["scope"] == ctx.roi
    assert progress[-1] == ("compute", 4, 4)
    assert (tmp_path / "summary.json").is_file() and (tmp_path / "manifest.json").is_file()


def test_large_training_patch_bounds_each_native_read(tmp_path, monkeypatch):
    calls = []
    class Reader:
        def read_region(self, x, y, width, height, level):
            calls.append((width, height))
            return np.full((height, width, 3), 100, np.uint8)
    monkeypatch.setattr(semantic, "get_reader", lambda _: Reader())
    ctx = AnalysisContext(job_id="test", slide_id="test", slide_path=Path("unused"), width0=8192,
        height0=512, zmax=13, mpp_x=None, mpp_y=None, artifact_dir=tmp_path,
        params={"_classifier": Classifier(), "_labels": ["stroma", "tumor"], "patch_size": 512})
    assert semantic.run(ctx, "heatmap").summary["tissue_cells"] == 16
    assert calls == [(4096, 512), (4096, 512)]

