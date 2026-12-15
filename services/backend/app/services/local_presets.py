"""Local-only packages for the five existing presets. Never execute directory code."""
from datetime import datetime, timezone
from hashlib import sha256
from importlib import metadata
from io import BytesIO
import httpx
import json
import os
from pathlib import Path
import re
from threading import Lock

from packaging.requirements import Requirement, InvalidRequirement
from sqlalchemy import select
from app.core.config import get_settings
from app.core.errors import AppError
from app.core.security import sha256_file
from app.models.entities import MLModel, ModelVersion
from app.models.lifecycle import LocalPreset

CLASSIFICATION = {"tissue_semantic", "tumor_heatmap"}
KINDS = CLASSIFICATION | {"virtual_shg", "virtual_her2", "nuclei_segmentation"}
WEIGHT = "pretrained/model.pth"
SAMPLE = "test.png"
LOCK = Lock()
DEPENDENCIES = ["torch>=2.5", "torchvision>=0.20", "numpy>=1.26", "Pillow>=10.4"]


def root():
    return get_settings().models_path / "presets"


def template(stage):
    return f'#!/bin/sh\nset -eu\nexec python -m app.services.local_presets {stage} "$(dirname "$0")"\n'


def target(db, kind):
    if kind not in KINDS:
        raise AppError("UNKNOWN_PRESET", "不支持此预置模型", 404)
    if kind in CLASSIFICATION:
        from app.services.inference import active_deployment
        dep = active_deployment(db, device="cpu")
        version = db.get(ModelVersion, dep.model_version_id) if dep else None
        if not version or (version.params_json or {}).get("dataset_revision_id"):
            raise AppError("PRESET_MISSING", "未找到已配置的基础分类器", 409)
        digest = version.weights_sha256
        if not digest and version.weights_path and Path(version.weights_path).is_file():
            digest = sha256_file(version.weights_path)
        if not digest:
            raise AppError("PRESET_MISSING", "原始分类器缺少可信权重摘要", 409)
        model = db.get(MLModel, version.model_id)
    else:
        from app.services.runtime_registry import contracts
        settings = get_settings()
        entry = next((c for c in contracts(settings) if c["kind"] == kind), None)
        if not settings.research_models_enabled or not entry:
            raise AppError("PRESET_DISABLED", "服务器未启用此研究模型", 409)
        model = db.scalar(select(MLModel).where(MLModel.key == entry["key"]))
        version = db.scalar(select(ModelVersion).where(
            ModelVersion.model_id == model.id, ModelVersion.version == entry["algorithm"]
        )) if model else None
        digest = entry["sha"]
    if not version or version.status == "archived":
        raise AppError("PRESET_MISSING", "未登记有效的预置模型版本", 409)
    return version, {"kind": kind, "model": model.key, "version": version.version,
                     "weights": WEIGHT, "sha256": digest, "test_image": SAMPLE}


def describe(db, kind):
    version, spec = target(db, kind)
    row = db.get(LocalPreset, kind)
    if row and row.version_id != version.id:
        row = None
    from app.services.model_editions import version_identities
    return {**version_identities(db, [version.id], public=True).get(version.id, {}),
            "version_id": version.id, "version": version.version, "model": spec["model"],
            "root": str(root()), "directory": row.directory if row else str(root() / kind),
            "checked_at": row.checked_at.isoformat() + "Z" if row else None,
            "evidence": row.evidence if row else None}


def package_path(directory):
    base = root()
    folder = Path(directory)
    if (not folder.is_absolute() or folder.parent != base
            or not re.fullmatch(r"[A-Za-z0-9_\-\u4e00-\u9fff][A-Za-z0-9._\-\u4e00-\u9fff]{0,127}", folder.name)):
        raise ValueError(f"请填写 {base} 下的一级本地目录，禁止网址和跨目录路径")
    if base.is_symlink() or folder.is_symlink():
        raise ValueError("模型目录不能使用符号链接")
    if not folder.is_dir():
        if folder.exists():
            raise ValueError(f"模型路径不是目录 {folder}")
        raise ValueError(f"模型目录不存在或不可访问 {folder}")
    mode = folder.stat().st_mode
    if not os.access(folder, os.R_OK | os.X_OK) or not mode & 0o444 or not mode & 0o111:
        raise ValueError(f"模型目录缺少读取权限 {folder}")
    return folder


def inspect_package(directory, spec, *, file_hash=None):
    folder = package_path(directory)
    errors = []
    if (folder / "pretrained").is_dir() and not (folder / "pretrained").stat().st_mode & 0o111:
        raise ValueError("pretrained 缺少目录访问权限")
    if (folder / "pretrained").is_symlink():
        raise ValueError("pretrained 不能使用符号链接")
    for name in ("deploy.sh", "test.sh", "config.yaml", WEIGHT, SAMPLE):
        path = folder / name
        if path.is_symlink() or not path.is_file():
            errors.append(f"缺少普通文件 {name}（禁止符号链接）")
            continue
        size = path.stat().st_size
        if not os.access(path, os.R_OK) or not path.stat().st_mode & 0o444:
            errors.append(f"没有读取权限 {name}")
        elif not size or size > (512*1024**2 if name == WEIGHT else 1024**2 if name == SAMPLE else 16384):
            errors.append(f"文件为空或尺寸超限 {name}")
        elif name.endswith(".sh"):
            if not os.access(path, os.X_OK):
                errors.append(f"没有执行权限 {name}")
            if path.read_bytes() != template(path.stem).encode():
                errors.append(f"{name} 与平台离线脚本模板不符")
    if errors:
        raise ValueError("；".join(errors))
    import yaml
    try:
        config = yaml.safe_load((folder / "config.yaml").read_text(encoding="utf8"))
    except yaml.YAMLError as exc:
        raise ValueError("config.yaml 解析失败，请检查 YAML 格式") from exc
    if not isinstance(config, dict):
        raise ValueError("config.yaml 必须为配置对象")
    for name, expected in spec.items():
        if config.get(name) != expected:
            errors.append(f"config.yaml 缺少或不匹配 {name}（应为 {expected}）")
    if set(config) - set(spec) - {"dependencies"}:
        errors.append("config.yaml 有未支持字段，禁止外部下载配置")
    deps = config.get("dependencies")
    if not isinstance(deps, list) or not deps or not all(isinstance(v, str) for v in deps):
        errors.append("config.yaml 缺少有效的 dependencies 依赖列表")
        deps = []
    packages = {}
    for text in DEPENDENCIES + deps:
        try:
            req = Requirement(text)
            if req.url or req.marker or req.extras:
                raise InvalidRequirement()
            actual = metadata.version(req.name)
            packages[req.name] = actual
            if not req.specifier.contains(actual, prereleases=True):
                errors.append(f"依赖版本不满足 {text}，当前 {actual}")
        except metadata.PackageNotFoundError:
            errors.append(f"缺少本地依赖 {text}")
        except InvalidRequirement:
            errors.append("依赖必须为本地包名和版本约束")
    if errors:
        raise ValueError("；".join(dict.fromkeys(errors)))
    if (file_hash or sha256_file)(str(folder / WEIGHT)) != spec["sha256"]:
        raise ValueError(f"{WEIGHT} SHA-256 与登记版本不匹配")
    return folder, packages


def check_cells(folder, png, digest):
    from app.services.analysis.hovernext import validate_prediction
    url = get_settings().hovernext_base_url.rstrip("/")
    if url not in {"http://hovernext:8000", "http://hovernext-lizard:8000"}:
        raise ValueError("仅支持本机容器网络内的 HoVer-NeXt 服务")
    response = httpx.post(url + "/infer", content=png, params={"preset": folder.name},
                          timeout=45, trust_env=False, follow_redirects=False)
    if response.status_code != 200:
        raise ValueError(f"本地细胞服务加载或测试失败 HTTP {response.status_code}，请检查目录挂载和依赖")
    data = response.json()
    if data.get("preset") != folder.name or data["model"]["weights_sha256"] != digest:
        raise ValueError("细胞服务未确认选定的本地权重目录及摘要")
    cells = validate_prediction(data, 256, 256)
    return {"instances": len(cells), "classes": len(data["types"]),
            "output_sha256": sha256(json.dumps(cells, sort_keys=True).encode()).hexdigest()}


def smoke(version, spec, folder):
    import numpy as np
    from PIL import Image, UnidentifiedImageError
    png = (folder / SAMPLE).read_bytes()
    try:
        image_file = Image.open(BytesIO(png))
    except UnidentifiedImageError as exc:
        raise ValueError("test.png 无法读取") from exc
    with image_file as image:
        if image.format != "PNG" or image.size != (256, 256):
            raise ValueError("test.png 必须为 256×256 的 PNG 图像")
        rgb = np.asarray(image.convert("RGB"))
    kind = spec["kind"]
    path = str(folder / WEIGHT)
    if kind == "nuclei_segmentation":
        return check_cells(folder, png, spec["sha256"])
    if kind in CLASSIFICATION:
        from app.services.inference import load_bundle
        bundle, labels, _ = load_bundle(version, "cpu", local_path=path)
        values = bundle.predict_proba([rgb])
        if values.shape != (1, len(labels)) or not np.isclose(values.sum(), 1):
            raise ValueError("分类概率输出无效")
        if kind == "tumor_heatmap":
            if "tumor" not in labels:
                raise ValueError("分类器缺少 tumor 标签")
            values = values[:, labels.index("tumor")]
    else:
        from app.services.analysis import shg, virtual_stain
        provider = shg if kind == "virtual_shg" else virtual_stain
        model = provider.load_generator(path, "cpu")
        values = provider.predict(model, rgb, "cpu")
        if values.shape != ((256, 256) if kind == "virtual_shg" else rgb.shape):
            raise ValueError("生成图像尺寸不匹配")
    if not np.isfinite(values).all():
        raise ValueError("推理结果含非有限值")
    return {"shape": list(values.shape), "output_sha256": sha256(values.tobytes()).hexdigest()}


def load(db, kind, directory, version_id, actor, *, save=True):
    from app.core.deps import record_audit
    version, spec = target(db, kind)
    if version.id != version_id:
        raise AppError("PRESET_CHANGED", "预置版本已变化，请重新打开配置", 409)
    if not LOCK.acquire(blocking=False):
        raise AppError("PRESET_BUSY", "正在加载其他模型，请稍后重试", 409)
    try:
        folder, packages = inspect_package(directory, spec)
        output = smoke(version, spec, folder)
        evidence = {"weights_sha256": spec["sha256"], "dependencies": packages,
                    "device": "cpu", "real_forward_pass": True,
                    "sample_sha256": sha256_file(str(folder / SAMPLE)), **output}
        if not save:
            return evidence
        db.merge(LocalPreset(kind=kind, version_id=version.id, directory=str(folder),
                             evidence=evidence, checked_at=datetime.now(timezone.utc).replace(tzinfo=None)))
        record_audit(db, actor_id=actor, action="model.local.load", resource_type="model_version",
                     resource_id=version.id, detail={"kind": kind, "directory": str(folder), **evidence})
        db.commit()
        return describe(db, kind)
    except (ValueError, OSError, ImportError, RuntimeError, KeyError, httpx.HTTPError, EOFError) as exc:
        raise AppError("LOCAL_LOAD_FAILED", f"加载检查失败，未更改配置。{str(exc)[:700]}", 422) from exc
    finally:
        LOCK.release()


def selected_path(db, kind, version_id=None, *, file_hash=None):
    if kind not in KINDS:
        return None
    row = db.get(LocalPreset, kind)
    if not row or (version_id and version_id != row.version_id):
        return None
    version, spec = target(db, kind)
    if version.id != row.version_id:
        return None
    if spec["sha256"] != row.evidence["weights_sha256"]:
        raise ValueError("预置权重已变化，请重新执行本地加载检查")
    folder, _ = inspect_package(row.directory, spec, file_hash=file_hash)
    return str(folder / WEIGHT)


def prepare(db, kind, weights, sample):
    """Server operator only. Package an already registered local checkpoint."""
    _, spec = target(db, kind)
    if not weights.is_file() or sha256_file(str(weights)) != spec["sha256"]:
        raise ValueError(f"源文件缺失或权重摘要不匹配 {weights}")
    from PIL import Image
    import shutil
    folder = root() / kind
    folder.mkdir(parents=True, exist_ok=False)
    (folder / "pretrained").mkdir()
    shutil.copyfile(weights, folder / WEIGHT)
    with Image.open(sample) as image:
        image.convert("RGB").resize((256, 256)).save(folder / SAMPLE)
    (folder / "config.yaml").write_text(json.dumps({**spec, "dependencies": DEPENDENCIES}, indent=2))
    for stage in ("deploy", "test"):
        script = folder / (stage + ".sh")
        script.write_text(template(stage))
        script.chmod(0o755)
    return folder


if __name__ == "__main__":
    import argparse
    from app.core.db import SessionLocal
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["prepare", "deploy", "test"])
    parser.add_argument("path")
    parser.add_argument("--weights", type=Path)
    parser.add_argument("--sample", type=Path)
    args = parser.parse_args()
    with SessionLocal() as session:
        if args.action == "prepare":
            if not args.sample or not args.weights:
                parser.error("prepare requires --weights and --sample")
            print(prepare(session, args.path, args.weights, args.sample))
        else:
            directory = package_path(args.path)
            kind = next((k for k in KINDS if k == directory.name), None)
            if kind is None:
                import yaml
                config = directory / "config.yaml"
                if config.is_symlink() or not config.is_file() or config.stat().st_size > 16384:
                    parser.error("invalid config.yaml")
                kind = yaml.safe_load(config.read_text())["kind"]
            print(load(session, kind, args.path, target(session, kind)[0].id, None,
                       save=args.action == "deploy"))
