"""Notifications survive browser sessions and follow queue state and project access."""
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.db import Base, get_db
from app.core.deps import get_current_user
from app.core.errors import install_error_handlers
from app.models.entities import Job, JobAttempt, JobNotificationRead, Membership, Project, ShowcaseModel, Slide, User, Worker, utcnow
from app.routers import notifications


@pytest.fixture
def context():
    engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        owner = User(username='owner', password_hash='unused')
        other = User(username='other', password_hash='unused', is_superuser=True)
        project = Project(name='notification engineering')
        db.add_all([owner, other, project]); db.flush()
        membership = Membership(user_id=owner.id, project_id=project.id, role='researcher')
        slide = Slide(project_id=project.id, name='engineering source', state='ready')
        model = ShowcaseModel(key='semantic', kind='tissue_semantic', title='组织语义分割')
        db.add_all([membership, slide, model]); db.flush()
        now = utcnow()
        def job(state, user=owner, finished=now):
            row = Job(project_id=project.id, slide_id=slide.id, created_by=user.id, kind='tissue_semantic',
                state=state, finished_at=finished if state in notifications.TERMINAL else None,
                error_code='GDC_UNAVAILABLE' if state == 'failed' else None,
                error_message='真实读图错误' if state == 'failed' else None,
                input_json={'params': {'model_environment': 'portal_demo'}})
            db.add(row); db.flush(); return row
        running, success, failed, canceled, foreign = job('running'), job('succeeded'), job('failed'), job('canceled'), job('succeeded', other)
        db.commit()
        app = FastAPI(); app.include_router(notifications.router); install_error_handlers(app)
        actor = {'user': owner}
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: actor['user']
        with TestClient(app) as client:
            yield SimpleNamespace(**locals())
    engine.dispose()


@pytest.mark.parametrize("kind", ["virtual_shg", "virtual_her2", "nuclei_segmentation", "tissue_semantic", "tumor_heatmap"])
def test_direct_progress_agrees_in_viewer_and_notifications(context, kind):
    from app.services.jobview import job_brief
    job = context.running
    job.kind = kind
    params = {"shg_direct": True} if kind == "virtual_shg" else {"partition_mode": "direct-input-v1"}
    job.input_json = {"streaming_plan": {"chunks": 30}, "params": dict(params, partition_count=8)}
    for phase,done,total,expected in [("decode",0,0,0), ("compute",3,8,3), ("assemble",2,30,8), ("pyramid",3,592,8)]:
        job.phase,job.done_units,job.total_units = phase,done,total
        context.db.commit()
        item = context.client.get("/notifications/jobs").json()["active"][0]
        for view in (job_brief(job),item):
            assert (view["done_units"], view["total_units"], view["progress_unit"]) == (expected,8,"partition")


@pytest.mark.parametrize("kind", ["virtual_her2", "virtual_shg"])
def test_whole_stain_progress_matches_viewer_and_inbox(context, kind):
    from app.services.jobview import job_brief
    c, job = context, context.running
    job.kind, job.phase = kind, "compute"
    job.input_json = {"streaming_plan": {"chunks": 30}, "params": {}}
    job.done_units, job.total_units = 12500, 30000
    c.db.commit()
    def active():
        return c.client.get("/notifications/jobs").json()["active"][0]

    for view in (job_brief(job), active()):
        assert (view["done_units"], view["total_units"], view["progress_unit"]) == (12, 30, "partition")
        assert view["progress_percent"] == 41
    assert job.total_units == 30000
    job.input_json = {"streaming_plan": {"chunks": 30}, "params": {"partition_count": 8}}
    assert job_brief(job)["progress_unit"] == "batch"
    job.input_json = {"streaming_plan": {"chunks": 30, "mode": "overview-v1"}, "params": {"partition_count": 30}}
    job.done_units, job.total_units = 4, 30
    assert job_brief(job)["done_units"] == 4
    job.input_json = {"streaming_plan": {"chunks": 30}}
    job.phase, job.done_units, job.total_units = "pyramid", 127, 592
    c.db.commit()
    for view in (job_brief(job), active()):
        assert (view["done_units"], view["total_units"], view["progress_unit"]) == (30, 30, "partition")
        assert view["progress_percent"] == 21
    assert job.total_units == 592
    job.state, job.phase, job.done_units = "succeeded", None, 592
    assert (job_brief(job)["done_units"], job_brief(job)["total_units"]) == (30, 30)


@pytest.mark.parametrize("kind,step", [("virtual_her2", 1024), ("virtual_shg", 2032), ("lung_segmentation", 2032)])
def test_custom_grid_progress_counts_only_fully_processed_regions(context, kind, step):
    from app.services.analysis.partition_grid import regions, unit
    from app.services.jobview import job_brief
    c, job = context, context.running
    job.kind, job.phase = kind, "compute"
    cols, rows = 6, 5
    width, height = cols * step - 143, rows * step - 617
    plan = dict(chunks=30, width=width, height=height, chunk_size=step)
    for count in (1, 8, 37):
        job.input_json = {"streaming_plan": plan, "params": {"partition_count": count}}
        boxes = list(regions(width, height, unit(kind, step), count))
        for n in range(31):
            job.done_units, job.total_units = n, 30
            pending = [(x*step, y*step) for y in range(rows) for x in range(cols) if y*cols+x >= n]
            expected = sum(not any(x < r and y < b and x+step > l and y+step > t for x,y in pending)
                           for l,t,r,b in boxes)
            view = job_brief(job)
            assert (view["done_units"], view["total_units"]) == (expected, count)
    for job.phase in ("assemble", "pyramid"):
        job.done_units, job.total_units = 1, 4
        view = job_brief(job)
        assert (view["done_units"], view["total_units"], view["progress_percent"]) == (37, 37, 25)
    job.phase, job.state = None, "failed"
    assert job_brief(job)["total_units"] == 0


def test_inbox_estimates_only_running_attempt_and_reports_real_device(context, monkeypatch):
    c = context
    now = utcnow()
    monkeypatch.setattr(notifications, "utcnow", lambda: now)
    job = c.running
    job.created_at = now - timedelta(days=1)
    job.attempt = 2
    job.phase = "compute"
    job.started_at = now - timedelta(seconds=120)
    job.done_units, job.total_units = 20, 100
    for number, device in [(1, "cpu"), (2, "cuda")]:
        c.db.add(JobAttempt(job_id=job.id, attempt=number, device_json={"type": device}))
    c.db.commit()

    def active():
        response = c.client.get("/notifications/jobs").json()
        assert len(response["active"]) == 1
        assert all("remaining_seconds" not in row for row in response["items"])
        return response["active"][0]

    assert active()["actual_device"] == "cuda"
    assert active()["remaining_seconds"] == 480
    job.done_units = 50
    c.db.commit()
    assert active()["remaining_seconds"] == 120
    for state in ["waiting_resources", "queued", "cancel_requested"]:
        job.state = state
        c.db.commit()
        assert active()["remaining_seconds"] is None


@pytest.mark.parametrize("phase,elapsed,done,total", [
    ("compute", 0, 1, 10), ("compute", 60, 0, 100), ("compute", 60, 1, 0),
    ("compute", 60, 10, 10), ("assemble", 3600, 10, 30), ("pyramid", 3600, 10, 30),
])
def test_no_eta_for_incomplete_samples_or_changed_units(phase, elapsed, done, total):
    now = utcnow()
    job = Job(state="running", phase=phase, started_at=now - timedelta(seconds=elapsed),
              done_units=done, total_units=total)
    assert notifications.remaining_seconds(job, now) is None


@pytest.mark.parametrize("code,message,explanation", [
    ("GPU 细胞核分块失败 timed out", "GPU 细胞核分块失败 timed out", "等待 GPU 分块响应超时"),
    ("NUCLEI_GPU_TIMEOUT", "NUCLEI_GPU_TIMEOUT:连续两次超时", "连续两次超时"),
    ("INTERNAL_ERROR", "INTERNAL_ERROR:GDC公开切片服务暂不可用，请重试", "无法从 GDC 读取公开切片"),
])
def test_known_analysis_failures_keep_history_and_explain_stage(context, code, message, explanation):
    from app.services.jobview import job_brief
    c = context
    c.failed.kind = "nuclei_segmentation"
    c.failed.error_code = code
    c.failed.error_message = message
    c.db.commit()
    feed = c.client.get("/notifications/jobs").json()
    item = next(item for item in feed["items"] if item["id"] == c.failed.id)
    assert item["state"] == "failed"
    assert explanation in item["error_message"] == job_brief(c.failed)["error_message"]
    assert item["error_code"] == code and c.failed.error_message == message


def test_notification_omits_slide_filenames_but_keeps_result_links(context):
    c = context
    c.slide.name = "TCGA-TEST-01.DEMO.svs"
    c.failed.error_message = f"无法读取 {c.slide.name}，请重试"
    c.db.commit()
    response = c.client.get("/notifications/jobs")
    assert response.status_code == 200
    assert c.slide.name not in response.text
    feed = response.json()
    for row in feed["active"] + feed["items"]:
        assert "slide_name" not in row
        assert row["slide_id"] == c.slide.id
        assert row["id"] in row["viewer_url"]
    failure = next(item for item in feed["items"] if item["id"] == c.failed.id)
    assert failure["error_message"] == "无法读取 切片，请重试"
    c.db.expire_all()
    assert c.slide.name in c.failed.error_message


def test_real_queue_state_changes_are_visible_after_page_disconnect(context):
    c = context
    initial = c.client.get('/notifications/jobs').json()
    assert initial['active_count'] == 1 and initial['unread_count'] == 3
    assert initial['active'][0]['id'] == c.running.id
    assert c.foreign.id not in [item['id'] for item in initial['items']]
    # The worker commits without any browser connection or notification callback.
    c.running.state = 'succeeded'; c.running.finished_at = utcnow(); c.running.done_units = c.running.total_units = 20
    c.db.commit()
    reopened = c.client.get('/notifications/jobs').json()
    assert reopened['active_count'] == 0 and reopened['unread_count'] == 4
    row = next(item for item in reopened['items'] if item['id'] == c.running.id)
    query = parse_qs(urlsplit(row['viewer_url']).query)
    assert query['analysis_job'] == [c.running.id] and query['model'] == ['semantic']
    assert query['model_environment'] == ['portal_demo']
    assert row['finished_at'].endswith('+00:00')
    failure = next(item for item in reopened['items'] if item['id'] == c.failed.id)
    assert failure['error_code'] == 'GDC_UNAVAILABLE' and failure['error_message'] == '真实读图错误'


def test_live_capacity_and_personal_counts_do_not_conflate_waiting_or_assisting(context):
    c = context
    now = utcnow()
    for i in range(6):
        c.db.add(Worker(name=f'worker-{i}', device='cuda', last_heartbeat_at=now - timedelta(seconds=90 if i == 4 else 0),
                        capabilities_json={'accelerator': {'checked': i != 5}, 'kinds': ['tissue_semantic']}))
    c.job('queued')
    c.job('waiting_resources')
    c.job('cancel_requested')
    c.job('running', c.other)
    c.job('running').lease_until = now - timedelta(minutes=10)
    c.db.commit()
    feed = c.client.get('/notifications/jobs').json()
    assert feed['gpu_worker_limit'] == 4
    assert feed['active_count'] == 4 and feed['running_count'] == 1 and feed['queued_count'] == 1
    assert len(feed['interrupted']) == 1
    for worker in c.db.scalars(select(Worker)):
        worker.state = 'offline'
    c.db.commit()
    assert c.client.get('/notifications/jobs').json()['gpu_worker_limit'] == 0


def test_four_workers_claim_four_distinct_models_then_drain_fifth(context, monkeypatch):
    """Exercise claim and feed with real DB rows, without running GPU kernels."""
    from app.worker import WorkerLoop
    from app.services import analysis_devices
    from app.services.analysis import cooperative
    from app.services import gpu_admission

    monkeypatch.setattr(gpu_admission.psutil, 'virtual_memory', lambda: SimpleNamespace(total=32 * 1024**3, available=12 * 1024**3))
    c = context
    monkeypatch.setattr(analysis_devices, 'gpu_ready', lambda: True)
    kinds = sorted(notifications.VIEWER_KINDS)
    now = utcnow()
    jobs = [c.running] + [c.job('queued') for _ in kinds[1:]]
    for i, job in enumerate(jobs):
        job.kind, job.state = kinds[i], 'queued'
        job.created_at = now - timedelta(seconds=len(jobs) - i)
    workers = [WorkerLoop(f'gpu-{i}', 'cuda', kinds, mixed_scopes=True) for i in range(4)]
    for worker in workers:
        c.db.add(Worker(name=worker.name, device='cuda', last_heartbeat_at=now,
                        capabilities_json={'accelerator': {'checked': True}, 'kinds': kinds}))
    c.db.commit()
    claimed = [worker.claim_job(c.db) for worker in workers]
    assert claimed == jobs[:4]
    assert cooperative.idle_target(c.db, kinds, None) is None
    feed = c.client.get('/notifications/jobs').json()
    assert feed['gpu_worker_limit'] == feed['running_count'] == 4
    assert feed['queued_count'] == 1 and jobs[-1].attempt == 0
    claimed[1].state, claimed[1].finished_at = 'succeeded', utcnow()
    c.db.commit()
    assert workers[1].claim_job(c.db) == jobs[-1]
    feed = c.client.get('/notifications/jobs').json()
    assert feed['running_count'] == 4 and feed['queued_count'] == 0


def test_small_host_limits_claims_across_workers_and_resumes_after_pressure(context, monkeypatch):
    from app.worker import WorkerLoop
    from app.services import analysis_devices, gpu_admission

    c = context
    ram = SimpleNamespace(total=16 * 1024**3, available=125 * 1024**2)
    monkeypatch.setattr(gpu_admission.psutil, 'virtual_memory', lambda: ram)
    monkeypatch.setattr(analysis_devices, 'gpu_ready', lambda: True)
    kinds = ['tissue_semantic']
    workers = [WorkerLoop(f'gpu-{i}', 'cuda', kinds, mixed_scopes=True) for i in range(4)]
    for w in workers:
        c.db.add(Worker(name=w.name, device='cuda', last_heartbeat_at=utcnow(),
                        capabilities_json={'accelerator': {'checked': True}, 'kinds': kinds,
                                           'host_job_limit': gpu_admission.host_limit()}))
    q = [c.job('queued'), c.job('queued')]
    c.db.commit()
    assert workers[1].claim_job(c.db) is None
    assert all(job.attempt == 0 for job in q)
    ram.available = 4 * 1024**3
    claimed = workers[1].claim_job(c.db)
    assert claimed in q
    assert workers[2].claim_job(c.db) is None
    c.db.commit()
    feed = c.client.get('/notifications/jobs').json()
    assert feed['gpu_worker_limit'] == feed['running_count'] == 2 and feed['queued_count'] == 1
    c.running.state = 'cancel_requested'
    c.db.commit()
    assert workers[3].claim_job(c.db) is None
    c.running.state = 'canceled'
    c.db.commit()
    assert workers[3].claim_job(c.db) == next(job for job in q if job != claimed)


def test_expired_run_does_not_masquerade_as_live_or_hide_new_attempt(context, monkeypatch):
    c = context
    now = utcnow()
    monkeypatch.setattr(notifications, 'utcnow', lambda: now)
    c.running.lease_until = now - notifications.LEASE_GRACE
    newer = c.job('running')
    newer.lease_until = now - timedelta(seconds=5)
    c.db.commit()
    feed = c.client.get('/notifications/jobs').json()
    assert feed['active_count'] == 1
    assert [j['id'] for j in feed['active']] == [newer.id]
    assert [j['id'] for j in feed['interrupted']] == [c.running.id]
    interrupted = feed['interrupted'][0]
    assert interrupted['lease_expired'] and 'remaining_seconds' not in interrupted
    assert interrupted['viewer_url'] != feed['active'][0]['viewer_url']
    c.db.expire_all()
    assert c.running.state == 'running'
    c.running.lease_until = now + timedelta(seconds=30)
    c.db.commit()
    feed = c.client.get('/notifications/jobs').json()
    assert feed['active_count'] == 2 and feed['interrupted'] == []


def test_read_interruption_is_scoped_to_the_seen_lease_and_preserves_completion(context):
    c = context
    job = c.running
    job.attempt = 1
    job.lease_until = utcnow() - timedelta(hours=1)
    job.done_units, job.total_units = 244, 576
    c.db.commit()
    url = f"/notifications/jobs/{job.id}/interruption/read"

    def feed():
        return c.client.get("/notifications/jobs").json()

    initial = feed()
    item, = initial["interrupted"]
    receipt = {k: item[k] for k in ("lease_until", "attempt")}
    assert c.client.post(url, json={}).status_code == 422
    c.actor["user"] = c.other
    assert c.client.post(url, json=receipt).status_code == 404
    c.actor["user"] = c.owner
    for _ in range(2):
        assert c.client.post(url, json=receipt).status_code == 200
    c.db.expire_all()
    assert not feed()["interrupted"]
    assert feed()["unread_count"] == initial["unread_count"]
    assert (job.state, job.done_units, job.total_units) == ("running", 244, 576)
    assert c.db.scalar(select(JobNotificationRead).where(JobNotificationRead.job_id == job.id)) is None
    # Both a renewed lease in this attempt and a subsequent attempt must reappear.
    job.lease_until += timedelta(minutes=1)
    c.db.commit()
    assert c.client.post(url, json=receipt).status_code == 200
    assert feed()["interrupted"][0]["lease_until"] != receipt["lease_until"]
    job.lease_until -= timedelta(minutes=1)
    job.attempt += 1
    c.db.commit()
    assert feed()["interrupted"][0]["attempt"] == 2
    job.state = "succeeded"
    job.finished_at = utcnow()
    c.db.commit()
    assert c.client.post(url, json=receipt).status_code == 200
    result = feed()
    assert result["unread_count"] == initial["unread_count"] + 1
    assert next(row for row in result["items"] if row["id"] == job.id)["read_at"] is None


def test_notifications_route_to_exact_job_not_an_unrelated_default_tab(context):
    c = context
    for kind in sorted(notifications.VIEWER_KINDS):
        c.running.kind = kind
        c.db.commit()
        row = c.client.get('/notifications/jobs').json()['active'][0]
        url = urlsplit(row['viewer_url'])
        assert url.path == '/console/viewer'
        query = parse_qs(url.query)
        assert query['analysis_job'] == [c.running.id]
        assert query['project'] == [c.project.id] and query['slide'] == [c.slide.id]
        assert query['model'] == ['semantic' if kind == 'tissue_semantic' else kind]
    c.running.kind = 'patch_index'
    c.db.commit()
    row = c.client.get('/notifications/jobs').json()['active'][0]
    assert row['viewer_url'] is None
    assert parse_qs(urlsplit(row['tasks_url']).query) == {'project': [c.project.id], 'job_id': [c.running.id]}


def test_read_receipt_persists_and_is_idempotent(context):
    c = context
    for _ in range(2): assert c.client.post(f'/notifications/jobs/{c.success.id}/read').status_code == 200
    c.db.expire_all()
    assert len(list(c.db.scalars(select(JobNotificationRead)))) == 1
    page = c.client.get('/notifications/jobs').json()
    assert page['unread_count'] == 2
    assert next(row for row in page['items'] if row['id'] == c.success.id)['read_at']
    assert c.client.post(f'/notifications/jobs/{c.running.id}/read').status_code == 409
    assert c.client.post(f'/notifications/jobs/{c.foreign.id}/read').status_code == 404


def test_read_all_preserves_completions_after_displayed_snapshot(context):
    c = context
    snapshot = c.client.get('/notifications/jobs').json()['server_time']
    later = c.job('succeeded', finished=utcnow()+timedelta(seconds=1)); c.db.commit()
    for _ in range(2): assert c.client.post('/notifications/jobs/read-all', json={'through': snapshot}).status_code == 200
    page = c.client.get('/notifications/jobs').json()
    assert page['unread_count'] == 1
    assert next(row for row in page['items'] if row['id'] == later.id)['read_at'] is None
    assert c.client.post('/notifications/jobs/read-all', json={'through': 'invalid'}).status_code == 422


def test_account_and_revoked_project_access_do_not_leak_notifications(context):
    c = context
    c.actor['user'] = c.other
    page = c.client.get('/notifications/jobs').json()
    assert page['active_count'] == 0 and [row['id'] for row in page['items']] == [c.foreign.id]
    c.actor['user'] = c.owner
    c.db.delete(c.membership); c.db.commit()
    page = c.client.get('/notifications/jobs').json()
    assert page['total'] == 0 and page['unread_count'] == 0 and page['active_count'] == 0
    assert c.client.post(f'/notifications/jobs/{c.success.id}/read').status_code == 404
    c.app.dependency_overrides.pop(get_current_user)
    assert c.client.get('/notifications/jobs').status_code == 401


def test_unread_results_are_paginated_without_losing_total_or_active_count(context):
    c = context
    assert c.client.post(f'/notifications/jobs/{c.success.id}/read').status_code == 200
    first = c.client.get('/notifications/jobs', params={'limit': 1}).json()
    second = c.client.get('/notifications/jobs', params={'limit': 1, 'offset': 1}).json()
    assert first['items'][0]['id'] != second['items'][0]['id']
    assert first['total'] == 3 and first['unread_count'] == 2 and first['active_count'] == 1
    assert first['items'][0]['read_at'] is None
    assert c.client.get('/notifications/jobs', params={'limit': 101}).status_code == 422
