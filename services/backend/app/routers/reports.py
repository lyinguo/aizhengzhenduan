"""Owner-isolated research reports for public demos and authorized projects."""
from __future__ import annotations

from datetime import datetime, timedelta
import shutil
import hashlib
import hmac
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_db
from app.core.deps import get_current_user_optional, project_role, require_project_access
from app.core.errors import AppError
from app.models.entities import AnalysisReport, Job, Slide, User, utcnow
from app.services import portal_demo
from app.services.reports import export_html, export_markdown, export_pdf, report_directory
from app.services.scoped_results import latest_jobs, normalize_scope
from app.services.translations import localize_report
from types import SimpleNamespace

router = APIRouter(prefix="/reports", tags=["reports"])
DB = Annotated[Session, Depends(get_db)]
OptionalUser = Annotated[User | None, Depends(get_current_user_optional)]
COOKIE = "lamina_report_session"


class ReportCreate(BaseModel):
    slide_id: str = Field(min_length=1, max_length=36)
    job_ids: list[str] = Field(default_factory=list, max_length=64)
    scope: dict | None = None
    clinical_context: str = Field(default="", max_length=4000)


def _owner(request: Request, response: Response, user: User | None) -> str:
    if user:
        identity = "user:" + user.id
    else:
        session = request.cookies.get(COOKIE, "")
        if not (32 <= len(session) <= 128 and all(c.isalnum() or c in "_-" for c in session)):
            session = secrets.token_urlsafe(32)
        response.set_cookie(COOKIE, session, max_age=365 * 24 * 3600, httponly=True,
                            secure=request.url.scheme == "https", samesite="lax")
        identity = "session:" + session
    return hmac.new(get_settings().app_secret.encode(), identity.encode(), hashlib.sha256).hexdigest()


def _slide(db: Session, slide_id: str, user: User | None) -> Slide:
    slide = db.get(Slide, slide_id)
    if not slide:
        raise AppError("NOT_FOUND", "切片不存在", 404)
    public = portal_demo.visible_slide(db, slide_id)
    if not public:
        if not user:
            raise AppError("UNAUTHENTICATED", "项目切片报告需要登录", 401)
        require_project_access(slide.project_id, db, user)
    return slide


def _public_ids(db, slide, user):
    if user and project_role(db, user, slide.project_id):
        return None
    return set(db.scalars(select(Job.id).where(Job.slide_id == slide.id, Job.project_id == slide.project_id,
                                               portal_demo.job_filter(db))))


def _payload(report: AnalysisReport, detail: bool = False) -> dict:
    data = {"id": report.id, "slide_id": report.slide_id, "state": report.state, "scope": report.scope_json,
            "created_at": report.created_at.isoformat() + "Z", "expires_at": None,
            "error_message": report.error_message,
            "elapsed_seconds": max(0, int(((report.finished_at or utcnow()) - report.created_at).total_seconds())),
            "progress": (report.result_json or {}).get("progress") if report.state in ("queued", "running") else None}
    if detail:
        data["result"] = report.result_json if report.state == "succeeded" else None
    return data


def _report(db: Session, report_id: str, owner: str, user: User | None) -> AnalysisReport:
    report = db.get(AnalysisReport, report_id)
    if not report or report.owner_key != owner or report.state == "deleted":
        raise AppError("NOT_FOUND", "报告不存在或无访问权限", 404)
    allowed = _public_ids(db, _slide(db, report.slide_id, user), user)
    if allowed is not None and not (report.job_ids_json and allowed.issuperset(report.job_ids_json)):
        raise AppError("NOT_FOUND", "报告不存在或无访问权限", 404)
    return report


@router.post("", status_code=202)
def create_report(payload: ReportCreate, request: Request, response: Response, db: DB, user: OptionalUser) -> dict:
    slide = _slide(db, payload.slide_id, user)
    if slide.state != "ready":
        raise AppError("SLIDE_NOT_READY", "切片尚未就绪", 409)
    owner = _owner(request, response, user)
    scope = normalize_scope(payload.scope, slide.width0, slide.height0)
    db.execute(delete(AnalysisReport).where(AnalysisReport.state == "deleted",
               AnalysisReport.created_at < utcnow() - timedelta(hours=1)))
    count = db.scalar(select(func.count()).select_from(AnalysisReport).where(
        AnalysisReport.owner_key == owner, AnalysisReport.created_at >= utcnow() - timedelta(hours=1))) or 0
    if count >= get_settings().report_max_per_hour:
        raise AppError("RATE_LIMITED", "报告生成次数已达本小时上限，请稍后重试", 429)
    query = select(Job).where(Job.slide_id == slide.id, Job.project_id == slide.project_id, Job.state == "succeeded")
    query = query.with_for_update(read=True)
    if payload.job_ids:
        query = query.where(Job.id.in_(payload.job_ids))
    allowed = _public_ids(db, slide, user)
    jobs = list(db.scalars(query if allowed is None else query.where(Job.id.in_(allowed))))
    if payload.job_ids:
        wanted = set(payload.job_ids)
        jobs = [job for job in jobs if job.id in wanted]
        if {job.id for job in jobs} != wanted:
            raise AppError("NOT_FOUND", "所选分析结果不属于当前切片", 404)
    jobs = latest_jobs(jobs)
    if not jobs:
        raise AppError("NO_RESULTS", "请先完成至少一项分析，再生成报告", 409)
    report = AnalysisReport(owner_key=owner, slide_id=slide.id, project_id=slide.project_id,
                            scope_json=scope, job_ids_json=[job.id for job in jobs], clinical_context=payload.clinical_context,
                            # Compatibility with the existing NOT NULL column. Never used for visibility.
                            expires_at=datetime(9999, 12, 31))
    db.add(report)
    db.commit()
    db.refresh(report)
    return _payload(report)


@router.get("")
def list_reports(request: Request, response: Response, db: DB, user: OptionalUser,
                 slide_id: Annotated[str, Query(max_length=36)], limit: Annotated[int, Query(ge=1, le=100)] = 30,
                 offset: Annotated[int, Query(ge=0)] = 0) -> dict:
    response.headers["Cache-Control"] = "no-store"
    allowed = _public_ids(db, _slide(db, slide_id, user), user)
    owner = _owner(request, response, user)
    query = select(AnalysisReport).where(AnalysisReport.owner_key == owner,
                AnalysisReport.slide_id == slide_id, AnalysisReport.state != "deleted"
                ).order_by(AnalysisReport.created_at.desc(), AnalysisReport.id.desc())
    items = []
    while True:
        batch_size = limit + 1
        rows = list(db.scalars(query.offset(offset).limit(batch_size)))
        for row in rows:
            if allowed is None or (row.job_ids_json and allowed.issuperset(row.job_ids_json)):
                if len(items) == limit:
                    return {"items": items, "retention_hours": None, "next_offset": offset}
                items.append(_payload(row))
            offset += 1
        if len(rows) < batch_size:
            break
    return {"items": items, "retention_hours": None, "next_offset": None}


@router.delete("/{report_id}")
def delete_report(report_id: str, request: Request, response: Response, db: DB, user: OptionalUser) -> dict:
    owner = _owner(request, response, user)
    report = _report(db, report_id, owner, user)
    if report.state in ("queued", "running"):
        raise AppError("REPORT_BUSY", "报告生成中，请完成后再删除", 409)
    # Erase the contents and images. Keep only a short-lived rate-limit marker
    # so deleting a report cannot bypass the hourly generation budget.
    directory = report_directory(report.id)
    if directory.exists():
        shutil.rmtree(directory)
    if report.created_at < utcnow() - timedelta(hours=1):
        db.delete(report)
    else:
        report.state = "deleted"
        report.slide_id = report.project_id = report.clinical_context = ""
        report.scope_json = {}
        report.result_json = {}
        report.job_ids_json = []
        report.error_message = None
        report.started_at = report.finished_at = None
    db.commit()
    return {"deleted": True}


@router.get("/{report_id}")
def get_report(report_id: str, request: Request, response: Response, db: DB, user: OptionalUser,
               language: Annotated[str | None, Query(pattern="^(zh|en)$")] = None) -> dict:
    response.headers["Cache-Control"] = "no-store"
    owner = _owner(request, response, user)
    payload = _payload(_report(db, report_id, owner, user), detail=True)
    if language and payload.get("result"):
        payload["result"] = localize_report(db, owner, payload["result"], language)
    return payload


@router.get("/{report_id}/evidence/{index}.png")
def evidence(report_id: str, index: int, request: Request, response: Response, db: DB, user: OptionalUser) -> Response:
    report = _report(db, report_id, _owner(request, response, user), user)
    items = (report.result_json or {}).get("evidence", [])
    if report.state != "succeeded" or index < 0 or index >= len(items):
        raise AppError("NOT_FOUND", "报告证据图不存在", 404)
    return Response((report_directory(report.id) / f"evidence-{index}.png").read_bytes(), media_type="image/png",
                    headers={"Cache-Control": "no-store"})


@router.get("/{report_id}/export")
def export_report(report_id: str, request: Request, response: Response, db: DB, user: OptionalUser,
                  format: Annotated[str, Query(pattern="^(pdf|md|html)$")] = "pdf",
                  language: Annotated[str | None, Query(pattern="^(zh|en)$")] = None) -> Response:
    owner = _owner(request, response, user)
    report = _report(db, report_id, owner, user)
    if report.state != "succeeded":
        raise AppError("REPORT_NOT_READY", "报告尚未完成", 409)
    if language:
        report = SimpleNamespace(id=report.id, result_json=localize_report(db, owner, report.result_json, language))
    if format == "pdf":
        body, media = export_pdf(report), "application/pdf"
    elif format == "html":
        body, media = export_html(report).encode(), "text/html; charset=utf-8"
    else:
        body, media = export_markdown(report).encode(), "text/markdown; charset=utf-8"
    return Response(body, media_type=media, headers={"Content-Disposition": f'attachment; filename="lamina-report-{report.id}.{format}"',
                                                   "Cache-Control": "no-store"})
