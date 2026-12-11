"""Explicit, idempotent registration of the six verified open GDC demo slides."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import uuid

from sqlalchemy import select

from app.core.config import get_settings
from app.models.entities import DemoSlide, Membership, Project, Slide, User
from app.services.gdc_slide_io import CATALOG, GdcSlideReader, verify_catalog_metadata
from app.services import tiles

PROJECT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "lamina:gdc-public-demo-project:v1"))


def slide_id(file_id):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "https://api.gdc.cancer.gov/files/" + file_id))


def prepare_source(entry):
    verify_catalog_metadata(entry["file_id"])
    sid = slide_id(entry["file_id"])
    folder = get_settings().slides_path / sid
    folder.mkdir(parents=True, exist_ok=True)
    descriptor = folder / "source.gdc.json"
    expected = {"schema_version": 1, "provider": "NCI-GDC", "file_id": entry["file_id"]}
    if descriptor.exists():
        if json.loads(descriptor.read_text(encoding="utf-8")) != expected:
            raise ValueError("Existing slide descriptor differs; refusing to overwrite")
    else:
        descriptor.write_text(json.dumps(expected), encoding="utf-8")
    reader = GdcSlideReader(descriptor)
    thumbnail = tiles.slide_thumbnail(sid, str(descriptor))
    thumb_path = folder / "thumbnail.jpg"
    thumb_path.write_bytes(thumbnail)
    return sid, descriptor, reader.metadata(), thumb_path


def register(db, actor_id):
    actor = db.get(User, actor_id)
    if not actor or not actor.is_active or not actor.is_superuser:
        raise PermissionError("GDC demo registration requires an active administrator")
    # No database publication occurs until every real metadata/tile preflight succeeds.
    with ThreadPoolExecutor(max_workers=4) as pool:
        prepared = list(pool.map(prepare_source, CATALOG))
    project = db.get(Project, PROJECT_ID)
    if project is None:
        project = Project(id=PROJECT_ID, name="GDC公开病理原片", description="六张公开TCGA真实大幅WSI；官方瓦片按需读取，不附加未运行的分析结果。", is_demo=True)
        db.add(project)
        db.flush()
    membership = db.scalar(select(Membership).where(Membership.project_id == PROJECT_ID, Membership.user_id == actor_id))
    if membership is None:
        db.add(Membership(project_id=PROJECT_ID, user_id=actor_id, role="admin"))
    rows = []
    for index, (entry, prepared_row) in enumerate(zip(CATALOG, prepared)):
        sid, descriptor, meta, thumb_path = prepared_row
        slide = db.get(Slide, sid)
        if slide is None:
            slide = Slide(id=sid, project_id=PROJECT_ID, created_by=actor_id, name=entry["file_name"],
                tags=["public-research", "NCI-GDC", "TCGA-"+entry["cohort"], "streaming"], state="ready",
                format=meta.format, source_path=str(descriptor), source_sha256=None,
                width0=meta.width0, height0=meta.height0, level_count=len(meta.levels),
                levels_json=[level.as_dict() for level in meta.levels], tile_size=get_settings().dzi_tile_size,
                mpp_x=meta.mpp_x, mpp_y=meta.mpp_y, objective_power=meta.objective_power,
                thumbnail_path=str(thumb_path), is_demo=True)
            db.add(slide)
        elif slide.project_id != PROJECT_ID or slide.source_path != str(descriptor):
            raise ValueError("Existing slide identity differs; refusing to overwrite")
        else:
            if (slide.width0, slide.height0) != (meta.width0, meta.height0):
                raise ValueError("Existing slide dimensions differ; refusing to change calibration")
            for field in ("mpp_x", "mpp_y", "objective_power"):
                value = getattr(meta, field)
                if value is not None:
                    setattr(slide, field, value)
        demo = db.scalar(select(DemoSlide).where(DemoSlide.slide_id == sid))
        if demo is None:
            db.add(DemoSlide(slide_id=sid, title=entry["title"], organ_code=entry["cohort"],
                description="GDC公开原片，官方瓦片流式读取；可在分析页签框选ROI并运行模型。", order_index=10+index, visible=True))
        elif demo.description == "GDC公开原片，官方瓦片流式读取；无本项目预计算模型结果。":
            demo.description = "GDC公开原片，官方瓦片流式读取；可在分析页签框选ROI并运行模型。"
        rows.append({"slide_id": sid, "file_id": entry["file_id"], "width": meta.width0, "height": meta.height0})
    db.commit()
    return rows


if __name__ == "__main__":
    import argparse
    from app.core.db import SessionLocal
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--actor-id", required=True)
    args = parser.parse_args()
    with SessionLocal() as session:
        print(json.dumps({"project_id": PROJECT_ID, "slides": register(session, args.actor_id)}, ensure_ascii=False))
