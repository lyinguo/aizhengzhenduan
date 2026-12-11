"""Area percentages must differ from counts and preserve the selected evidence."""
from copy import deepcopy
import json
from types import SimpleNamespace

import pytest

from app.services.nuclear_area import nuclear_area_statistics
from app.services.scoped_results import summarize_job
from app.services.jobview import job_result
from app.services.generative import evidence_input, _percentages, validate_grounding, GeneratedSections, ReportGenerationError
from app.services.reports import measurement_rows
from app.routers.jobs import _metrics_csv

TYPES = [{"key": "a", "label": "A", "color": "#ff0000"}, {"key": "b", "label": "B", "color": "#0000ff"}]


def test_area_is_not_a_cell_count_and_missing_calibration_is_not_invented():
    instances = [{"type": "a", "area_px": 10, "area_um2": 0.625}, {"type": "b", "area_px": 90, "area_um2": 5.625}]
    original = deepcopy(instances)
    result = nuclear_area_statistics(instances, TYPES)
    assert [row["percent"] for row in result["nuclei_area_distribution"]] == [10, 90]
    assert result["total_nuclear_area_px"] == 100 and result["total_nuclear_area_um2"] == 6.25
    assert instances == original
    instances[1]["area_um2"] = None
    assert nuclear_area_statistics(instances, TYPES)["total_nuclear_area_um2"] is None


@pytest.mark.parametrize("bad", [None, -1, 0, True, float("nan"), float("inf"), "20"])
def test_invalid_area_is_excluded_with_explicit_denominator(bad):
    result = nuclear_area_statistics([{"type": "a", "area_px": bad}, {"type": "b", "area_px": 20}], TYPES)
    assert result["nuclear_area_sampling"]["excluded_instances"] == 1
    assert result["nuclei_area_distribution"][1]["percent"] == 100
    assert result["total_nuclear_area_um2"] is None


def test_empty_and_legacy_without_area_are_different():
    empty = nuclear_area_statistics([], TYPES)
    assert empty["nuclear_area_sampling"]["available"] and empty["total_nuclear_area_px"] == 0
    legacy = nuclear_area_statistics([{"type": "a"}], TYPES)
    assert not legacy["nuclear_area_sampling"]["available"]
    unknown = nuclear_area_statistics([{"type": "other", "area_px": 25}], TYPES)
    assert sum(row["percent"] for row in unknown["nuclei_area_distribution"]) == 100


def make_job(tmp_path):
    vector = {"types": TYPES, "instances": [{"type": "a", "area_px": 10, "area_um2": 0.625, "centroid": [25, 5]},
              {"type": "b", "area_px": 90, "area_um2": 5.625, "centroid": [35, 5]}]}
    (tmp_path / "manifest.json").write_text(json.dumps({"vector": "nuclei.json"}))
    (tmp_path / "nuclei.json").write_text(json.dumps(vector))
    return SimpleNamespace(id="area-job", kind="nuclei_segmentation", state="succeeded", artifact_dir=str(tmp_path), algorithm_version="real-model@1",
                          actual_device_json={}, model_version_id=None, input_json={}, result_json={"region": {"x": 20, "y": 0, "width": 20, "height": 10}})


def test_roi_selects_real_instances_and_never_reuses_old_area_outside_coverage(tmp_path):
    job = make_job(tmp_path)
    slide = SimpleNamespace(width0=40, height0=20, mpp_x=.25, mpp_y=.25)
    scope = {"type": "roi", "geometry": {"min_x": 20, "min_y": 0, "max_x": 30, "max_y": 10}}
    result = summarize_job(job, slide, scope)
    assert result["total_nuclei"] == 1 and result["total_nuclear_area_px"] == 10
    assert result["nuclei_area_distribution"][0]["percent"] == 100
    job.result_json.update(result)
    outside = summarize_job(job, slide)
    assert outside["statistics_unavailable"]
    assert not any(key in outside for key in ("nuclei_area_distribution", "nuclear_area_sampling", "total_nuclear_area_px"))


def test_historical_view_csv_and_report_evidence_share_true_areas(tmp_path):
    job = make_job(tmp_path)
    original = deepcopy(job.result_json)
    result = job_result(job)["summary"]
    assert result["total_nuclear_area_px"] == 100 and job.result_json == original
    csv = _metrics_csv(result)
    assert "nuclei:A:instance_mask_area_px,10.0" in csv and "nuclei:B:instance_mask_percent,90.0" in csv
    source = evidence_input({"slide": {"id": "slide"}}, [dict(result, kind=job.kind)], {"type": "whole_slide"}, "")
    assert source["evidence"][0]["nuclear_area_sampling"]["denominator"] == "sum_valid_selected_instance_areas"
    assert 90 in _percentages(source["evidence"][0])
    measurements = measurement_rows({"provenance": {"input_snapshot": source}})
    assert any(row["value"] == 90 and row["unit"] == "% 有效实例总面积" for row in measurements)


def test_report_cannot_present_area_as_a_count_percentage():
    record = {"evidence_id": "E1", "kind": "nuclei_segmentation", "counts": [{"percent": 50}],
              "nuclei_area_distribution": [{"percent": 90}]}
    def sections(text):
        return GeneratedSections(summary="依据已保存的模型证据人工复核。", observations=[{"evidence_id": "E1", "text": text}],
                                 limitations=["需人工复核"], evidence_ids=["E1"])
    validate_grounding(sections("B类实例掩码面积占比为90%。"), {"evidence": [record]})
    with pytest.raises(ReportGenerationError, match="UNGROUNDED_METRIC"):
        validate_grounding(sections("B类细胞数量占比为90%。"), {"evidence": [record]})
