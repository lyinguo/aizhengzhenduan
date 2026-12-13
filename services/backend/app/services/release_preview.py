"""Build a public, version-bound preview once, using only a visible demonstration slide."""
import base64
import hashlib
from io import BytesIO

import numpy as np
import torch
from PIL import Image
from sqlalchemy import select

from app.core.errors import AppError
from app.models.entities import DemoSlide, Slide
from app.services.dataset_versions import canonical
from app.services.model_zoo import IMAGENET_MEAN, IMAGENET_STD
from app.services.slide_io import get_reader


def sources():
    return (select(Slide, DemoSlide.title).join(DemoSlide, DemoSlide.slide_id == Slide.id)
            .where(DemoSlide.visible.is_(True), Slide.state == "ready", Slide.source_path.is_not(None))
            .order_by(DemoSlide.order_index, DemoSlide.id))


def source(db, slide_id):
    query = sources()
    row = db.execute(query.where(Slide.id == slide_id) if slide_id else query).first()
    if not row:
        raise AppError("NO_VISIBLE_DEMO", "请先配置可见且可读取的演示切片", 422)
    return row


def png(arr):
    buf = BytesIO()
    Image.fromarray(arr).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def validate(db, release):
    preview = release.checks.get("preview")
    if (not preview or digest(preview) != release.checks.get("preview_sha256")
            or preview["model_version_id"] != release.model_version_id):
        raise AppError("PREVIEW_INVALID", "演示结果校验失败，请重新上架", 409)
    source(db, preview["slide_id"])
    return preview


@torch.inference_mode()
def render(db, release, model, labels, adapter, size, expected):
    slide, title = source(db, release.checks.get("demo_slide_id"))
    reader = get_reader(slide.source_path)
    # Pick a textured region, without using any evaluation or training images.
    def patch(u, v):
        x = max(0, int(slide.width0*u)-size//2)
        y = max(0, int(slide.height0*v)-size//2)
        rgb = reader.read_region(x, y, size, size, 0)
        return float(rgb.std()), x, y, rgb

    _, x, y, rgb = max((patch(u, v) for u, v in [(.5,.5), (.35,.4), (.65,.6)]), key=lambda item:item[0])
    if rgb.shape != (size, size, 3):
        raise AppError("INVALID_PATCH", "演示切片尺寸不足，请另选切片", 422)
    arr = rgb.astype(np.float32)/255
    if adapter in {"pathmnist_resnet18", "bci_generator"}:
        arr = arr*2-1
    elif adapter not in {"shg_generator", "hovernext", "lung_unet"}:
        arr = (arr-np.asarray(IMAGENET_MEAN))/np.asarray(IMAGENET_STD)
    output = model(torch.tensor(arr.transpose(2,0,1)[None], dtype=torch.float32))
    if tuple(output.shape) != expected or not torch.isfinite(output).all():
        raise AppError("INVALID_PREVIEW", "预置演示样本推理结果无效", 422)
    out = output[0]
    data = dict(model_version_id=release.model_version_id, slide_id=slide.id, title=title or slide.name,
                synthetic=bool({"合成示例","synthetic"} & set(slide.tags or [])),
                x=x, y=y, size=size, image=png(rgb), scores=[],
                tensor_sha256=hashlib.sha256(out.contiguous().numpy().tobytes()).hexdigest())
    if adapter in {"shg_generator", "bci_generator"}:
        image = out[0] if adapter == "shg_generator" else (out.permute(1,2,0)+1)/2
        data["prediction"] = png((image.clamp(0,1)*255).round().byte().numpy())
    elif adapter in {"hovernext","lung_unet"}:
        palette = np.array([[245,245,245],[67,92,202],[227,95,83],[238,168,50],
                            [157,72,171],[57,162,208],[181,73,120],[92,77,146]], dtype=np.uint8)
        if adapter == "hovernext":
            mask = (out[5:].argmax(0)*(out[2:5].argmax(0)!=0)).numpy()
            labels = ["background", *labels]
        else:
            mask = out.argmax(0).numpy()
        data["prediction"] = png(palette[mask])
        data["scores"] = [dict(label=name, value=float((mask==i).mean()),
                               color="#" + bytes(palette[i]).hex()) for i,name in enumerate(labels)]
    else:
        data["scores"] = [dict(label=k, value=v) for k,v in zip(labels,out.softmax(0).tolist())]
    return data
