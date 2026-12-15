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


def test_streamed_labels_match_global_overlap_and_resume_after_cancel(tmp_path, monkeypatch):
    """A window-dependent test network checks stitching, not clinical performance."""
    import math
    import tifffile
    from PIL import Image
    from app.services.analysis import streaming_lung as stream
    from app.services.analysis.base import AnalysisContext
    from app.services.prediction_download import prediction_path
    from app.services.wsi_streaming import plan
    torch = pytest.importorskip("torch")

    class WindowScores(torch.nn.Module):
        def forward(self, x):
            fourth = x[:, :1].mean((2, 3), keepdim=True).expand(-1, -1, 128, 128)
            return torch.cat([x, fourth], dim=1)

    # Neither the 256-pixel seams nor the last partial tile align with stride 96.
    w, h = 537, 375
    rgb = np.random.default_rng(7).integers(0, 256, (h, w, 3), dtype=np.uint8)
    path = tmp_path / "source.tif"
    tifffile.imwrite(path, rgb, photometric="rgb", tile=(128, 128), metadata=None)
    settings = get_settings()
    monkeypatch.setattr(settings, "wsi_streaming_disk_reserve_bytes", 0)
    monkeypatch.setattr(lung, "available", lambda: True)
    model = WindowScores().eval()
    monkeypatch.setattr(lung, "load_network", lambda *args: (model, dict(steps=0, source="test", source_license="test")))

    def small(kind, width, height):
        return dict(plan(kind, width, height), chunk_size=256,
                    chunks=math.ceil(width/256)*math.ceil(height/256))

    monkeypatch.setattr(stream, "plan", small)
    progress = []
    ctx = AnalysisContext("task", "slide", path, w, h, 10, None, None, tmp_path/"attempt1",
                          params={"_whole_slide_streaming": True},
                          progress=lambda phase,n,total: progress.append((phase,n,total)),
                          is_cancelled=lambda: ("compute", 2, 6) in progress)
    ctx.artifact_dir.mkdir()
    with pytest.raises(RuntimeError, match="CANCELLED"):
        lung.run(ctx)
    assert not (ctx.artifact_dir / "manifest.json").exists()
    ctx.is_cancelled = None
    ctx.artifact_dir = tmp_path / "attempt2"
    ctx.artifact_dir.mkdir()
    result = lung.run(ctx)
    summary = result.summary
    info = summary["streaming"]
    assert (info["completed_chunks"], info["reused_chunks"]) == (6, 2)
    job = SimpleNamespace(id="task", kind="lung_segmentation", state="succeeded",
                          artifact_dir=str(ctx.artifact_dir), input_json={}, result_json=summary)
    labels = tifffile.imread(prediction_path(job))
    expected = lung.predict(model, rgb)
    np.testing.assert_array_equal(labels, expected)
    np.testing.assert_array_equal(labels, lung.predict(model, rgb, batch_size=8))
    assert labels.dtype == np.uint8 and labels.shape == (h, w)
    assert info["label_counts"] == np.bincount(labels.ravel(), minlength=5)[1:].tolist()
    for tile in (ctx.artifact_dir / "overlay").glob("*/*.png"):
        with Image.open(tile) as im:
            assert im.mode == "L" and 1 <= np.asarray(im).min() <= np.asarray(im).max() <= 4
    slide = SimpleNamespace(width0=w, height0=h)
    whole = summarize_job(job, slide, {"type": "whole_slide"})
    assert whole["sampling"]["source"] == "saved_label_counts" and whole["valid_pixels"] == w*h
    roi = {"type":"roi","geometry":{"min_x":240,"min_y":225,"max_x":285,"max_y":298}}
    crop = summarize_job(job, slide, roi)
    assert crop["sampled_pixels"] == 45 * 73
    for item in crop["distribution"]:
        assert item["pixels"] == int((labels[225:298, 240:285] == int(item["key"])).sum())


@pytest.mark.parametrize("scale", [2, 4])
def test_feature_pool_follows_full_resolution_stem(scale):
    torch = pytest.importorskip("torch")
    from app.services.lung_network import LungUNet
    model = LungUNet().eval()
    shapes = []
    def capture(layer, args, result):
        shapes.append(result.shape[-1])
    model.stem.register_forward_hook(capture)
    model.encoder1.register_forward_hook(capture)
    with torch.inference_mode():
        image = torch.rand(1, 3, 128 * scale, 128 * scale)
        scores = model(image, feature_downsample=scale)
        assert scores.shape == (1, 4, 128 * scale, 128 * scale)
        assert torch.isfinite(scores).all() and shapes == [64 * scale, 32]
        with pytest.raises(ValueError):
            model(image[:, :, :-1], feature_downsample=scale)
        with pytest.raises(ValueError):
            model.train()(image, feature_downsample=scale)


def test_dynamic_plan_signature_and_global_grid():
    from app.services.wsi_streaming import plan, lung_options
    from app.services.analysis_reuse import _signature
    kind = "lung_segmentation"
    base = plan(kind, 101184, 74432)
    assert lung_options(kind, True, dict(lung_tile_size=2032, lung_adaptive=False)) == {}
    for size, expected in [(300, 1), (1000, 2), (2032, 4)]:
        params = dict(lung_adaptive=True)
        spec = plan(kind, 101184, size, lung_params=params)
        assert spec["feature_downsample"] == expected
        assert spec["inference_stride"] == 96 * expected
    dynamic = plan(kind, 101184, 74432, lung_params=params)
    assert _signature({"streaming_plan": base}) != _signature({"streaming_plan": dynamic})
    assert base["chunks"] == dynamic["chunks"] == 1850
    assert dynamic["downsample"] == 1 and dynamic["feature_downsample"] == 4


def test_dynamic_tiling_edges_and_checkpoint_isolation(tmp_path, monkeypatch):
    import tifffile
    from app.services.analysis.base import AnalysisContext
    torch = pytest.importorskip("torch")
    class Context(torch.nn.Module):
        def forward(self, x, feature_downsample=1):
            pooled = torch.nn.functional.avg_pool2d(x, feature_downsample)
            rgb = torch.nn.functional.interpolate(pooled, size=x.shape[-2:])
            return torch.cat([rgb, rgb[:, :1].mean((2, 3), keepdim=True).expand_as(rgb[:, :1])], 1)
    w, h = 773, 637
    rgb = np.random.default_rng(81).integers(0, 256, (h, w, 3), dtype=np.uint8)
    path = tmp_path / "source.tif"
    tifffile.imwrite(path, rgb, photometric="rgb", tile=(128, 128), metadata=None)
    monkeypatch.setattr(get_settings(), "wsi_streaming_disk_reserve_bytes", 0)
    monkeypatch.setattr(lung, "available", lambda: True)
    model = Context().eval()
    monkeypatch.setattr(lung, "load_network", lambda *args: (model, dict(steps=0, source="test", source_license="test")))
    for i, scale in enumerate([1, 2, 2, 2, 2, 1]):
        ctx = AnalysisContext("task", "slide", path, w, h, 10, None, None, tmp_path/str(i),
                              params={"_whole_slide_streaming": True, "lung_tile_size": 512, "lung_adaptive": scale > 1})
        if i >= 3:
            ctx.params['partition_count'] = 13
        ctx.artifact_dir.mkdir()
        data = lung.run(ctx).summary
        spec = data["streaming"]
        assert spec["partition_count"] == (13 if i >= 3 else 4)
        assert spec["completed_chunks"] == 4 and spec["reused_chunks"] == (4 if i in (2, 4) else 0)
        assert data["model"]["inference_patch_size"] == 128 * scale
        assert sum(spec["label_counts"]) == w*h
        mask = tifffile.imread(ctx.artifact_dir / spec["raw_file"])
        np.testing.assert_array_equal(mask, lung.predict(model, rgb, feature_downsample=scale))
