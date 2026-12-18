"""Read old scored evaluations without changing their stored evidence."""
from sqlalchemy import func, select
from app.models.lifecycle import EvaluationRun


COMPLETED = ("completed", "passed", "rejected")
LEGACY_LIMITS = frozenset({
    "accuracy", "macro_f1", "psnr", "max_mae", "typed_pixel_accuracy",
    "mean_iou", "mean_dice", "min_samples", "min_class_support", "max_regression",
})


def evaluation_state(state):
    return "completed" if state in COMPLETED else state


def latest_results(db, version_ids=None):
    """Same ordering for release, history and picker, even for same-second reruns."""
    r = EvaluationRun
    query = select(r.id, r.model_version_id, r.state)
    if version_ids is not None:
        if not version_ids:
            return {}
        query = query.where(r.model_version_id.in_(version_ids))
    rows = db.execute(query.order_by(func.coalesce(r.policy['request_sequence'].as_integer(), 0).desc(),
                                     r.created_at.desc(), r.id.desc()))
    latest = {}
    for eid, vid, state in rows:
        latest.setdefault(vid, dict(id=eid, state=evaluation_state(state)))
    return latest


def version_status(status, latest):
    if status == 'evaluation_failed' and latest and latest['state'] == 'completed':
        return 'evaluated'
    return status


def execution_options(policy):
    return {k: v for k, v in (policy or {}).items() if k not in LEGACY_LIMITS}


def report_values(result):
    values = dict(result or {})
    values.pop("gates", None)
    if "policy" in values:
        values["policy"] = execution_options(values["policy"])
    return values


def version_metrics(metrics):
    if not metrics or "independent_evaluation" not in metrics:
        return metrics
    return {**metrics, "independent_evaluation": report_values(metrics["independent_evaluation"])}
