"""FastAPI 应用入口：路由注册、中间件、启动初始化。"""
from __future__ import annotations

import uuid
import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.core.deps import get_current_user
from app.core.errors import install_error_handlers
from app.routers import admin, auth, jobs, portal, projects, slides, uploads
from app.routers import datasets, models as models_router, system, reports, translations
from app.routers import notifications
from app.routers import lifecycle_data,lifecycle_models,lifecycle_training,lifecycle_evaluation,lifecycle_releases
from app.services.runtime_registry import sync_runtime_registry
from app.services.seed import create_schema, seed_all

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    create_schema()
    if settings.seed_on_startup:
        with SessionLocal() as db:
            seed_all(db)
    with SessionLocal() as db:
        sync_runtime_registry(db)
        from app.services.model_editions import index_existing
        index_existing(db)
        db.commit()
    from app.services.wsi_storage import resource_loop
    maintenance=asyncio.create_task(resource_loop()) if settings.wsi_streaming_enabled else None
    try:
        yield
    finally:
        if maintenance:
            maintenance.cancel()
            with suppress(asyncio.CancelledError):
                await maintenance


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def attach_request_id(request: Request, call_next):
    request.state.request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
    response = await call_next(request)
    response.headers["X-Request-ID"] = request.state.request_id
    if request.url.path.startswith(tuple(settings.api_prefix + path for path in ("/auth/", "/portal", "/reports"))):
        response.headers["Cache-Control"] = "private, no-store"
    return response


install_error_handlers(app)

for router in (
    auth.router,
    notifications.router,
    portal.router,
    projects.router,
    slides.router,
    uploads.router,
    jobs.router,
    datasets.router,
    models_router.router,
    admin.router,
    system.router,
    reports.router,
    translations.router,
    lifecycle_data.router,
    lifecycle_models.router,
    lifecycle_training.router,
    lifecycle_evaluation.router,
    lifecycle_releases.router,
):
    # Apply the same login boundary to the demo, media, reports and model
    # bindings. Project routes keep their existing membership and ticket checks.
    protected = router in (portal.router, reports.router, translations.router, lifecycle_releases.router)
    app.include_router(
        router, prefix=settings.api_prefix,
        dependencies=[Depends(get_current_user)] if protected else [],
    )


@app.get("/health/live")
def health_live() -> dict:
    return {"status": "live"}


@app.get("/")
def root() -> dict:
    return {
        "name": settings.app_name,
        "version": settings.app_version,
        "docs": "/api/docs",
        "api_prefix": settings.api_prefix,
    }
