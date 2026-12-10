from types import SimpleNamespace

from sqlalchemy import create_engine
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
        assert result["stats"][0]["value"] == "1"
        assert result["showcase_models"][0]["title"] == "细胞核分割与分型"
        assert result["sections"][0]["title"] == "同一切片，多模型洞察"
        assert result["steps"][0]["description"] == custom.description
        db.refresh(count); db.refresh(section)
        assert count.value == "5" and section.title == "同一切片，五重洞察"
