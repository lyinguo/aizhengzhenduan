"""Dedicated real training/evaluation process, independent of WSI inference jobs."""
import argparse
import threading
import time
import traceback
from sqlalchemy import select
from app.core.db import SessionLocal
from app.models.entities import Worker, TrainingRun
from app.models.lifecycle import EvaluationRun
from app.services import training_queue as queue
from app.services.lifecycle_evaluation import process_next_evaluation
from app.worker import WorkerLoop


def run_one(loop):
    if queue.enabled():
        conn = queue.client()
        with SessionLocal() as db:
            key = queue.claim(db,loop.device,conn)
        if key:
            try:
                loop.run_training(key)
            finally:
                with SessionLocal() as db:
                    queue.finish(db,key,conn)
            return True
        if queue.resource_wait(loop.device):
            return False
        return process_next_evaluation(loop.device)
    if process_next_evaluation(loop.device):return True
    with SessionLocal() as db:
        run=loop.claim_training(db);key=run.id if run else None
    if key:
        loop.run_training(key)
        return True
    return False


def serve(loop):
    with SessionLocal() as db:
        loop.register(db)
        worker=db.scalar(select(Worker).where(Worker.name==loop.name))
        worker.kind='training'
        worker.capabilities_json={**worker.capabilities_json,'kinds':[],'training':True,'evaluation':True}
        db.commit()
    # Exactly one dedicated worker per device. A terminated process cannot
    # leave a run indefinitely marked running across appliance restarts.
    if queue.enabled():
        with SessionLocal() as db:
            for row in db.scalars(select(TrainingRun).where(TrainingRun.state=='running')):
                if queue.device_of(row)==loop.device:
                    queue.finish(db,row.id,queue.client())
        # In dedicated mode this is the sole evaluator for its device. A
        # partial metric cannot be resumed safely. Repeat the held-out pass
        # under the same request, preserving policy, baseline and ordering.
        with SessionLocal() as db:
            interrupted = select(EvaluationRun).where(EvaluationRun.state == "running").with_for_update()
            for row in db.scalars(interrupted):
                if (row.policy or {}).get("device", "cpu") != loop.device:
                    continue
                progress = (row.result or {}).get("progress") or {}
                row.state = "queued"
                row.result = {"progress": {
                    "phase": "queued", "current": 0, "baseline": 0,
                    "test_samples": progress.get("test_samples", 0),
                    "compare": progress.get("compare", bool(row.baseline_version_id)),
                }}
            db.commit()
    stopped=threading.Event()
    def pulse():
        while not stopped.wait(10):
            try:
                with SessionLocal() as db:loop.heartbeat(db)
            except Exception:traceback.print_exc()
    heartbeat=threading.Thread(target=pulse,daemon=True);heartbeat.start()
    try:
        while not loop.stop:
            try:
                if not run_one(loop):time.sleep(loop.poll)
            except KeyboardInterrupt:loop.stop=True
            except Exception:traceback.print_exc();time.sleep(loop.poll)
    finally:
        stopped.set();heartbeat.join(timeout=2)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description='Dedicated model training and evaluation worker')
    parser.add_argument('--device',choices=['cpu','cuda'],default='cpu')
    parser.add_argument('--name',default='worker-training-cpu')
    args=parser.parse_args()
    serve(WorkerLoop(args.name,args.device))
