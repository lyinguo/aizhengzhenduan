"""Five presentation entries backed by portal bindings and saved demo jobs."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.entities import DemoSlide, Deployment, Job, ModelVersion, SiteSetting, Slide
from app.services.model_releases import public_bindings
from app.services.model_editions import version_identities
from app.services.portal import PRIMARY_MODELS
from app.services.portal_demo import job_filter


def _status(current, checked):
    if not current:
        return "not_loaded"
    if current.get("state") == "published":
        return "published"
    if current.get("verification") == "service-identity":
        return "online"
    if checked:
        health = checked.health_json or {}
        checks = health.get("checks") or {}
        if checked.state == "error" or health.get("healthy") is False:
            return "error"
        if (checked.state == "healthy" and health.get("version_id") == current["model_version_id"]
                and checks.get("load") and checks.get("inference")):
            return "load_verified"
    return "on_demand"


def model_cards(db: Session, *, public=True) -> dict:
    kinds = [model["kind"] for model in PRIMARY_MODELS]
    bindings = {item["kind"]: item["current"] for item in public_bindings(db, "portal_demo")["items"]}
    current_ids = {item["model_version_id"] for item in bindings.values() if item}
    model_ids = dict(db.execute(select(ModelVersion.id, ModelVersion.model_id)
                                 .where(ModelVersion.id.in_(current_ids))).all())
    names = version_identities(db, current_ids, public=public)
    checked = {}
    for dep in db.scalars(select(Deployment).where(
        Deployment.model_version_id.in_(current_ids), Deployment.device == "cpu",
        Deployment.state.in_(["healthy", "error"]),
    ).order_by(Deployment.last_health_at.desc())):
        checked.setdefault(dep.model_version_id, dep)

    # Never infer indications from slide organs. Only use the CMS entry for
    # this exact version, so publishing a replacement cannot inherit a claim.
    setting = db.get(SiteSetting, "model_indications")
    indications = setting.value_json if setting and isinstance(setting.value_json, dict) else {}
    examples = {}
    query = (
        select(Job.kind, Job.id, Job.slide_id, Job.model_version_id, DemoSlide.title, Slide.name)
        .join(DemoSlide, DemoSlide.slide_id == Job.slide_id)
        .join(Slide, Slide.id == Job.slide_id)
        .where(DemoSlide.visible.is_(True), Slide.state == "ready",
               Job.project_id == Slide.project_id, job_filter(db), Job.kind.in_(kinds))
    )
    for row in db.execute(query):
        version = (bindings.get(row.kind) or {}).get("model_version_id")
        examples[row.kind] = [{"slide_id": row.slide_id, "job_id": row.id, "title": row.title or row.name,
                               "current": bool(version and version == row.model_version_id)}]

    cards = []
    for kind in kinds:
        current = bindings.get(kind) or {}
        version = current.get("model_version_id")
        confirmed = indications.get(kind)
        indication = confirmed.get(version) if version and isinstance(confirmed, dict) else None
        cards.append({
            **names.get(version, {}),
            "kind": kind, "release_id": current.get("release_id"), "model_name": current.get("model_name"), "model_id": model_ids.get(version),
            "version": current.get("version"), "status": _status(current, checked.get(version)),
            "indication": indication.strip() if isinstance(indication, str) else None,
            "examples": examples.get(kind, []),
        })
    return {"items": cards}
