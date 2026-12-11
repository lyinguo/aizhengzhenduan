import json
from datetime import datetime, timedelta
from types import SimpleNamespace

import numpy as np
import pytest

from app.core.errors import AppError
from app.services.analysis.base import OverlayWriter
from app.services.interpretation import generate
from app.services.scoped_results import normalize_scope, scoped_summaries, summarize_job


def make_result(tmp_path, kind="tissue_semantic", grid=None, job_id="job-1"):
    grid = np.array([[1, 1, 2, 2], [1, 1, 2, 2]], dtype=np.uint8) if grid is None else grid
    root = tmp_path / job_id
    writer = OverlayWriter(root, grid.shape[1], grid.shape[0], 0)
    writer.build_from_top(grid)
    overlay = writer.manifest({"type": "heatmap" if kind == "tumor_heatmap" else "classes", "downsample": 10,
                               "palette": {"1": "#ff0000", "2": "#0000ff"},
                               "legend": [{"key": "1", "label": "A", "color": "#ff0000"},
                                          {"key": "2", "label": "B", "color": "#0000ff"}]})
    (root / "manifest.json").write_text(json.dumps({"overlay": overlay}))
    job = SimpleNamespace(id=job_id, kind=kind, created_at=datetime(2026, 1, 1), artifact_dir=str(root), input_json={},
                          result_json={"kind": kind, "grid": {"width": grid.shape[1], "height": grid.shape[0]},
                                       "distribution": [{"label": "OLD WHOLE-SLIDE", "percent": 50}], "coverage": 0.5})
    slide = SimpleNamespace(id="slide", width0=grid.shape[1] * 10, height0=grid.shape[0] * 10, mpp_x=0.25, mpp_y=0.25)
    return job, slide


def test_roi_recomputes_opposite_regions_instead_of_reusing_whole_slide(tmp_path):
    job, slide = make_result(tmp_path)
    whole = summarize_job(job, slide)
    left = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 20, "max_y": 20}})
    right = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 20, "min_y": 0, "max_x": 40, "max_y": 20}})
    assert whole["sampled_pixels"] == 8
    assert whole["distribution"][0]["percent"] == 50
    assert left["distribution"][0]["label"] == "A" and left["distribution"][0]["percent"] == 100
    assert right["distribution"][0]["label"] == "B" and right["distribution"][0]["percent"] == 100
    assert job.result_json["distribution"][0]["label"] == "OLD WHOLE-SLIDE"


def test_histogram_handles_tile_boundaries_odd_sizes_and_background(tmp_path):
    grid = np.ones((5, 511), dtype=np.uint8)
    grid[:, 254:] = 2
    grid[:, 510] = 0
    job, slide = make_result(tmp_path, grid=grid)
    summary = summarize_job(job, slide)
    assert summary["sampled_pixels"] == 2555
    assert summary["unannotated_pixels"] == 5
    assert summary["annotated_pixels"] == 2550
    assert sum(row["pixels"] for row in summary["distribution"]) == 2550


@pytest.mark.parametrize("geometry", [
    {"min_x": -1, "min_y": 0, "max_x": 10, "max_y": 10},
    {"min_x": 10, "min_y": 0, "max_x": 1, "max_y": 10},
    {"min_x": 0, "min_y": 0, "max_x": float("nan"), "max_y": 10},
    {"min_x": 0},
])
def test_invalid_scope_is_rejected_not_replaced_with_whole_slide(geometry):
    with pytest.raises(AppError):
        normalize_scope({"type": "roi", "geometry": geometry}, 40, 20)


def test_heatmap_uses_roi_histogram_and_drops_unavailable_class_distribution(tmp_path):
    job, slide = make_result(tmp_path, kind="tumor_heatmap", grid=np.array([[0, 10, 200, 255]], dtype=np.uint8))
    scope = {"type": "roi", "geometry": {"min_x": 20, "min_y": 0, "max_x": 40, "max_y": 10}}
    result = summarize_job(job, slide, scope)
    assert result["positive_fraction"] == 1
    assert result["distribution"] == []
    assert sum(row["pixels"] for row in result["intensity_distribution"]) == 2
    assert result["unannotated_pixels"] is None


def test_heatmap_preserves_full_scalar_histogram_and_explicit_zero_denominator(tmp_path):
    job, slide = make_result(tmp_path, kind="tumor_heatmap", grid=np.array([[0, 127, 128, 255]], dtype=np.uint8))
    job.result_json.update(algorithm_version='patch_classifier@1.0.0', positive_label='tumor')
    result = summarize_job(job, slide)
    counts = result['intensity_histogram']['counts']
    assert len(counts) == 256 and sum(counts) == 4
    assert counts[0] == counts[127] == counts[128] == counts[255] == 1
    assert result['high_score_fraction'] == .5 and result['intensity_mean'] == 127.5
    assert result['value_contract']['source'] == 'patch_classifier_softmax_uint8'
    assert result['value_contract']['clinically_calibrated'] is False
    assert result['value_contract']['denominator'] == 'available_saved_heatmap_grid_including_zero'
    assert job.result_json.get('value_contract') is None  # History is not rewritten.


def test_interpretation_deduplicates_history_and_uses_scoped_measurements(tmp_path):
    old, slide = make_result(tmp_path, kind="tissue_mask", job_id="old")
    new, _ = make_result(tmp_path, kind="tissue_mask", job_id="new", grid=np.array([[0, 0, 1, 1], [0, 0, 1, 1]], dtype=np.uint8))
    new.created_at = old.created_at + timedelta(seconds=1)
    scope = {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 20, "max_y": 20}}
    summaries = scoped_summaries([old, new], slide, scope)
    assert len(summaries) == 1 and summaries[0]["coverage"] == 0
    interpretation = generate({"id": slide.id}, summaries, scope)
    assert len(interpretation["findings"]) == 1
    assert interpretation["findings"][0]["value"] == "0.0%"


def test_missing_roi_artifact_never_leaks_whole_slide_metrics(tmp_path):
    job, slide = make_result(tmp_path)
    job.artifact_dir = None
    result = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 10, "max_y": 10}})
    assert "distribution" not in result and result["statistics_unavailable"]


def test_nuclei_are_counted_by_centroid_and_missing_coverage_is_disclosed(tmp_path):
    job, slide = make_result(tmp_path, kind="nuclei_segmentation")
    root = tmp_path / job.id
    (root / "manifest.json").write_text(json.dumps({"vector": "nuclei.json"}))
    (root / "nuclei.json").write_text(json.dumps({"types": [{"key": "A", "label": "A"}],
        "instances": [{"type": "A", "centroid": [5, 5]}, {"type": "A", "centroid": [30, 5]}]}))
    # Legacy jobs can omit input_json.roi; the recorded analyzed region still limits coverage.
    job.result_json["region"] = {"x": 0, "y": 0, "width": 20, "height": 20}
    result = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 20, "min_y": 0, "max_x": 40, "max_y": 20}})
    assert "total_nuclei" not in result
    assert result["partial_coverage"] and result["statistics_unavailable"]
    inside = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 10, "max_y": 10}})
    assert inside["total_nuclei"] == 1 and inside["density_per_mm2"] > 0


def test_uncovered_legacy_roi_is_not_reported_as_empty_tissue(tmp_path):
    job, slide = make_result(tmp_path, kind="tissue_mask")
    job.result_json["scope"] = {"type": "rectangle", "geometry": {"min_x": 20, "min_y": 0, "max_x": 40, "max_y": 20}}
    requested = {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 20, "max_y": 20}}
    summary = summarize_job(job, slide, requested)
    assert summary["statistics_unavailable"] and "coverage" not in summary
    report = generate({"id": slide.id}, [summary], requested)
    assert report["findings"] == []
    assert any("覆盖" in item for item in report["limitations"])


def test_retrieval_matches_outside_query_are_preserved_but_changed_query_is_rejected(tmp_path):
    job, slide = make_result(tmp_path, kind="similar_patches")
    job.result_json.update({"query": {"x": 0, "y": 0, "size": 10}, "matches": [{"x": 25, "y": 5, "size": 5, "similarity": 0.9}]})
    whole = summarize_job(job, slide)
    same = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 0, "min_y": 0, "max_x": 10, "max_y": 10}})
    assert len(whole["matches"]) == len(same["matches"]) == 1
    other = summarize_job(job, slide, {"type": "roi", "geometry": {"min_x": 20, "min_y": 0, "max_x": 30, "max_y": 10}})
    assert other["statistics_unavailable"] and "matches" not in other
