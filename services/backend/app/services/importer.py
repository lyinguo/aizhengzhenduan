"""切片导入：校验格式与尺寸、生成缩略图、写入元数据。"""
from __future__ import annotations

import shutil
import json
from pathlib import Path

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import sha256_file
from app.models.entities import Slide, utcnow
from app.services import tiles
from app.services.slide_io import SlideReader

settings = get_settings()
RASTER_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".webp"}
SUPPORTED_SUFFIXES = {".tif", ".tiff", ".svs", ".ndpi", ".mrxs", ".scn"} | RASTER_SUFFIXES


def normalize_raster(source: Path) -> Path:
    """Preserve uploaded bytes; losslessly store decoded RGB in a worker-readable TIFF."""
    import numpy as np
    import tifffile
    from PIL import Image, ImageOps
    with Image.open(source) as image:
        if image.width * image.height > settings.raster_import_max_pixels:
            raise ValueError(f'普通图片最多 {settings.raster_import_max_pixels:,} 像素；大型扫描切片请上传原始 WSI/TIFF')
        image=ImageOps.exif_transpose(image)
        rgba=image.convert('RGBA')
        rgb=Image.alpha_composite(Image.new('RGBA',rgba.size,'white'),rgba).convert('RGB')
        target=source.parent/'source-rgb.tiff'
        temporary=source.parent/'source-rgb.tmp.tiff'
        tifffile.imwrite(temporary,np.asarray(rgb),photometric='rgb',tile=(256,256),compression='deflate',metadata=None,resolutionunit='NONE')
        temporary.replace(target)
        provenance={'original_format':source.suffix.lower().lstrip('.'),'original_sha256':sha256_file(str(source)),
                    'analysis_sha256':sha256_file(str(target)),'width':rgb.width,'height':rgb.height,
                    'conversion':'decoded RGB; EXIF orientation applied; alpha on white; no inferred pathology calibration'}
        (source.parent/'raster-source.json').write_text(json.dumps(provenance),encoding='utf-8')
        return target


def import_slide(db: Session, slide: Slide) -> Slide:
    source = Path(slide.source_path or "")
    if not source.exists():
        slide.state = "failed"
        slide.error_code = "FILE_MISSING"
        slide.error_message = "源文件不存在"
        db.commit()
        return slide
    if source.suffix.lower() not in SUPPORTED_SUFFIXES:
        slide.state = "failed"
        slide.error_code = "UNSUPPORTED_FORMAT"
        slide.error_message = f"不支持的文件类型：{source.suffix}"
        db.commit()
        return slide

    try:
        original_format=source.suffix.lower().lstrip('.')
        if source.suffix.lower() in RASTER_SUFFIXES:
            source=normalize_raster(source)
            slide.source_path=str(source)
        reader = SlideReader(source)
        meta = reader.metadata()
    except Exception as exc:  # noqa: BLE001
        slide.state = "failed"
        slide.error_code = "OPENSLIDE_READ_FAILED"
        slide.error_message = f"无法读取切片：{exc}"
        db.commit()
        return slide

    if max(meta.width0, meta.height0) > settings.max_slide_edge or (
        meta.width0 * meta.height0 > settings.max_slide_pixels
    ):
        slide.state = "failed"
        slide.error_code = "SLIDE_TOO_LARGE"
        slide.error_message = "切片尺寸超过上限"
        db.commit()
        return slide

    slide.width0 = meta.width0
    slide.height0 = meta.height0
    slide.level_count = len(meta.levels)
    slide.levels_json = [level.as_dict() for level in meta.levels]
    slide.format = original_format if original_format in {s.lstrip('.') for s in RASTER_SUFFIXES} else meta.format
    slide.mpp_x = meta.mpp_x
    slide.mpp_y = meta.mpp_y
    slide.objective_power = meta.objective_power
    slide.tile_size = settings.dzi_tile_size
    slide.source_sha256 = sha256_file(str(source))

    thumb_dir = settings.slides_path / slide.id
    thumb_dir.mkdir(parents=True, exist_ok=True)
    thumb_path = thumb_dir / "thumbnail.jpg"
    try:
        data = tiles.slide_thumbnail(slide.id, str(source))
        thumb_path.write_bytes(data)
        slide.thumbnail_path = str(thumb_path)
    except Exception:  # noqa: BLE001
        slide.thumbnail_path = None

    slide.state = "ready"
    slide.error_code = None
    slide.error_message = None
    slide.updated_at = utcnow()
    db.commit()
    return slide


def finalize_upload(db: Session, slide: Slide, parts: list[tuple[int, Path]], total_bytes: int) -> None:
    """把分片按偏移顺序合并为最终文件。"""
    target_dir = settings.slides_path / slide.id
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / f"source{Path(slide.name).suffix or '.tif'}"
    with open(target, "wb") as out:
        for _, part_path in sorted(parts, key=lambda item: item[0]):
            with open(part_path, "rb") as fh:
                shutil.copyfileobj(fh, out, length=8 * 1024 * 1024)
    if target.stat().st_size != total_bytes:
        raise RuntimeError("UPLOAD_SIZE_MISMATCH")
    slide.source_path = str(target)
    db.commit()
