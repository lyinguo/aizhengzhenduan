"""Translation guards/cache tests; real models have a separate opt-in contract."""
from copy import deepcopy
import hashlib
import os

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import TextTranslation
from app.services import translations as tr


def test_numeric_citation_and_identifier_changes_are_rejected():
    source = "当前ROI中，42.8429%，215个细胞核。[E1]"
    good = "In ROI, 42.8429%, 215 nuclei. [E1]"
    tr.validate(source, good, "en")
    with pytest.raises(ValueError, match="numeric"):
        tr.validate(source, good.replace("42.8429", "42.84229"), "en")
    with pytest.raises(ValueError, match="numeric"):
        tr.validate(source, good.replace("[E1]", "[E2]"), "en")
    identifier = "e8df8370-ea2b-4e9d-a12a-98efd14d973d"
    assert tr.protected("来源 " + identifier)[0][identifier] == 1
    with pytest.raises(ValueError, match="numeric"):
        tr.validate("40个细胞核，4.8485%。", "4.8485 nuclei, 40%.", "en")


def test_medical_terminology_matches_longest_phrase_without_conflicting_subterms():
    assert tr.required_terms("肿瘤性细胞核", "en") == ["neoplastic nuclei"]
    assert tr.required_terms("Inflammatory nuclei", "zh") == ["炎性细胞核"]
    with pytest.raises(ValueError, match="terminology"):
        tr.validate("Inflammatory nuclei: 40.", "煽动性核：40。", "zh")
    tr.validate("Inflammatory nuclei: 40.", "炎性细胞核：40。", "zh")
    with pytest.raises(ValueError, match="terminology"):
        tr.validate("器官筛选和局部证据", "Organ screening and partial evidence", "en")
    tr.validate("器官筛选和局部证据", "Organ filtering and local evidence", "en")


def test_large_inputs_are_split_without_truncating_source_characters():
    class Tokenizer:
        def encode(self, text): return list(text)
    text = ("第一段。\n第二段包含42.8429%。" * 20)
    chunks = tr.chunks(text, Tokenizer(), limit=35)
    assert "".join(chunks) == text and all(len(x) <= 35 for x in chunks)


def test_chinese_results_localize_inline_english_labels_without_changing_ids():
    source = "分类结果 background 58.3333%，ROI X=145，source_background 保持不变。"
    result = tr.translate(None, "owner", source, "zh")
    assert "background 58" not in result["text"] and "source_background" in result["text"]
    assert tr.protected(result["text"]) == tr.protected(source)
    for target in ("zh", "en"):
        assert tr.translate(None, "owner", "教学-background.tiff", target)["text"] == "教学-background.tiff"


@pytest.fixture
def translation_db():
    engine = create_engine("sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        yield db
    engine.dispose()


def test_translations_are_persisted_per_owner_with_original_source(translation_db, monkeypatch):
    calls = []
    monkeypatch.setattr(tr, "available", lambda: True)
    def infer(text, target):
        calls.append(text)
        return "Research teaching case", {"engine": "unit-test-only"}
    monkeypatch.setattr(tr, "infer_text", infer)
    first = tr.translate(translation_db, "owner-a", "科研教学案例", "en")
    cached = tr.translate(translation_db, "owner-a", "科研教学案例", "en")
    other = tr.translate(translation_db, "owner-b", "科研教学案例", "en")
    assert cached["cached"] and cached["cache_id"] == first["cache_id"]
    assert other["cache_id"] != first["cache_id"] and len(calls) == 2
    rows = list(translation_db.scalars(select(TextTranslation)))
    assert len(rows) == 2 and all(row.source_text == "科研教学案例" for row in rows)


def test_invalid_translation_is_never_cached(translation_db, monkeypatch):
    monkeypatch.setattr(tr, "available", lambda: True)
    def invalid(*args): raise ValueError("model altered numeric value")
    monkeypatch.setattr(tr, "infer_text", invalid)
    with pytest.raises(AppError) as error:
        tr.translate(translation_db, "owner-a", "检测到215个细胞核", "en")
    assert error.value.code == "TRANSLATION_VALIDATION_FAILED"
    assert not list(translation_db.scalars(select(TextTranslation)))


def test_cached_history_does_not_wait_for_the_model_inference_lock(translation_db, monkeypatch):
    monkeypatch.setattr(tr, "available", lambda: True)
    monkeypatch.setattr(tr, "infer_text", lambda text, lang: ("Cached research notes", {"engine": "unit-test-only"}))
    first = tr.translate(translation_db, "owner-a", "研究记录正文", "en")
    class BusyModelLock:
        def __enter__(self): raise AssertionError("Cached report should not wait for model inference")
        def __exit__(self, *args): pass
    monkeypatch.setattr(tr, "LOCK", BusyModelLock())
    result = tr.translate(translation_db, "owner-a", "研究记录正文", "en")
    assert result["cached"] and result["cache_id"] == first["cache_id"]


def test_reviewed_evidence_phrases_preserve_literals_and_do_not_use_inference(monkeypatch):
    monkeypatch.setattr(tr, "available", lambda: False)
    assert tr.translate(None, "owner", " · CPU", "zh")["text"] == " · CPU"
    for chinese, english in tr.PHRASES.items():
        assert tr.protected(chinese) == tr.protected(english)
        result = tr.translate(None, "owner", chinese, "en")
        assert result["text"] == english and result["provenance"]["engine"] == "reviewed-phrase"
        assert tr.translate(None, "owner", english, "zh")["text"] == chinese


def test_translation_api_validates_parameters_and_isolates_browser_owners(translation_db, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.core.db import get_db
    from app.core.errors import install_error_handlers
    from app.routers import translations as routes
    sessions = sessionmaker(bind=translation_db.get_bind(), expire_on_commit=False)
    app = FastAPI(); app.include_router(routes.router, prefix="/api/v1"); install_error_handlers(app)
    def session():
        with sessions() as db: yield db
    app.dependency_overrides[get_db] = session
    monkeypatch.setattr(tr, "available", lambda: True)
    monkeypatch.setattr(tr, "infer_text", lambda text, lang: ("A translated research description", {"engine": "unit-test-only"}))
    first, other = TestClient(app), TestClient(app)
    body = {"language": "en", "texts": ["自定义研究说明"]}
    a = first.post("/api/v1/translations", json=body)
    b = other.post("/api/v1/translations", json=body)
    assert a.status_code == b.status_code == 200
    assert a.json()["items"][0]["cache_id"] != b.json()["items"][0]["cache_id"]
    cached = first.post("/api/v1/translations", json=body).json()["items"][0]
    assert cached["cached"] and cached["cache_id"] == a.json()["items"][0]["cache_id"]
    assert first.post("/api/v1/translations", json={"language": "fr", "texts": ["test"]}).status_code == 422
    assert first.post("/api/v1/translations", json={"language": "en", "texts": []}).status_code == 422


def test_report_localization_does_not_change_measurements_original_or_provenance(monkeypatch):
    data = {"title": "科研辅助分析报告", "narrative": "原始报告", "clinical_context": "教学资料", "disclaimer": "人工复核",
        "slide": {"name": "研究案例"}, "scope": {"type": "roi", "geometry": {"min_x": 145}}, "engine": "llm:test",
        "evidence": [], "measurements": [{"evidence_id": "E1", "label": "细胞核数量", "value": 215, "unit": "个"}],
        "provenance": {"request_sha256": "source-hash"}}
    before = deepcopy(data)
    monkeypatch.setattr(tr, "translate", lambda db, owner, text, target, **kwargs: {"text": "Translated " + text,
                       "provenance": {"engine": "unit-test-only", "machine_translation": True}})
    translated = tr.localize_report(None, "owner", data, "en")
    assert data == before and translated["measurements"][0]["value"] == 215
    assert translated["scope"] == data["scope"] and translated["provenance"] == data["provenance"]
    assert translated["translation"]["source_report_preserved"]


def test_report_recommendations_cannot_be_translated_as_completed_reviews():
    source = "对PathMNIST模型的组织分类结果进行人工复核，以确认图块分类的准确性。"
    with pytest.raises(ValueError, match="completed action"):
        tr.validate(source, "The PathMNIST tissue classification results were manually reviewed to confirm patch classification accuracy.", "en", "recommendation")
    tr.validate(source, "Review the PathMNIST tissue classification results manually to verify patch classification accuracy.", "en", "recommendation")
    tr.validate("已经对PathMNIST模型的组织分类结果进行人工复核。", "The PathMNIST tissue classification results were manually reviewed.", "en", "recommendation")
    with pytest.raises(ValueError, match="completed action"):
        tr.validate("Please review the nuclei count.", "已经复核了细胞核数量。", "zh", "recommendation")
    tr.validate("Please review the nuclei count.", "请复核细胞核数量。", "zh", "recommendation")


def test_report_domain_terms_reject_rectal_drawings_partitioning_and_reasoning():
    source = "结直肠组织分类，使用图块进行分割和推理。"
    with pytest.raises(ValueError, match="terminology"):
        tr.validate(source, "Rectal organizational classification uses drawings for partitioning and reasoning.", "en", "report")
    tr.validate(source, "Colorectal tissue classification uses patch segmentation and inference.", "en", "report")


def test_nuclei_count_accepts_correct_denominators_but_not_cell_counts():
    tr.validate("肿瘤性细胞核占50%。", "Neoplastic cell nuclei account for 50%.", "en", "report")
    with pytest.raises(ValueError, match="neoplastic nuclei"):
        tr.validate("肿瘤性细胞核占50%。", "Neoplastic cells account for 50%.", "en", "report")
    source = "肿瘤性细胞核占细胞核数量的50%，死亡细胞核占50%。"
    tr.validate(source, "50% of the nuclei are neoplastic nuclei and 50% are dead nuclei.", "en", "report")
    with pytest.raises(ValueError, match="nuclei count"):
        tr.validate(source, "50% of the cells are neoplastic nuclei and 50% are dead nuclei.", "en", "report")
    tr.validate("细胞核数量为825个", "The number of nuclei is 825.", "en", "report")
    with pytest.raises(ValueError, match="nuclei count"):
        tr.validate("细胞核数量为825个", "The number of cells is 825.", "en", "report")


def test_report_context_does_not_reuse_generic_translation_cache(translation_db, monkeypatch):
    calls = []
    monkeypatch.setattr(tr, "available", lambda: True)
    def infer(text, target, purpose=None):
        calls.append(purpose)
        return "Review the tissue classification results.", {"purpose": purpose}
    monkeypatch.setattr(tr, "infer_text", infer)
    source = "请复核组织分类结果"
    plain = tr.translate(translation_db, "owner", source, "en")
    contextual = tr.translate(translation_db, "owner", source, "en", purpose="recommendation")
    cached = tr.translate(translation_db, "owner", source, "en", purpose="recommendation")
    assert plain["cache_id"] != contextual["cache_id"] == cached["cache_id"]
    assert cached["cached"] and calls == [None, "recommendation"]
    assert all(row.source_text == source for row in translation_db.scalars(select(TextTranslation)))


def test_report_localization_routes_recommendations_with_their_original_modality(monkeypatch):
    calls = []
    def translated(db, owner, text, target, *, purpose=None):
        calls.append((text, purpose))
        return {"text": "Translated", "provenance": {"purpose": purpose}}
    monkeypatch.setattr(tr, "translate", translated)
    data = {"title": "科研报告", "narrative": "原文", "sections": {"summary": "分析摘要",
        "observations": [{"text": "观察文本", "evidence_id": "E1"}], "recommendations": ["建议复核"], "limitations": ["未知尺度"]},
        "evidence": [], "measurements": []}
    tr.localize_report(None, "owner", data, "en")
    assert ("建议复核", "recommendation") in calls
    assert ("观察文本", "report") in calls and ("未知尺度", "report") in calls
    assert data["sections"]["recommendations"] == ["建议复核"]


def test_real_translation_models_and_validated_local_retranslation():
    if not os.environ.get("LAMINA_TEST_TRANSLATION_MODELS"):
        pytest.skip("Opt in only with both pinned real translation models and local report model")
    pytest.importorskip("torch")
    samples = [("当前ROI中，肿瘤相关间质占42.8429%，共检测到215个细胞核。[E1]", "en", None),
               ("Public colorectal tissue region. Predicted inflammatory nuclei: 40 (4.8485%). [E2]", "zh", None),
               ("对PathMNIST模型的组织分类结果进行人工复核，以确认图块分类的准确性。", "en", "recommendation")]
    for source, language, purpose in samples:
        result, trace = tr.infer_text(source, language, purpose)
        tr.validate(source, result, language, purpose)
        assert trace["numeric_and_terminology_validation"] == "passed"
        assert source != result
