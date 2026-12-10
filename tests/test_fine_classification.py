import os
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from PIL import Image
import pytest

from app.core.config import get_settings
from app.services.analysis import fine_tissue, hovernext
from app.services.generative import evidence_input, GeneratedSections, validate_grounding, ReportGenerationError
from app.services.interpretation import generate


def test_tissue_context_uses_physical_patch_size_and_rejects_anisotropic_calibration():
    assert fine_tissue.patch_size(.5, .5)[0] == 224
    assert fine_tissue.patch_size(4, 4)[0] == 28
    assert fine_tissue.patch_size(None, None)[1]
    with pytest.raises(RuntimeError, match="非等距"):
        fine_tissue.patch_size(.5, 1)


def test_patch_ratios_are_not_serialized_as_pixel_area_or_cell_ratios():
    source = evidence_input({"slide": {"id": "s"}}, [{"kind": "fine_tissue", "distribution": [{"label": "mucus", "percent": 25}]}],
                            {"type": "whole_slide"}, "")
    row = source["evidence"][0]
    assert "class_area_percent_of_classified_pixels" not in row
    assert row["class_patch_percent_of_classified_samples"][0]["percent"] == 25


def test_generated_patch_percentage_requires_explicit_patch_unit():
    source = evidence_input({"slide": {"id": "s"}}, [{"kind": "fine_tissue", "distribution": [{"label": "mucus", "percent": 25}]}],
                            {"type": "whole_slide"}, "")
    body = {"summary": "模型预测需要进行人工复核。", "observations": [{"evidence_id": "E1", "text": "黏液占25%。"}],
            "evidence_ids": ["E1"], "limitations": ["图块分类，非逐像素分割"]}
    with pytest.raises(ReportGenerationError, match="图块数量占比"):
        validate_grounding(GeneratedSections.model_validate(body), source)
    body["observations"][0]["text"] = "模型将25%的图块分类为黏液。"
    validate_grounding(GeneratedSections.model_validate(body), source)


def test_fine_evidence_describes_patch_score_instead_of_pixel_area():
    from app.services.evidence_selection import _target
    _, metric, description = _target(SimpleNamespace(kind="fine_tissue", result_json={"positive_label": fine_tissue.LABELS[-1]}),
                                     {"type": "classes", "legend": [{"key": "9", "label": fine_tissue.LABELS[-1]}]}, {})
    assert metric == "predicted_tumor_patch_fraction" and "图块数量占比" in description


def test_inflammatory_cells_are_never_relabelled_as_lymphocytes():
    report = generate({"id": "s"}, [{"kind": "nuclei_segmentation", "total_nuclei": 7,
        "counts": [{"key": "inflammatory", "label": "炎性细胞核", "count": 7, "percent": 100}]}])
    assert "炎性细胞核" in report["observations"][0]
    assert "淋巴" not in report["observations"][0]


def test_cell_service_coordinates_and_checkpoint_are_validated_before_publication():
    types = [{"key": key} for key in hovernext.TYPE_KEYS]
    data = {"model": {"weights_sha256": hovernext.CHECKPOINT}, "types": types, "instances": [{
        "type": "inflammatory", "area_px": 20, "score": .8, "centroid": [5, 5],
        "points": [[-.5, 0], [3, 0], [3, 3], [0, 3]]}]}
    validated = hovernext.validate_prediction(data, 10, 10)
    assert validated[0]["points"][0] == [0, 0]
    data["instances"][0]["centroid"][0] = 1000
    with pytest.raises(RuntimeError, match="坐标超出"):
        hovernext.validate_prediction(data, 10, 10)
    data["model"]["weights_sha256"] = "unverified"
    with pytest.raises(RuntimeError, match="摘要"):
        hovernext.validate_prediction(data, 10, 10)


def test_missing_fine_model_is_not_exposed(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "research_models_enabled", True)
    monkeypatch.setattr(get_settings(), "fine_tissue_weights_path", str(tmp_path / "missing.pth"))
    assert not fine_tissue.available()


def test_unavailable_real_cell_service_fails_without_rule_fallback(tmp_path, monkeypatch):
    import httpx
    from app.services.analysis.base import AnalysisContext
    monkeypatch.setattr(get_settings(), "research_models_enabled", True)
    monkeypatch.setattr(get_settings(), "hovernext_base_url", "http://private-research-model")
    monkeypatch.setattr(hovernext, "get_reader", lambda path: SimpleNamespace(
        read_region=lambda *args: np.full((32, 32, 3), 128, np.uint8)))
    def fail(*args, **kwargs):
        raise httpx.ConnectError("isolated test service unavailable")
    monkeypatch.setattr(hovernext.httpx, "post", fail)
    ctx = AnalysisContext("job", "slide", Path("test-public.tiff"), 32, 32, 5, None, None, tmp_path)
    with pytest.raises(RuntimeError, match="不会回退"):
        hovernext.run(ctx)
    assert not list(tmp_path.iterdir())


def test_optional_real_pathmnist_classifier_contract():
    path = os.environ.get("LAMINA_TEST_FINE_WEIGHTS")
    data_path = os.environ.get("LAMINA_TEST_FINE_DATA")
    if not path or not data_path:
        pytest.skip("Set real PathMNIST checkpoint and test data paths")
    torch = pytest.importorskip("torch")
    torch.set_num_threads(2)
    with np.load(data_path) as data:
        images = [Image.fromarray(row) for row in data["images"][:4]]
    values = fine_tissue.predict(fine_tissue.load_model(path, "cpu"), images)
    assert values.shape == (4, 9) and np.isfinite(values).all()
    assert np.allclose(values.sum(1), 1)
