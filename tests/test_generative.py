"""Provider contract tests; real-model acceptance is a separate, recorded integration run."""
import json

import httpx
import pytest

from app.core.config import get_settings
from app.services import generative


@pytest.fixture
def provider(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "report_llm_stream", False)
    monkeypatch.setattr(settings, "report_llm_base_url", "http://local-model/v1")
    monkeypatch.setattr(settings, "report_llm_model", "test-model")
    monkeypatch.setattr(settings, "report_llm_local", True)
    monkeypatch.setattr(settings, "report_llm_weights_sha256", "a" * 64)
    return settings


def arguments():
    return ({"slide": {"id": "s1", "name": "nonclinical test"}, "limitations": ["test data"]},
            [{"job_id": "j1", "kind": "tissue_semantic", "distribution": [{"label": "tumor", "percent": 12}],
              "scope": {"type": "whole_slide"}, "model": {"version": "v1", "weights_sha256": "b" * 64}}],
            {"type": "whole_slide"}, "unverified source text")


def response(citations=None, finish="stop"):
    return {"id": "actual-provider-response-id", "model": "test-model", "usage": {"completion_tokens": 40},
            "choices": [{"finish_reason": finish, "message": {"content": json.dumps({
                "summary": "This provider-contract fixture requires human review.",
                "observations": [{"evidence_id": "E1", "text": "12% predicted tumor"}],
                "recommendations": ["Review original slide"], "limitations": ["Not clinical validation"],
                "evidence_ids": citations or ["E1"]})}}]}


def test_real_provider_request_contract_and_provenance(provider, monkeypatch):
    def post(url, **kwargs):
        assert url == "http://local-model/v1/chat/completions"
        payload = kwargs["json"]
        assert payload["model"] == "test-model"
        source = json.loads(payload["messages"][1]["content"])
        assert source["evidence"][0]["class_area_percent_of_classified_pixels"][0]["percent"] == 12
        assert source["unverified_supplementary_context"] == "unverified source text"
        assert payload["chat_template_kwargs"]["enable_thinking"] is False
        return httpx.Response(200, json=response(), request=httpx.Request("POST", url))
    monkeypatch.setattr(generative.httpx, "post", post)
    result = generative.generate_report(*arguments())
    assert result["engine"] == "llm:test-model"
    trace = result["provenance"]
    assert len(trace["request_sha256"]) == 64
    assert trace["weights_sha256"] == "a" * 64
    assert trace["source_evidence"][0]["job_id"] == "j1"
    assert trace["input_snapshot"]["evidence"][0]["class_area_percent_of_classified_pixels"][0]["percent"] == 12
    assert trace["requires_human_review"] and trace["location"] == "local"


@pytest.mark.parametrize("body,reason", [(response(["E99"]), "REPORT_INVALID_CITATION"),
                                        (response(finish="length"), "REPORT_MODEL_TRUNCATED"),
                                        ({"choices": []}, "REPORT_MODEL_INVALID_OUTPUT")])
def test_invalid_generation_is_rejected_without_rule_fallback(provider, monkeypatch, body, reason):
    monkeypatch.setattr(generative.httpx, "post", lambda url, **kwargs:
                        httpx.Response(200, json=body, request=httpx.Request("POST", url)))
    with pytest.raises(generative.ReportGenerationError, match=reason):
        generative.generate_report(*arguments())


def test_report_revising_stage_only_after_rejected_output(provider, monkeypatch):
    attempts = iter([response(["E99"]), response()])
    monkeypatch.setattr(generative.httpx, "post", lambda url, **kwargs:
                        httpx.Response(200, json=next(attempts), request=httpx.Request("POST", url)))
    stages = []
    result = generative.generate_report(*arguments(), on_retry=lambda: stages.append("revising"))
    assert stages == ["revising"]
    assert len(result["provenance"]["attempts"]) == 2


def test_unreachable_model_is_an_explicit_failure(provider, monkeypatch):
    def post(*args, **kwargs):
        raise httpx.ConnectError("private transport detail")
    monkeypatch.setattr(generative.httpx, "post", post)
    with pytest.raises(generative.ReportGenerationError, match="REPORT_MODEL_UNAVAILABLE") as error:
        generative.generate_report(*arguments())
    assert "private transport detail" not in str(error.value)


def stream_response(monkeypatch, finish="stop"):
    from contextlib import contextmanager

    @contextmanager
    def stream(method, url, **kwargs):
        assert method == "POST" and kwargs["json"]["stream_options"]["include_usage"]
        message = response()["choices"][0]["message"]["content"]
        rows = [{"id": "stream-id", "model": "local", "choices": [{
            "delta": {"content": part}, "finish_reason": reason}]}
            for part, reason in [(message[:40], None), (message[40:], finish)]]
        rows.append({"choices": [], "usage": {"completion_tokens": 42}})
        text = "\n\n".join("data: " + json.dumps(row) for row in rows) + "\n\ndata: [DONE]\n"
        yield httpx.Response(200, text=text, request=httpx.Request(method, url))

    monkeypatch.setattr(generative.httpx, "stream", stream)


def test_first_delta_is_not_throttled(provider, monkeypatch):
    monkeypatch.setattr(provider, "report_llm_stream", True)
    stream_response(monkeypatch)
    counts = []
    generative.generate_report(*arguments(), on_progress=counts.append)
    assert counts == [40]


def test_stream_keeps_reading_past_original_timeout_and_validates(provider, monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setattr(provider, "report_llm_stream", True)
    monkeypatch.setattr(provider, "report_llm_timeout_seconds", 600)
    stream_response(monkeypatch)
    times = iter([0, 0, 0, 400, 500, 700])
    monkeypatch.setattr(generative, "time", SimpleNamespace(monotonic=lambda: next(times, 701)))
    counts = []
    result = generative.generate_report(*arguments(), on_progress=counts.append)
    assert counts[0] == 40 and counts[1] > counts[0]
    trace = result["provenance"]
    assert trace["usage"]["completion_tokens"] == 42 and trace["response_id"] == "stream-id"
    assert trace["elapsed_seconds"] > 600


@pytest.mark.parametrize("finish", ["length", None])
def test_unfinished_stream_cannot_publish(provider, monkeypatch, finish):
    monkeypatch.setattr(provider, "report_llm_stream", True)
    stream_response(monkeypatch, finish)
    with pytest.raises(generative.ReportGenerationError, match="REPORT_MODEL_TRUNCATED"):
        generative.generate_report(*arguments())


def test_stream_deadline(provider, monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setattr(provider, "report_llm_stream", True)
    stream_response(monkeypatch)
    times = iter([0, 0, 0, 1900])
    monkeypatch.setattr(generative, "time", SimpleNamespace(monotonic=lambda: next(times)))
    with pytest.raises(generative.ReportGenerationError, match="REPORT_MODEL_TIMEOUT"):
        generative.generate_report(*arguments())


def test_missing_configuration_cannot_claim_generation(provider, monkeypatch):
    monkeypatch.setattr(provider, "report_llm_model", "")
    with pytest.raises(generative.ReportGenerationError, match="REPORT_MODEL_NOT_CONFIGURED"):
        generative.generate_report(*arguments())


def test_real_acceptance_failure_cannot_confuse_mask_composition_with_coverage():
    source = generative.evidence_input({"slide": {}}, [
        {"job_id": "mask", "kind": "tissue_mask", "coverage": .482,
         "distribution": [{"label": "tissue", "percent": 100}]}], {"type": "whole_slide"}, "")
    assert source["evidence"][0]["foreground_coverage_percent_of_sampled_pixels"] == 48.2
    assert "distribution" not in source["evidence"][0]
    invalid = generative.GeneratedSections.model_validate({
        "summary": "This result requires human review.", "observations": [{"evidence_id": "E1", "text": "覆盖率为100%。"}],
        "limitations": ["Not clinical"], "evidence_ids": ["E1"]})
    with pytest.raises(generative.ReportGenerationError, match="REPORT_UNGROUNDED_METRIC"):
        generative.validate_grounding(invalid, source)
    invalid.observations[0].text = "覆盖率为48.2%。"
    generative.validate_grounding(invalid, source)


@pytest.mark.parametrize("display", ["9.9%", "9.92%", "9.9191%"])
def test_metric_grounding_respects_displayed_decimal_precision(display):
    source = {"evidence": [{"evidence_id": "E1", "positive_probability_area_percent_of_sampled_pixels": 9.9191}]}
    result = generative.GeneratedSections.model_validate({
        "summary": "Review of the recorded probability map.",
        "observations": [{"evidence_id": "E1", "text": display}], "limitations": ["Review required"], "evidence_ids": ["E1"]})
    generative.validate_grounding(result, source)


def test_heatmap_report_preserves_score_grid_unit_without_clinical_probability():
    from app.services.reports import measurement_rows
    source = generative.evidence_input({'slide': {}}, [{'job_id': 'heatmap', 'kind': 'tumor_heatmap',
        'positive_fraction': .5, 'value_contract': {'clinically_calibrated': False}}], {'type': 'whole_slide'}, '')
    record = source['evidence'][0]
    assert record['high_score_percent_of_saved_heatmap_grid'] == 50
    assert record['raw_uint8_threshold'] == 128
    assert 'positive_probability_area_percent_of_sampled_pixels' not in record
    rows = measurement_rows({'provenance': {'input_snapshot': source}})
    assert rows[0]['label'] == '热图高分网格占比（原始值≥128）'
    result = generative.GeneratedSections.model_validate({
        'summary': 'Review of the uncalibrated saved score grid.',
        'observations': [{'evidence_id': 'E1', 'text': '患癌概率为50%。'}],
        'limitations': ['Not clinically calibrated'], 'evidence_ids': ['E1']})
    with pytest.raises(generative.ReportGenerationError, match='METRIC_UNIT_MISMATCH'):
        generative.validate_grounding(result, source)
    result.observations[0].text = '热图高分网格占比50%，不是患癌概率。'
    generative.validate_grounding(result, source)


def test_tissue_area_cannot_be_described_as_a_cell_fraction():
    source = {"evidence": [{"evidence_id": "E1", "kind": "tissue_semantic",
                           "class_area_percent_of_classified_pixels": [{"label": "tumor", "percent": 83.3992}]}]}
    result = generative.GeneratedSections.model_validate({
        "summary": "Review of the recorded tissue map.",
        "observations": [{"evidence_id": "E1", "text": "肿瘤细胞占比83.4%。"}],
        "limitations": ["Review required"], "evidence_ids": ["E1"]})
    with pytest.raises(generative.ReportGenerationError, match="REPORT_METRIC_UNIT_MISMATCH"):
        generative.validate_grounding(result, source)
    result.observations[0].text = "肿瘤组织区域面积占比83.4%。"
    generative.validate_grounding(result, source)


def test_unobserved_classes_are_not_presented_to_the_model_as_observed_tissue():
    source = generative.evidence_input({"slide": {}}, [{"job_id": "j", "kind": "tissue_semantic",
        "distribution": [{"label": "tumor", "percent": 83.4}, {"label": "necrosis", "percent": 0}]}],
        {"type": "roi"}, "")
    observed = source["evidence"][0]["class_area_percent_of_classified_pixels"]
    assert observed == [{"label": "tumor", "percent": 83.4}]


def test_explicit_absence_of_cell_measurements_is_not_a_false_unit_error():
    source = {"evidence": [{"evidence_id": "E1", "kind": "fine_tissue"}]}
    result = generative.GeneratedSections.model_validate({
        "summary": "依据已保存的组织图块研究预测进行复核。",
        "observations": [{"evidence_id": "E1", "text": "模型将图像分为九类结直肠组织，按图块判断而非细胞分型或逐像素分割，未提供细胞计数或细胞比例。"}],
        "limitations": ["需人工复核"], "evidence_ids": ["E1"]})
    generative.validate_grounding(result, source)
    for invalid in ("肿瘤细胞占比偏高。", "未提供细胞比例；肿瘤细胞占比为83%。", "不能排除肿瘤细胞占比偏高。", "未提供细胞比例但估计细胞占比83%。"):
        result.observations[0].text = invalid
        with pytest.raises(generative.ReportGenerationError, match="REPORT_METRIC_UNIT_MISMATCH"):
            generative.validate_grounding(result, source)


def test_tissue_pixels_never_reach_report_as_cell_counts():
    source = generative.evidence_input({"slide": {}}, [
        {"job_id": "j", "kind": "tissue_semantic", "model": {"training_data": {"demo_only": True}},
         "distribution": [{"label": "stroma", "pixels": 21, "cells": 21, "percent": 100}]},
        {"job_id": "n", "kind": "nuclei_segmentation", "total_nuclei": 103}],
        {"type": "whole_slide"}, "")
    tissue, nuclei = generative._model_input(source)["evidence"]
    assert tissue["class_area_percent_of_classified_pixels"] == [
        {"label": "stroma", "pixels": 21, "percent": 100}]
    assert tissue["training_data"]["demo_only"] is True
    assert nuclei["total_nuclei"] == 103
    assert source["evidence"][0]["job_id"] == "j"
