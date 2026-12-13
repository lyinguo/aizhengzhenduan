import pytest
from datetime import timedelta
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.core.db import Base
from app.core.errors import AppError
from app.models.entities import Worker,utcnow
from app.services.analysis_devices import choose_device, gpu_routes


def test_gpu_dispatch_is_per_task_scope_and_live_device():
    engine=create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        row=Worker(name="gpu1",kind="analysis",device="cuda",state="ready",
                   last_heartbeat_at=utcnow(),capabilities_json={"kinds":["virtual_shg","nuclei_segmentation"],
                   "streaming_only":True,"accelerator":{"checked":True}})
        db.add(row)
        db.commit()
        routes=gpu_routes(db)
        assert choose_device("auto","virtual_shg",True,routes)=="cuda"
        assert choose_device(None,"virtual_shg",True,routes)=="cuda"
        assert choose_device("cpu","virtual_shg",True,routes)=="cpu"
        assert choose_device("auto","virtual_shg",False,routes)=="cpu"
        assert choose_device("auto","nuclei_segmentation",True,routes)=="cpu"
        with pytest.raises(AppError):
            choose_device("cuda","virtual_her2",True,routes)
        row.last_heartbeat_at=utcnow()-timedelta(minutes=2)
        db.commit()
        assert not gpu_routes(db)
        row.last_heartbeat_at=utcnow()
        row.kind="training"
        db.commit()
        assert not gpu_routes(db)
