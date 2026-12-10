from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import get_current_user_optional
from app.core.errors import AppError
from app.models.entities import User
from app.routers.reports import _owner
from app.services.translations import translate, available, VERSION

router = APIRouter(prefix="/translations", tags=["translations"])


class TranslationRequest(BaseModel):
    language: str = Field(pattern="^(zh|en)$")
    texts: list[str] = Field(min_length=1, max_length=16)


@router.get("/status")
def status():
    return {"available": available(), "local": True, "version": VERSION, "languages": ["zh", "en"]}


@router.post("")
def translate_texts(payload: TranslationRequest, request: Request, response: Response,
                    db: Annotated[Session, Depends(get_db)],
                    user: Annotated[User | None, Depends(get_current_user_optional)]):
    response.headers["Cache-Control"] = "no-store"
    owner = _owner(request, response, user)
    if sum(len(text) for text in payload.texts) > 64000:
        raise AppError("TRANSLATION_TOO_LONG", "单次翻译文本总长超过限制", 422)
    items = []
    for text in payload.texts:
        try:
            items.append(translate(db, owner, text, payload.language))
        except AppError as exc:
            items.append({"error": {"code": exc.code, "message": exc.message}})
    return {"language": payload.language, "items": items}
