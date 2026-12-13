"""Direct, transactional upload of explicitly labelled classification images."""
from pathlib import Path
import shutil
import uuid
from app.services.dataset_format import check_image
from app.services.dataset_versions import check_batch
from PIL import Image
from sqlalchemy import func,select
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import DatasetItem
from app.services.dataset_versions import KINDS,root_for,profile_for,image_info,sha

MAX_FILES=500
MAX_BYTES=512*1024**2
SUFFIXES={'.png','.jpg','.jpeg','.tif','.tiff','.bmp','.webp'}


def import_images(db,dataset,files,label,group_id,split):
    profile=profile_for(db,dataset)
    if KINDS[profile.kind]!='classification':
        raise AppError('ANNOTATIONS_REQUIRED','直接图片上传用于分类任务；分割须提供掩码，虚拟染色须提供配对图像。请使用对应标注ZIP导入。',422)
    if (profile.source_info or {}).get('format_version') == 2 and profile.data_type not in ('patch','image'):
        raise AppError('PACKAGE_REQUIRED','全切片或带标注数据请使用 ZIP 清单导入',422)
    allowed={str(v['key'] if isinstance(v,dict) else v) for v in profile.label_schema or []}
    if not label.strip() or not group_id.strip():raise AppError('LABEL_AND_GROUP_REQUIRED','请填写类别标签和真实来源分组',422)
    if allowed and label not in allowed:raise AppError('LABEL_SCHEMA_MISMATCH','类别标签不在数据集定义中',422)
    if not files or len(files)>MAX_FILES:raise AppError('IMAGE_BATCH_LIMIT','每批请选择1至500张分类图片',422)
    parent=root_for(dataset.id)/'image-batches';root=parent/uuid.uuid4().hex;root.mkdir(parents=True)
    total=0
    created=[]
    try:
        for upload in files:
            filename=Path(upload.filename or "未命名文件").name
            suffix=Path(upload.filename or '').suffix.lower()
            if suffix not in SUFFIXES:raise AppError('UNSUPPORTED_IMAGE',f"{filename} 格式不支持，请导出 PNG/JPEG/TIFF/BMP/WebP，WSI 请先提取图块",415)
            path=root/(uuid.uuid4().hex+suffix)
            with path.open('wb') as out:
                while chunk:=upload.file.read(1024*1024):
                    total+=len(chunk)
                    if total>MAX_BYTES:raise AppError('IMAGE_BATCH_TOO_LARGE','单批图片总量不能超过512 MiB，可分批上传。',413)
                    out.write(chunk)
            try:
                check_image(path, target="rgb" if (profile.source_info or {}).get("format_version")==2 else None)
                with Image.open(path) as image:
                    if image.width*image.height>get_settings().raster_import_max_pixels:
                        raise AppError('IMAGE_TOO_LARGE','普通图片超过像素上限；请先从原始切片提取带标签的图块。',422)
                width,height,pixel_hash=image_info(path)
            except AppError:raise
            except ValueError as exc:raise AppError('INVALID_IMAGE',f'{filename} · {exc}',422) from exc
            except Exception as exc:raise AppError('INVALID_IMAGE',f'{filename} 无法完整解码，请重新导出原图。',422) from exc
            created.append(DatasetItem(dataset_id=dataset.id,image_path=str(path),label=label,split=split,
                meta_json={'group_id':group_id,'sample_id':uuid.uuid4().hex,'batch_id':root.name,'data_type':profile.data_type,'filename':Path(upload.filename or '').name,
                           'source':'direct-image-upload','label_source':'administrator supplied; not inferred ground truth',
                           'width':width,'height':height,'sha256':sha(path),'pixel_sha256':pixel_hash}))
        db.add_all(created)
        db.flush()
        dataset.item_count=db.scalar(select(func.count(DatasetItem.id)).where(DatasetItem.dataset_id==dataset.id)) or 0
        dataset.source='upload';dataset.state='pending';profile.validation={}
        return len(files),check_batch(db,dataset,created)
    except Exception:
        db.rollback()
        # Only the UUID directory made by this call; never existing data/versions.
        if root.parent==parent and root.resolve().is_relative_to(parent.resolve()) and not root.is_symlink():shutil.rmtree(root)
        raise
