"""Stable model history. Keep runtime version strings and immutable checkpoints intact."""
import re
import unicodedata
from sqlalchemy import select, update
from sqlalchemy.orm import defer

from app.core.errors import AppError
from app.models.entities import MLModel, ModelVersion, TrainingRun, Dataset
from app.models.lifecycle import ModelEdition, ModelProfile, DatasetRevision, LocalPreset, EvaluationRun


def ordinal(value):
    match = re.fullmatch(r"[vV]([1-9][0-9]{0,8})", value)
    return int(match[1]) if match else None


def locked_history(db, model_id):
    # MySQL uses current reads under REPEATABLE READ. SQLite ignores FOR UPDATE,
    # so acquire the write lock before reading its sequence.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(MLModel).where(MLModel.id == model_id).values(name=MLModel.name))
    model = db.scalar(select(MLModel.id).where(MLModel.id == model_id).with_for_update())
    if not model:
        raise AppError("NOT_FOUND", "模型不存在", 404)
    entries = list(db.scalars(select(ModelEdition).where(
        ModelEdition.model_id == model_id).with_for_update()))
    known = {e.version_id for e in entries if e.version_id}
    by_run = {e.run_id: e for e in entries if e.run_id}
    versions = db.scalars(select(ModelVersion).where(ModelVersion.model_id == model_id)
                          .order_by(ModelVersion.created_at, ModelVersion.id).with_for_update())
    missing = [v for v in versions if v.id not in known]
    if missing:
        local = set(db.scalars(select(LocalPreset.version_id)))
        # Preserve explicit V numbers first, then index the installed original and older artifacts.
        # Some databases save several versions with the same timestamp. In
        # that case order the pretrained base before runs, not by random UUID.
        missing.sort(key=lambda v: (ordinal(v.version) is None, v.id not in local,
                                    v.created_at, v.source != 'pretrained', v.id))
        used = {e.ordinal for e in entries} | {ordinal(v.version) for v in missing}
        claimed = {e.ordinal for e in entries}
        next_id = 1
        for version in missing:
            item = by_run.get(version.training_run_id)
            if item and not item.version_id:
                item.version_id = version.id
                continue
            number = ordinal(version.version)
            if number is None or number in claimed:
                while next_id in used:
                    next_id += 1
                number = next_id
            used.add(number)
            claimed.add(number)
            item = ModelEdition(model_id=model_id, ordinal=number, version_id=version.id,
                                run_id=None if item else version.training_run_id,
                                created_at=version.created_at)
            entries.append(item)
            db.add(item)
            if item.run_id:
                by_run[item.run_id] = item
        db.flush()
    return entries


def index_existing(db):
    missing = select(ModelVersion.model_id).outerjoin(
        ModelEdition, ModelEdition.version_id == ModelVersion.id
    ).where(ModelEdition.id.is_(None)).distinct().order_by(ModelVersion.model_id)
    for model_id in list(db.scalars(missing)):
        locked_history(db, model_id)


def reserve(db, run):
    entries = locked_history(db, run.model_id)
    item = next((e for e in entries if e.run_id == run.id), None)
    if not item:
        item = ModelEdition(model_id=run.model_id, run_id=run.id,
                            ordinal=max((e.ordinal for e in entries), default=0)+1,
                            created_at=run.created_at)
        db.add(item)
        db.flush()
    if item.version_id:
        raise AppError("VERSION_FINALIZED", "任务已产生模型版本，不能覆盖", 409)
    run.config_json = {**(run.config_json or {}), "version_number": item.number}
    return item


def for_completion(db, run):
    item = db.scalar(select(ModelEdition).where(ModelEdition.run_id == run.id).with_for_update())
    if not item:
        return reserve(db, run)
    if item.version_id or item.model_id != run.model_id or run.model_version_id:
        raise AppError("VERSION_FINALIZED", "任务已产生模型版本或模型不一致", 409)
    return item


def normalize_tags(values):
    result = []
    seen = set()
    for tag in values:
        value = unicodedata.normalize("NFKC", tag).strip()
        if not 1 <= len(value) <= 40 or not any(ch.isalnum() for ch in value) or any(
            unicodedata.category(ch).startswith("C") or ch in ",、;<>|" for ch in value
        ):
            raise AppError("INVALID_DISEASE_TAG", "每个疾病标签应为 1 至 40 字，请拆分多个标签并移除特殊字符", 422)
        if value.casefold() not in seen:
            result.append(value)
            seen.add(value.casefold())
    return result


def set_tags(db, version_id, values, expected):
    version = db.get(ModelVersion, version_id)
    if not version:
        raise AppError("NOT_FOUND", "模型版本不存在", 404)
    if version.source != "trained" or not version.training_run_id or (version.params_json or {}).get("runtime"):
        raise AppError("NOT_TRAINED", "仅训练产生的独立版本可编辑疾病标签", 409)
    tags = normalize_tags(values)
    result = db.execute(update(ModelEdition).where(
        ModelEdition.version_id == version_id, ModelEdition.tag_revision == expected
    ).values(disease_tags=tags, tag_revision=expected+1).execution_options(synchronize_session=False))
    if result.rowcount != 1:
        raise AppError("STALE_TAGS", "版本标签已变化，请刷新后重新编辑", 409)
    db.expire_all()
    return tags


# Display aliases are derived from the full registry, not the filtered list of
# versions. A new run or a renamed task must never change a model's position.
_BUILT_INS = {
    "tissue-classifier", "pathmnist-resnet18", "virtual-shg", "virtual-her2",
    "hovernext-lizard-mitosis", "lung-resnet18-unet",
}


def model_families(db):
    query = (select(MLModel.id, MLModel.key, ModelProfile.kind)
             .join(ModelProfile, ModelProfile.model_id == MLModel.id)
             .order_by(MLModel.created_at, MLModel.id))
    counters, families = {}, {}
    for model_id, key, kind in db.execute(query):
        role = "preset" if key in _BUILT_INS else "custom" if key.startswith("custom-") else "alternative"
        counters[kind, role] = counters.get((kind, role), 0) + 1
        families[model_id] = {"role": role, "index": counters[kind, role]}
    return families


def version_identities(db, version_ids, *, public=False):
    """Batch-read presentation metadata only. Never index or renumber during polling."""
    ids = {vid for vid in version_ids if vid}
    if not ids:
        return {}
    query = (select(ModelVersion.id, ModelEdition.ordinal, ModelVersion.version,
                    TrainingRun.name, ModelVersion.source, ModelVersion.params_json['runtime'],
                    select(LocalPreset.kind).where(LocalPreset.version_id == ModelVersion.id).exists())
             .outerjoin(ModelEdition, ModelEdition.version_id == ModelVersion.id)
             .outerjoin(TrainingRun, TrainingRun.id == ModelVersion.training_run_id)
             .where(ModelVersion.id.in_(ids)))
    result = {}
    for vid, seq, original, name, source, runtime, local in db.execute(query):
        number = seq or ordinal(original)
        # Installed checkpoints can be recorded as trained (e.g. the seed classifier).
        preset = bool(local or source == "pretrained" or runtime)
        result[vid] = {"number": f"V{number}" if number else None, "preset": preset}
        if not public and not preset and name:
            result[vid]["training_name"] = name
    return result


def run_identities(db, runs):
    """Older runs predate task_kind and version_number in the training config."""
    if not runs:
        return {}
    query = (select(TrainingRun.id, ModelEdition.ordinal, ModelProfile.kind)
             .outerjoin(ModelEdition, ModelEdition.run_id == TrainingRun.id)
             .outerjoin(ModelProfile, ModelProfile.model_id == TrainingRun.model_id)
             .where(TrainingRun.id.in_([run.id for run in runs])))
    indexed = {rid: (seq, kind) for rid, seq, kind in db.execute(query)}
    bases = version_identities(db, ((r.config_json or {}).get("base_version_id") for r in runs))
    result = {}
    for run in runs:
        config = run.config_json or {}
        seq, kind = indexed.get(run.id, (None, None))
        result[run.id] = {"number": f"V{seq}" if seq else config.get("version_number"),
                          "kind": config.get("task_kind") or config.get("lifecycle_kind") or kind,
                          "base_identity": bases.get(config.get("base_version_id")),
                          "training_name": run.name}
    return result


def history(db, *, compact=False, edition_id=None):
    families = model_families(db)
    # Avoid loading dataset manifests, image data and unbounded logs into the list.
    # One checkpoint can serve more than one card. Keep the exact version bindings.
    presets = {}
    for preset in db.scalars(select(LocalPreset).order_by(LocalPreset.kind)):
        presets.setdefault(preset.version_id, {})[preset.kind] = preset
    names = dict(db.execute(select(Dataset.id, Dataset.name)).all())
    revisions = dict(db.execute(select(DatasetRevision.id, DatasetRevision.version)).all())
    latest = {}
    for vid, eid, state in db.execute(select(EvaluationRun.model_version_id, EvaluationRun.id,
            EvaluationRun.state).order_by(EvaluationRun.created_at, EvaluationRun.id)):
        latest[vid] = {"id":eid, "state":state}
    query = (select(ModelEdition, MLModel.name, ModelProfile.kind, ModelVersion, TrainingRun)
             .join(MLModel, MLModel.id == ModelEdition.model_id)
             .outerjoin(ModelProfile, ModelProfile.model_id == MLModel.id)
             .outerjoin(ModelVersion, ModelVersion.id == ModelEdition.version_id)
             .outerjoin(TrainingRun, TrainingRun.id == ModelEdition.run_id)
             .order_by(MLModel.name, ModelEdition.model_id, ModelEdition.ordinal.desc()))
    if edition_id:
        query = query.where(ModelEdition.id == edition_id)
    rows = []
    for item, name, kind, version, run in db.execute(query.options(defer(TrainingRun.logs), defer(TrainingRun.history_json))):
        params = (version.params_json or {}) if version else {}
        config = (run.config_json if run else None) or params.get("train_config") or {}
        dataset = version.dataset_id if version else run.dataset_id if run else None
        revision = params.get("dataset_revision_id") or config.get("dataset_revision_id")
        metrics = (version.metrics_json or {}) if version else (run.metrics_json or {}) if run else {}
        if compact:
            report = metrics.get('independent_evaluation') or {}
            scores = report.get('metrics') or metrics.get('validation') or metrics
            summary = {k:v for k,v in scores.items() if isinstance(v,(float,int))}
            metrics = ({'independent_evaluation':{'metrics':summary}} if report.get('metrics')
                       else {'validation':summary} if metrics.get('validation') else summary)
        bindings = presets.get(item.version_id, {})
        task_kind = params.get("lifecycle_kind") or config.get("task_kind") or kind
        local = bindings.get(task_kind) or next(iter(bindings.values()), None)
        path = version.weights_path if version else None
        digest = version.weights_sha256 if version else None
        if local:
            from app.services.local_presets import WEIGHT
            path = path or local.directory + "/" + WEIGHT
            digest = digest or local.evidence.get("weights_sha256")
        rows.append({
            "id":item.id, "model_id":item.model_id, "model_name":name,
            "kind":task_kind, "preset_kinds":list(bindings), "family": families.get(item.model_id),
            "number":item.number, "version_id":item.version_id, "original":version.version if version else None,
            "preset":bool(local or (version and (version.source=="pretrained" or params.get("runtime")))),
            "status":version.status if version else run.state if run else "deleted",
            "created_at":(version.created_at if version else item.created_at).isoformat()+"Z",
            "run_id":item.run_id, "task":run.name if run else None, "progress":run.progress if run else None,
            "error":run.error_message if run else None, "dataset_id":dataset,
            "dataset_name":config.get("dataset_name") or names.get(dataset),
            "dataset_version":config.get("dataset_version") or revisions.get(revision),
            "revision_id":revision, "config":config, "base_version_id":params.get("base_version_id"),
            "weights_path":path, "weights_sha256":digest, "metrics":metrics,
            "evaluation":latest.get(item.version_id), "disease_tags":item.disease_tags,
            "tag_revision":item.tag_revision,
            "taggable":bool(version and version.source=="trained" and version.training_run_id and not params.get("runtime")),
        })
    return rows
