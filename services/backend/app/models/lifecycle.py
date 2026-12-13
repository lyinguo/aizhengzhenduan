"""Additive lifecycle tables; existing datasets, models and jobs remain intact."""
from sqlalchemy import JSON, Boolean, DateTime, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from app.core.db import Base
from uuid import uuid4
from datetime import datetime

def uid(): return str(uuid4())
def now(): return datetime.utcnow()

class DatasetProfile(Base):
    __tablename__ = 'dataset_profiles'
    dataset_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str] = mapped_column(String(64))
    data_type: Mapped[str] = mapped_column(String(32), default='patch')
    source_info: Mapped[dict] = mapped_column(JSON, default=dict)
    label_schema: Mapped[list] = mapped_column(JSON, default=list)
    validation: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now, onupdate=now)

class DatasetRevision(Base):
    __tablename__ = 'dataset_revisions'
    __table_args__ = (UniqueConstraint('dataset_id','version'),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    dataset_id: Mapped[str] = mapped_column(String(36), index=True)
    version: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(64))
    state: Mapped[str] = mapped_column(String(32), default='ready')
    manifest_sha256: Mapped[str] = mapped_column(String(64))
    manifest_json: Mapped[dict] = mapped_column(JSON)
    storage_path: Mapped[str] = mapped_column(String(512))
    created_by: Mapped[str] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)

class LocalPreset(Base):
    __tablename__ = "local_presets"
    kind: Mapped[str] = mapped_column(String(48), primary_key=True)
    version_id: Mapped[str] = mapped_column(String(36))
    directory: Mapped[str] = mapped_column(String(512))
    evidence: Mapped[dict] = mapped_column(JSON)
    checked_at: Mapped[datetime] = mapped_column(DateTime, default=now)


class ModelProfile(Base):
    __tablename__ = 'model_profiles'
    model_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str] = mapped_column(String(64), index=True)
    adapter: Mapped[str] = mapped_column(String(64))
    contract: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)

class EvaluationRun(Base):
    __tablename__ = 'evaluation_runs'
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    model_version_id: Mapped[str] = mapped_column(String(36), index=True)
    baseline_version_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    dataset_revision_id: Mapped[str] = mapped_column(String(36), index=True)
    state: Mapped[str] = mapped_column(String(32), default='queued')
    policy: Mapped[dict] = mapped_column(JSON, default=dict)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

class ModelRelease(Base):
    __tablename__ = 'model_releases'
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    kind: Mapped[str] = mapped_column(String(64), index=True)
    model_version_id: Mapped[str] = mapped_column(String(36), index=True)
    evaluation_id: Mapped[str] = mapped_column(String(36))
    environment: Mapped[str] = mapped_column(String(32), default='portal_demo')
    state: Mapped[str] = mapped_column(String(32), default='pending_review')
    previous_release_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    checks: Mapped[dict] = mapped_column(JSON, default=dict)
    notes: Mapped[str] = mapped_column(Text, default='')
    created_by: Mapped[str] = mapped_column(String(36))
    approved_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)

class PortalModelBinding(Base):
    __tablename__ = 'portal_model_bindings'
    __table_args__ = (UniqueConstraint('environment','kind'),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    environment: Mapped[str] = mapped_column(String(32), default='portal_demo')
    kind: Mapped[str] = mapped_column(String(64))
    release_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    generation: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now, onupdate=now)


class ModelEdition(Base):
    """Stable per-model ordinals shared by queued jobs and their eventual artifacts."""
    __tablename__ = "model_editions"
    __table_args__ = (UniqueConstraint("model_id", "ordinal", name="uq_edition_number"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    model_id: Mapped[str] = mapped_column(String(36), index=True)
    ordinal: Mapped[int] = mapped_column(Integer)
    run_id: Mapped[str | None] = mapped_column(String(36), nullable=True, unique=True)
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, unique=True)
    disease_tags: Mapped[list] = mapped_column(JSON, default=list)
    tag_revision: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)

    @property
    def number(self):
        return f"V{self.ordinal}"
