"""An off-center prediction, not geometric centering, determines the evidence crop."""
import json
from types import SimpleNamespace

import numpy as np

from app.services.analysis.base import OverlayWriter
from app.services.evidence_selection import select_evidence
from app.services import evidence_selection


def raster(tmp_path, values, kind="tissue_semantic", heatmap=False):
    artifact = tmp_path / kind
    artifact.mkdir()
    writer = OverlayWriter(artifact, values.shape[1], values.shape[0], 6)
    writer.build_from_top(values)
    overlay = writer.manifest({"type": "heatmap" if heatmap else "classes", "downsample": 64,
        "legend": [{"key": "1", "label": "tumor", "color": "#ff0000"}, {"key": "2", "label": "normal", "color": "#00ff00"}]})
    (artifact / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    job = SimpleNamespace(id="source-job", kind=kind, artifact_dir=str(artifact), result_json={"positive_label": "tumor"})
    slide = SimpleNamespace(width0=values.shape[1] * 64, height0=values.shape[0] * 64)
    return job, slide, overlay


def test_selects_predicted_tumor_away_from_the_slide_center(tmp_path):
    values = np.full((64, 128), 2, dtype=np.uint8)
    values[44:60, 104:120] = 1
    job, slide, _ = raster(tmp_path, values)
    result = select_evidence(job, slide, {"type": "whole_slide"}, {})
    assert result["geometry"] == {"min_x": 104 * 64, "min_y": 44 * 64, "max_x": 120 * 64, "max_y": 60 * 64}
    assert result["score"] == 1 and result["source_job_id"] == job.id
    assert result["metric"] == "predicted_tumor_area_fraction"


def test_roi_excludes_an_outside_hotspot_without_center_fallback(tmp_path):
    values = np.full((64, 128), 2, dtype=np.uint8)
    values[44:60, 104:120] = 1
    job, slide, _ = raster(tmp_path, values)
    scope = {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 4096, "max_y": 4096}}
    assert select_evidence(job, slide, scope, {}) is None


def test_heatmap_uses_saved_probability_values(tmp_path):
    values = np.zeros((32, 96), dtype=np.uint8)
    values[10:26, 70:86] = 240
    job, slide, _ = raster(tmp_path, values, kind="tumor_heatmap", heatmap=True)
    result = select_evidence(job, slide, {"type": "whole_slide"}, {})
    assert result["geometry"]["min_x"] == 70 * 64
    assert result["score"] == 1 and result["probability_threshold"] == .5


def test_target_crossing_native_tile_boundary_is_not_lost(tmp_path):
    values = np.full((32, 300), 2, dtype=np.uint8)
    values[8:24, 248:264] = 1
    job, slide, _ = raster(tmp_path, values)
    result = select_evidence(job, slide, {"type": "whole_slide"}, {})
    assert result["geometry"]["min_x"] == 248 * 64
    assert result["score"] == 1


def test_missing_native_prediction_cannot_produce_evidence(tmp_path):
    values = np.full((32, 300), 2, dtype=np.uint8)
    values[8:24, 270:286] = 1
    job, slide, overlay = raster(tmp_path, values)
    (tmp_path / job.kind / "overlay" / str(overlay["max_level"]) / "1_0.png").unlink()
    assert select_evidence(job, slide, {"type": "whole_slide"}, {}) is None
    assert select_evidence(job, slide, {"type": "whole_slide"}, {"statistics_unavailable": True}) is None


def test_selection_cannot_extend_outside_requested_scope(tmp_path):
    values = np.ones((64, 128), dtype=np.uint8)
    job, slide, _ = raster(tmp_path, values)
    scope = {"type": "roi", "geometry": {"min_x": 100.5, "min_y": 200.25, "max_x": 2500.75, "max_y": 1900.5}}
    selected = select_evidence(job, slide, scope, {})["geometry"]
    assert selected["min_x"] >= 100.5 and selected["min_y"] >= 200.25
    assert selected["max_x"] <= 2500.75 and selected["max_y"] <= 1900.5


def test_nuclear_evidence_is_selected_from_observed_centroids(tmp_path):
    artifact = tmp_path / "nuclei"; artifact.mkdir()
    (artifact / "manifest.json").write_text(json.dumps({"vector": "nuclei.json"}))
    (artifact / "nuclei.json").write_text(json.dumps({"types": [], "instances": [
        {"centroid": [200, 200]}, {"centroid": [6500, 2600]}, {"centroid": [6550, 2700]}, {"centroid": [6600, 2750]}]}))
    job = SimpleNamespace(id="nuclei-job", kind="nuclei_segmentation", artifact_dir=str(artifact), result_json={})
    slide = SimpleNamespace(width0=8192, height0=4096)
    result = select_evidence(job, slide, {"type": "whole_slide"}, {})
    assert result["score"] == 3 and result["geometry"]["min_x"] > 4000
    assert result["method"] == "nuclear_centroid_density_max_v1"


def test_bounded_search_refines_a_coarse_candidate_and_reports_native_score(tmp_path, monkeypatch):
    monkeypatch.setattr(evidence_selection, "MAX_SCORE_CELLS", 64)
    values = np.full((64, 128), 2, dtype=np.uint8)
    values[44:60, 104:120] = 1
    job, slide, _ = raster(tmp_path, values)
    result = select_evidence(job, slide, {"type": "whole_slide"}, {})
    assert result["selection_grid_stride"] > 1
    assert 0 < result["score"] <= 1
    assert result["geometry"]["min_x"] > slide.width0 / 2
