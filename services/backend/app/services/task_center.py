"""Page over accessible task IDs first. Never load results, logs or dataset manifests."""
from sqlalchemy import and_, case, exists, func, literal, or_, select, union_all
from sqlalchemy.orm import load_only

from app.models.entities import (
    Dataset, Job, Membership, ModelVersion, Project, ShowcaseModel, Slide, TrainingRun, utcnow,
)
from app.models.lifecycle import DatasetRevision, EvaluationRun, ModelProfile
from app.services.evaluation_results import COMPLETED, evaluation_state
from app.services.job_cancellation import LEASE_GRACE
from app.services.model_editions import run_identities, version_identities


ACTIVE = ('running', 'pending_queue', 'queued', 'waiting_resources', 'cancel_requested')
STATES = {'active': ACTIVE, 'completed': ('succeeded', *COMPLETED), 'failed': ('failed',),
          'paused': ('paused',), 'canceled': ('canceled',)}


def _index(user, search, project, job_id):
    def columns(group, cls):
        return (literal(group).label('category'), cls.id.label('id'),
                cls.state.label('state'), cls.created_at.label('created'))
    def matches(*fields):
        return or_(*(field.icontains(search, autoescape=True) for field in fields))

    slides = select(*columns('slide', Job)).join(Project, Project.id == Job.project_id)
    if not user.is_superuser:
        slides = slides.where(exists(select(Membership.id).where(
            Membership.project_id == Job.project_id, Membership.user_id == user.id)))
    if search:
        slides = slides.outerjoin(Slide, and_(Slide.id == Job.slide_id, Slide.project_id == Job.project_id))
        slides = slides.where(matches(Slide.name, Project.name, Job.id))
    if project:
        slides = slides.where(Job.project_id == project)
    if job_id:
        slides = slides.where(Job.id == job_id)
    if not user.is_superuser or project or job_id:
        return slides.subquery()

    training = select(*columns('training', TrainingRun))
    evaluation = select(*columns('evaluation', EvaluationRun))
    if search:
        training = training.outerjoin(Dataset, Dataset.id == TrainingRun.dataset_id).where(
            matches(TrainingRun.name, Dataset.name, TrainingRun.config_json['dataset_name'].as_string(), TrainingRun.id))
        evaluation = (evaluation.outerjoin(ModelVersion, ModelVersion.id == EvaluationRun.model_version_id)
                      .outerjoin(TrainingRun, TrainingRun.id == ModelVersion.training_run_id)
                      .outerjoin(DatasetRevision, DatasetRevision.id == EvaluationRun.dataset_revision_id)
                      .outerjoin(Dataset, Dataset.id == DatasetRevision.dataset_id)
                      .where(matches(TrainingRun.name, Dataset.name, EvaluationRun.id)))
    return union_all(slides, training, evaluation).subquery()


def _slides(db, user, ids):
    from app.routers.notifications import payload, timestamp
    from app.routers.jobs import _can_manage, _uses_retired_overview
    models = dict(db.execute(select(ShowcaseModel.kind, ShowcaseModel.key)
                             .where(ShowcaseModel.visible.is_(True))).all())
    rows = (select(Job, Slide.name, Slide.tags, Project.name, Membership.role)
            .join(Project, Project.id == Job.project_id)
            .outerjoin(Slide, and_(Slide.id == Job.slide_id, Slide.project_id == Job.project_id))
            .outerjoin(Membership, and_(Membership.project_id == Job.project_id, Membership.user_id == user.id))
            .where(Job.id.in_(ids))
            .options(load_only(Job.id, Job.project_id, Job.slide_id, Job.kind, Job.state, Job.phase,
                Job.attempt, Job.done_units, Job.total_units, Job.input_json, Job.requested_device,
                Job.actual_device_json, Job.error_message, Job.error_code, Job.created_at, Job.started_at,
                Job.finished_at, Job.model_version_id, Job.created_by, Job.lease_until)))
    jobs = db.execute(rows).all()
    identities = version_identities(db, (job.model_version_id for job, *_ in jobs))
    for job, name, tags, project, role in jobs:
        if not user.is_superuser and not role:
            continue
        expired = bool(job.state in ('running','cancel_requested') and job.lease_until
                       and job.lease_until + LEASE_GRACE <= utcnow())
        manage = _can_manage(job, 'admin' if user.is_superuser else role, user)
        yield {**payload(job, None, models), 'category':'slide', 'title':name, 'tags':tags or [],
               'subtitle':project, 'phase':job.phase, 'started_at':timestamp(job.started_at),
               'actual_device':job.actual_device_json, 'lease_expired':expired,
               'model_identity':identities.get(job.model_version_id), 'model_version_id':job.model_version_id,
               'can_manage':manage, 'can_retry':manage and job.state in ('failed','canceled') and not _uses_retired_overview(job)}


def _training(db, ids):
    from app.routers.notifications import timestamp
    r = TrainingRun
    rows = db.execute(select(r, Dataset.name).outerjoin(Dataset, Dataset.id == r.dataset_id)
        .options(load_only(r.id, r.name, r.config_json, r.epoch, r.total_epochs, r.state, r.phase,
                           r.progress, r.error_message, r.created_at, r.started_at, r.finished_at))
        .where(r.id.in_(ids))).all()
    identities = run_identities(db, [row for row, _ in rows])
    for row, dataset in rows:
        cfg = row.config_json or {}
        identity = identities[row.id]
        yield dict(category='training', id=row.id, title=row.name, kind=identity['kind'],
                   subtitle=cfg.get('dataset_name') or dataset, dataset_version=cfg.get('dataset_version'),
                   model_identity={'number':identity['number']}, requested_device=cfg.get('device'),
                   state=row.state, phase=row.phase, progress=row.progress, error_message=row.error_message,
                   done_units=row.epoch, total_units=row.total_epochs, created_at=timestamp(row.created_at),
                   started_at=timestamp(row.started_at), finished_at=timestamp(row.finished_at))


def _evaluations(db, ids):
    from app.routers.notifications import timestamp
    e = EvaluationRun
    rows = db.execute(select(e.id, e.model_version_id, e.state, e.error, e.created_at, e.finished_at,
                             Dataset.name, DatasetRevision.version, DatasetRevision.kind, ModelProfile.kind,
                             TrainingRun.name, e.policy['device'].as_string(), e.result['progress'])
        .outerjoin(DatasetRevision, DatasetRevision.id == e.dataset_revision_id)
        .outerjoin(Dataset, Dataset.id == DatasetRevision.dataset_id)
        .outerjoin(ModelVersion, ModelVersion.id == e.model_version_id)
        .outerjoin(ModelProfile, ModelProfile.model_id == ModelVersion.model_id)
        .outerjoin(TrainingRun, TrainingRun.id == ModelVersion.training_run_id)
        .where(e.id.in_(ids))).all()
    identities = version_identities(db, (row[1] for row in rows))
    for eid, vid, state, error, created, finished, dataset, version, kind, fallback, name, device, progress in rows:
        identity = identities.get(vid) or {}
        progress = progress or {}
        total = (progress.get('test_samples') or 0) * (2 if progress.get('compare') else 1)
        done = progress.get('current',0) + progress.get('baseline',0)
        yield dict(category='evaluation', id=eid, title=name, kind=kind or fallback,
                   requested_device=device, phase=progress.get('phase'), total_units=total, done_units=done,
                   subtitle=dataset, dataset_version=version, model_identity={'number':identity.get('number')},
                   state=evaluation_state(state), error_message=error, created_at=timestamp(created), finished_at=timestamp(finished))


def page(db, user, category, state, search, project, job_id, limit, offset):
    index = _index(user, search.strip(), project, job_id)
    c = index.c
    base = select(c.category, c.id, c.state, c.created)
    if state:
        base = base.where(c.state.in_(STATES[state]))
    counts = dict(db.execute(base.with_only_columns(c.category, func.count()).group_by(c.category)).all())
    if category:
        base = base.where(c.category == category)
    priority = case((c.state.in_(('running','cancel_requested')), 0), (c.state.in_(ACTIVE), 1), else_=2)
    keys = db.execute(base.order_by(priority, c.created.desc(), c.category, c.id.desc())
                      .limit(limit).offset(offset)).all()
    result = {}
    for group, read in [('slide', lambda ids: _slides(db,user,ids)),
                        ('training', lambda ids: _training(db,ids)),
                        ('evaluation', lambda ids: _evaluations(db,ids))]:
        ids = [row.id for row in keys if row.category == group]
        if ids:
            result.update({(group, item['id']):item for item in read(ids)})
    items = [result[(row.category,row.id)] for row in keys if (row.category,row.id) in result]
    return {'items':items, 'counts':counts, 'total':counts.get(category,0) if category else sum(counts.values())}
