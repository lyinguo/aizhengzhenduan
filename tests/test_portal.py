from types import SimpleNamespace

from sqlalchemy import create_engine, select
from sqlalchemy.pool import StaticPool
from sqlalchemy.orm import Session

from app.core.db import Base
from app.models.entities import PortalSection, PortalStat, PortalStep, ShowcaseModel
from app.services.portal import portal_payload


def test_portal_capability_count_and_generic_menu_preserve_cms_and_saved_model_identity(monkeypatch):
    from app.core import config
    from app.services.analysis import virtual_stain, lung, shg, fine_tissue
    for module in (virtual_stain, lung, shg, fine_tissue):
        monkeypatch.setattr(module, "available", lambda: False)
    monkeypatch.setattr(config, "get_settings", lambda: SimpleNamespace(research_models_enabled=True, hovernext_base_url="http://private-model"))
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        menu = ShowcaseModel(key="nuclei", title="细胞核分割与分型", kind="nuclei_segmentation")
        count = PortalStat(label="可体验模型", value="5")
        section = PortalSection(key="models", title="同一切片，五重洞察")
        custom = PortalStep(step_no="01", title="自定义操作", description="保留研究者的自定义说明")
        db.add_all([menu, count, section, custom]); db.commit()
        result = portal_payload(db)
        assert result["stats"][0]["value"] == "5"
        assert next(model for model in result["showcase_models"] if model["kind"] == "nuclei_segmentation")["title"] == "细胞核分割与分型"
        assert result["sections"][0]["title"] == "同一切片，五重洞察"
        assert result["steps"][0]["description"] == custom.description
        db.refresh(count); db.refresh(section)
        assert count.value == "5" and section.title == "同一切片，五重洞察"


def test_five_primary_perspectives_keep_real_stains_auxiliary_jobs_and_cms_keys(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.core.db import get_db
    from app.routers.portal import router
    from app.services.analysis import virtual_stain, lung, shg, fine_tissue
    for module in (virtual_stain, lung, shg, fine_tissue):
        monkeypatch.setattr(module, "available", lambda: True)
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add_all([ShowcaseModel(key="legacy-shg", title="虚拟 SHG 成像", kind="virtual_shg"),
                    ShowcaseModel(key="legacy-her2", title="HER2 虚拟染色", kind="virtual_her2"),
                    ShowcaseModel(key="tissue", title="组织前景估计", kind="tissue_mask"),
                    ShowcaseModel(key="similar", title="相似图块检索", kind="similar_patches")])
        db.commit()
        app = FastAPI(); app.include_router(router, prefix="/api/v1")
        app.dependency_overrides[get_db] = lambda: db
        with TestClient(app) as client:
            response = client.get("/api/v1/portal")
        assert response.status_code == 200
        data = response.json()
        assert [m["kind"] for m in data["showcase_models"]] == ["tissue_semantic", "virtual_shg", "nuclei_segmentation", "virtual_her2", "tumor_heatmap"]
        assert data["showcase_models"][1]["key"] == "legacy-shg"
        assert data["showcase_models"][3]["key"] == "legacy-her2"
        assert data["showcase_models"][1]["model_available"] is True
        assert data["showcase_models"][3]["model_available"] is True
        assert {m["kind"] for m in data["analysis_models"]} == {"tissue_semantic", "virtual_shg", "nuclei_segmentation", "virtual_her2", "tumor_heatmap", "tissue_mask", "similar_patches", "lung_segmentation", "fine_tissue"}
        assert len(list(db.scalars(select(ShowcaseModel)))) == 4
