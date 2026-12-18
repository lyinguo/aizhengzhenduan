"""Integrated task list over actual ORM records and FastAPI authorization."""
from datetime import timedelta
from app.models.entities import Job, Project, Membership, Slide, TrainingRun, utcnow
from app.models.lifecycle import EvaluationRun
from test_task_notifications import context


def seed(c):
    p = Project(name="Second project")
    c.db.add(p)
    c.db.flush()
    slide = Slide(project_id=p.id, name="New sample", state="ready")
    c.db.add(slide)
    c.db.flush()
    extra = Job(project_id=p.id, slide_id=slide.id, kind="virtual_shg", state="queued")
    run = TrainingRun(name="custom-v2", dataset_id="ds", model_id="model", state="running",
                      epoch=2, total_epochs=5, progress=.35, logs="never send logs",
                      config_json={"dataset_name":"study-B", "version_number":"V2", "task_kind":"virtual_shg",
                                   "dataset_revision_id":"rev", "device":"cuda"})
    ev = EvaluationRun(model_version_id="missing", dataset_revision_id="rev", state="rejected",
                       created_by=c.other.id, result={"secret":"never send metrics"})
    c.db.add_all([extra,run,ev])
    c.db.commit()
    return p,extra,run,ev


def test_retired_overview_keeps_history_but_not_retry(context):
    c = context
    c.failed.input_json = {"params": {"partition_mode": "overview-v1"}}
    c.db.commit()
    rows = {row["id"]: row for row in c.client.get('/notifications/tasks').json()['items']}
    assert rows[c.failed.id]['can_manage'] and not rows[c.failed.id]['can_retry']
    assert rows[c.canceled.id]['can_retry']


def test_task_center_access_and_exact_notification(context):
    c=context
    p,job,run,ev=seed(c)
    def get(**kw):
        return c.client.get('/notifications/tasks',params=kw).json()
    assert get()['counts']=={'slide':5}
    assert get(category='training')['total']==get(category='evaluation')['total']==0
    assert get(project=p.id, job_id=job.id)['items']==[]
    assert not get(q='custom-v2')['items']
    assert get(project=c.project.id, job_id=job.id)['items']==[]
    c.db.add(Membership(project_id=p.id,user_id=c.owner.id,role='observer'))
    c.db.commit()
    assert get()['total']==6
    item=get(q='new SAMPLE')['items'][0]
    assert item['id']==job.id and not item['can_manage']
    assert item['subtitle']==p.name and item['title']=='New sample'
    data=get(job_id=c.running.id,project=c.project.id)
    assert data['total']==1 and data['items'][0]['can_manage']
    assert c.running.id in data['items'][0]['viewer_url']
    assert not get(job_id=c.foreign.id)['items'][0]['can_manage']
    assert not get(q='%')['items']
    assert c.client.get('/notifications/tasks?state=invalid').status_code==422


def test_admin_combined_queue_progress_search_and_stable_pages(context):
    c=context
    p,job,run,ev=seed(c)
    c.actor['user']=c.other
    c.running.lease_until=utcnow()-timedelta(hours=1)
    c.db.commit()
    def get(**kw):
        response=c.client.get('/notifications/tasks',params=kw)
        assert response.status_code==200
        assert 'never send' not in response.text
        return response.json()
    combined=get()
    assert combined['counts']=={'slide':6,'training':1,'evaluation':1}
    assert combined['total']==8
    assert {x['id'] for x in combined['items'][:2]}=={run.id,c.running.id}
    assert get(job_id=c.running.id)['items'][0]['lease_expired']
    assert get(state='active')['total']==3
    assert get(state='failed')['total']==1
    assert get(state='completed')['total']==3
    assert get(category='evaluation',state='completed')['items'][0]['state']=='completed'
    assert get(category='evaluation')['items'][0]['id']==ev.id
    item=get(q='study-b')['items'][0]
    assert item['title']==run.name and item['progress']==.35 and item['model_identity']['number']=='V2'
    assert get(category='training',q='custom-v2')['total']==1
    pages=sum([get(limit=3,offset=offset)['items'] for offset in (0,3,6)],[])
    assert pages==combined['items']
    assert get(project=p.id)['items'][0]['can_manage']
    run.state='succeeded'
    run.progress=1
    c.db.commit()
    assert get(state='active')['total']==2
    assert get(category='training',state='completed')['items'][0]['progress']==1
