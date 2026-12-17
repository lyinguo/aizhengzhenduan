"""Format v2 for bulk imports. Labels and targets follow the actual task."""
import re
from pathlib import Path
from PIL import Image
from sqlalchemy import select
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.entities import MLModel, ModelVersion
from app.models.lifecycle import ModelProfile

NAMES = {"tissue_semantic": "组织分析", "virtual_shg": "虚拟SHG成像",
         "nuclei_segmentation": "细胞核分析", "virtual_her2": "HER2虚拟染色",
         "tumor_heatmap": "肿瘤分析"}
TARGET = {"paired_image": "paired_image", "segmentation": "mask", "instance": "annotation",
          "classification": "label"}
FORMATS = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".tif": "TIFF",
           ".tiff": "TIFF", ".bmp": "BMP", ".webp": "WEBP"}
SPLITS = ("train", "val", "test")
DEMO_TAG = 'lamina-format-example'
CUSTOM_CLASSES = {"tissue_semantic", "tumor_heatmap"}


def labels(schema):
    if not isinstance(schema, list) or len(schema) > 500:
        raise ValueError("类别须为最多 500 项的列表")
    keys = []
    for value in schema:
        key = value.get("key") if isinstance(value, dict) else value
        if type(key) not in (str, int) or not 0 < len(str(key).strip()) <= 64 or str(key) != str(key).strip():
            raise ValueError("每个类别须填写 1 至 64 字的 key，去掉首尾空格")
        if str(key) in keys:
            raise ValueError(f"类别 {key} 重复，请保留一个")
        keys.append(str(key))
    return keys


def preset_labels(db):
    from app.services.analysis.hovernext import CONTRACTS, PROFILES
    from app.services.analysis.fine_tissue import LABELS
    from app.services.inference import active_deployment
    dep = active_deployment(db, device="cpu")
    version = db.get(ModelVersion, dep.model_version_id) if dep else None
    classes = ((version.params_json or {}).get("labels") or []) if version else []
    cell_types = PROFILES[CONTRACTS[get_settings().hovernext_profile][0]][1]
    classes = classes or ["normal", "tumor"]
    return {"tissue_semantic": classes, "tumor_heatmap": classes,
            "nuclei_segmentation": cell_types, "fine_tissue": LABELS,
            "lung_segmentation": ["0", "1", "2", "3"]}


def check_image(path, *, target=None):
    with Image.open(path) as image:
        if FORMATS.get(Path(path).suffix.lower()) != image.format:
            raise ValueError("扩展名与文件内容不符，请重新导出 PNG、JPEG、TIFF、BMP 或 WebP")
        if image.width * image.height > get_settings().raster_import_max_pixels:
            raise ValueError("图片过大，请先提取图块或按 WSI 导入")
        if getattr(image, "n_frames", 1) != 1:
            raise ValueError("多页图像请按 WSI 导入或拆分为单张图片")
        if target == "virtual_shg" and image.mode not in ("L", "I;16", "I;16B", "I", "F"):
            raise ValueError("SHG 目标图应为单通道强度图，请以原始单通道导出")
        if target in ("rgb", "virtual_her2") and image.mode != "RGB":
            raise ValueError("请提供三通道 RGB 图像")
        example_kind = image.info.get(DEMO_TAG)
        image.verify()
        return example_kind


def classification_labels(manifest):
    """Read supplied labels only. Never infer a diagnosis from pixels or file names."""
    samples = manifest.get("samples")
    if not isinstance(samples, list) or not 1 <= len(samples) <= 5000:
        raise ValueError("manifest.json 应包含 1 至 5000 个样本")
    declared = labels(manifest.get("classes", []))
    allowed, observed = set(declared), set()
    for index, row in enumerate(samples, 1):
        if not isinstance(row, dict):
            raise ValueError(f"manifest.json 第 {index} 个样本应为对象")
        where = f"第 {index} 个样本（{str(row.get('image', '缺少图片路径'))[:100]}）"
        key = row.get("label")
        if not isinstance(key, str) or not key.strip():
            raise ValueError(f"{where} 缺少 label，请填写该图片的类别")
        if key.strip() != key or len(key) > 64:
            raise ValueError(f"{where} 的 label 须为 1 至 64 字且首尾无空格")
        if allowed and key not in allowed:
            raise ValueError(f"{where} 的 label「{key}」未列入 classes，请核对标注或类别表")
        observed.add(key)
    return declared or labels(sorted(observed))


def parse_manifest(manifest, profile, task, existing):
    if not isinstance(manifest, dict) or not isinstance(manifest.get("samples"), list) or not manifest["samples"]:
        raise ValueError("manifest.json 缺少非空 samples 数组，请使用当前任务模板")
    samples = manifest["samples"]
    if len(samples) > 5000:
        raise ValueError("manifest.json 超过 5000 个样本，请分批导入")
    info = profile.source_info or {}
    strict = info.get("format_version") == 2 or "schema_version" in manifest and manifest["schema_version"] != 1
    if strict:
        required = {"schema_version": 2, "kind": profile.kind, "data_type": profile.data_type,
                    "version": info.get("draft_version", "v1")}
        for field, expected in required.items():
            if manifest.get(field) != expected:
                raise ValueError(f"manifest.json 的 {field} 应为 {expected}，请重新下载本数据集模板")
        origin = manifest.get("provenance", {})
        if not isinstance(origin, dict):
            raise ValueError("manifest.json 的 provenance 应为对象")
        for key in ("source", "license"):
            value = origin.get(key, "")
            if not isinstance(value, str) or (info.get(key) and value != info[key]):
                raise ValueError(f"manifest.json 的 provenance.{key} 与数据集记录不符，请重新下载模板")
        if labels(manifest.get("classes")) != labels(profile.label_schema):
            raise ValueError("manifest.json 的 classes 与数据集不一致，请按模板填写类别")
    seen = dict(existing)
    used = {}
    for i, entry in enumerate(samples, 1):
        where = f"manifest.json 第 {i} 个样本"
        if not isinstance(entry, dict):
            raise ValueError(where + " 应为对象")
        filename = entry.get("image")
        if not isinstance(filename, str) or not filename:
            raise ValueError(where + " 缺少 image，请填写图片相对路径")
        where += f"（{filename}）"
        sample_id = entry.get("id")
        if strict or sample_id is not None:
            if not isinstance(sample_id, str) or not re.fullmatch(r"[\w.-]{1,128}", sample_id):
                raise ValueError(where + " 缺少有效 id，请填写不超过 128 字的唯一编号")
            if sample_id in seen:
                raise ValueError(where + f" 的 id {sample_id} 与 {seen[sample_id]} 重复，请分配唯一编号")
            seen[sample_id] = filename
        if len(str(entry.get("label", ""))) > 64 or entry.get("split", "train") not in SPLITS:
            raise ValueError(where + " 标签不能超过 64 字，split 须为 train、val 或 test")
        if not strict:
            continue
        if not isinstance(entry.get("group_id"), str) or not 0 < len(entry["group_id"].strip()) <= 128:
            raise ValueError(where + " 须填写去标识化来源分组 group_id")
        if "split" not in entry:
            raise ValueError(where + " 缺少 split，请指定 train、val 或 test")
        if entry.get("data_type", profile.data_type) != profile.data_type:
            raise ValueError(where + " 数据类型与当前数据集不一致")
        required = TARGET.get(task)
        if required and (not isinstance(entry.get(required), str) or not entry[required].strip()):
            raise ValueError(where + f" 缺少 {required}，请补齐对应标签或标注路径")
        for key in set(TARGET.values()) - {required}:
            if key in entry:
                raise ValueError(where + f" 多余字段 {key}，请按本任务模板提供标注")
        for key in ["image"] + ([required] if required and required != "label" else []):
            value = entry[key]
            if value in used:
                raise ValueError(where + f" 重复引用 {value}（{used[value]}），请核对图片与标注对应关系")
            used[value] = sample_id
        if task == "instance" and not entry["annotation"].lower().endswith(".json"):
            raise ValueError(where + " 细胞实例标注须为 JSON 文件")
    return strict, used


def annotate_errors(errors, items):
    lookup = {v.id: v for v in items}
    for error in errors:
        item = lookup.get(error.get("sample"))
        if not item:
            continue
        meta = item.meta_json or {}
        error["sample_id"] = meta.get("sample_id") or item.id
        error["filename"] = meta.get("filename") or Path(item.image_path).name
        other = lookup.get(error.get("other"))
        if other:
            error["other_file"] = (other.meta_json or {}).get("filename") or Path(other.image_path).name
        if error.get("asset"):
            error["filename"] = meta.get(error["asset"] + "_name") or error["filename"]
    return errors


def matching(db, profile, report):
    """Separate dataset readiness from training support and fixed checkpoint classes."""
    reasons = []
    if report.get("format_example"):
        reasons.append("合成示例只用于格式校验，请新建数据集上传真实样本。")
    if report.get("state") != "ready":
        reasons.append("请先完成文件、标签和数据划分校验")
    if report.get("contains_wsi"):
        reasons.append("WSI 须先提取带标注的图块")
    if report.get("task") == "classification":
        actual = set(report.get("labels", {}))
        for split, present in report.get("split_labels", {}).items():
            missing = sorted(actual - set(present))
            if missing:
                reasons.append(f"{split} 缺少类别 {', '.join(missing)}，请补充独立来源样本")
    registered = []
    for model, p in db.execute(select(MLModel, ModelProfile).join(
            ModelProfile, ModelProfile.model_id == MLModel.id).where(ModelProfile.kind.in_([profile.kind, "tissue_semantic"] if profile.kind == "tumor_heatmap" else [profile.kind]))):
        contract = p.contract or {}
        problems = list(reasons)
        if not contract.get("training_modes"):
            problems.append("该模型尚未接入训练，仅支持推理或数据管理")
        elif contract.get("labels") and report.get("task") == "classification":
            if set(contract["labels"]) != set(report.get("labels", {})):
                problems.append("此模型的输出类别固定，请选择与当前数据集匹配的模型")
        registered.append({"id": model.id, "name": model.name, "trainable": not problems,
                           "reasons": problems, "size": contract.get("input_size"),
                           "normalization": contract.get("normalization")})
    if not registered and profile.kind == "tumor_heatmap":
        reasons.append("肿瘤分析使用组织分类模型的 tumor 概率。如需训练，请在组织分析中创建含 tumor 的分类数据集")
    elif not registered:
        reasons.append("该类别尚无独立训练模型，请先在模型库登记支持此任务的架构")
    return {"models": registered, "reasons": reasons, "kind": profile.kind,
            "title": NAMES.get(profile.kind), "can_train": any(m["trainable"] for m in registered)}


def preview_png(item, annotated):
    from io import BytesIO
    from PIL import ImageDraw, ImageOps
    import json
    m = item.meta_json or {}
    mask = annotated and m.get("mask_path")
    paired = annotated and m.get("paired_path")
    path = mask or paired or item.image_path
    if m.get("data_type") == "wsi" and path == item.image_path:
        from app.services.slide_io import get_reader, render_thumbnail
        reader = get_reader(str(path))
        meta = reader.metadata()
        image = render_thumbnail(reader, 384).convert("RGB")
        original = meta.width0, meta.height0
    else:
        with Image.open(path) as source:
            original = source.size
            if source.width*source.height > get_settings().raster_import_max_pixels:
                raise ValueError("image too large")
            source.thumbnail((384,384), Image.Resampling.NEAREST if mask else Image.Resampling.BILINEAR)
            if source.mode in ("I;16","I;16B","I","F"):
                import numpy as np
                arr = np.asarray(source, dtype=np.float32)
                arr = (arr-arr.min()) * (255/max(1e-8, float(np.ptp(arr))))
                source = Image.fromarray(arr.astype(np.uint8))
            image = ImageOps.autocontrast(source.convert("L")).convert("RGB") if mask else source.convert("RGB")
    if annotated and m.get("annotation_path"):
        annotation = Path(m["annotation_path"])
        if annotation.stat().st_size > 16*1024**2:
            raise ValueError("annotation too large")
        draw = ImageDraw.Draw(image)
        for row in json.loads(annotation.read_text(encoding="utf-8-sig"))["instances"]:
            points = [(x*image.width/original[0], y*image.height/original[1]) for x,y in row["points"]]
            draw.polygon(points, outline="#2850ef", width=2)
    out = BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()
