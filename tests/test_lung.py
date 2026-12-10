"""Contract tests, not pathology accuracy measurements."""
import json
from types import SimpleNamespace

import numpy as np
import pytest

from app.services.analysis.base import OverlayWriter
from app.services.scoped_results import summarize_job
from app.services.evidence_selection import select_evidence
from app.services.analysis import lung
from app.core.config import get_settings


def test_cropped_native_prediction_statistics_keep_level_zero_origin(tmp_path):
    labels = np.ones((10, 10), np.uint8)
    labels[:, 5:] = 2
    writer = OverlayWriter(tmp_path, 10, 10, 4)
    writer.build_from_top(labels)
    overlay = writer.manifest({"type": "classes", "origin_x": 1000, "origin_y": 2000, "downsample": 10,
        "legend": [{"key": "1", "label": "tumor", "color": "#ff0000"}, {"key": "2", "label": "normal", "color": "#00ff00"}]})
    (tmp_path / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    original = {"type": "rectangle", "geometry": {"min_x": 1000, "min_y": 2000, "max_x": 1100, "max_y": 2100}}
    job = SimpleNamespace(id="source", kind="lung_segmentation", artifact_dir=str(tmp_path), input_json={"roi": original},
                          result_json={"kind": "lung_segmentation", "positive_label": "tumor"})
    slide = SimpleNamespace(width0=4000, height0=3000)
    scope = {"type": "roi", "geometry": {"min_x": 1020, "min_y": 2030, "max_x": 1050, "max_y": 2070}}
    summary = summarize_job(job, slide, scope)
    assert summary["sampled_pixels"] == 12
    assert summary["distribution"][0]["label"] == "tumor" and summary["distribution"][0]["percent"] == 100
    selected = select_evidence(job, slide, scope, summary)
    assert selected["geometry"] == scope["geometry"] and selected["score"] == 1
    outside = summarize_job(job, slide, {"type": "whole_slide"})
    assert outside["statistics_unavailable"] and "distribution" not in outside


def test_lung_never_generates_a_mask_without_a_real_trained_model(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "research_models_enabled", False)
    assert not lung.available()
    from app.services.analysis.base import AnalysisContext
    with pytest.raises(RuntimeError, match="不生成模拟"):
        lung.run(AnalysisContext("job", "slide", tmp_path / "missing.tiff", 20, 20, 5, None, None, tmp_path))
    assert not list(tmp_path.glob("*.png"))


def test_dense_network_preserves_odd_sizes_and_has_trainable_spatial_head():
    torch = pytest.importorskip("torch")
    from app.services.lung_network import LungUNet
    model = LungUNet().eval()
    inputs = torch.rand(1, 3, 97, 135)
    output = model(inputs)
    assert output.shape == (1, 4, 97, 135)
    output.mean().backward()
    assert torch.isfinite(model.head.weight.grad).all()


def test_inference_preserves_native_training_window_even_at_image_edges():
    torch = pytest.importorskip("torch")
    shapes = []
    class RecordingModel:
        def __call__(self, image):
            shapes.append(tuple(image.shape[-2:]))
            logits = torch.zeros((1, 4, *image.shape[-2:]))
            logits[:, 0] = 10
            return logits
    result = lung.predict(RecordingModel(), np.full((145, 170, 3), 128, np.uint8))
    assert shapes and set(shapes) == {(128, 128)}
    assert result.shape == (145, 170) and (result == 1).all()


def test_real_source_is_not_described_as_synthetic():
    from app.services.interpretation import generate, slide_context
    real = SimpleNamespace(id="real", name="Public pathology", width0=10, height0=10, tags=[])
    synthetic = SimpleNamespace(id="demo", name="Synthetic", width0=10, height0=10, tags=["合成示例"])
    assert not any("合成" in x for x in generate(slide_context(real), [])['limitations'])
    assert any("合成" in x for x in generate(slide_context(synthetic), [])['limitations'])
