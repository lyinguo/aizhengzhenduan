"""Register the actual configured research backends, without fabricating deployments."""
from functools import lru_cache
from pathlib import Path
import hashlib
import httpx
from sqlalchemy import select
from app.core.config import get_settings
from app.models.entities import MLModel, ModelVersion, Job
from app.services.analysis import shg, virtual_stain, fine_tissue, hovernext


@lru_cache(maxsize=32)
def _digest(path, size, mtime):
    digest=hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda:stream.read(1024*1024),b""):digest.update(block)
    return digest.hexdigest()


def contracts(settings):
    profile=hovernext.CONTRACTS.get(settings.hovernext_profile)
    result=[
        {"key":"virtual-shg","name":"UW-LOCI residual SHG generator","task":"image-to-image","kind":"virtual_shg","algorithm":"uw-loci-shg@native128-linear96-v1","path":settings.shg_weights_path,"sha":shg.WEIGHTS_SHA256,"source":shg.SOURCE,"license":"License unspecified","note":shg.NOTE},
        {"key":"virtual-her2","name":"BCI Attention-U-Net","task":"image-to-image","kind":"virtual_her2","algorithm":"bci-attention-unet32@1.0.0","path":settings.her2_weights_path,"sha":virtual_stain.WEIGHTS_SHA256,"source":virtual_stain.SOURCE,"license":"BSD-3-Clause code; non-commercial research weights","note":virtual_stain.NOTE},
        {"key":"pathmnist-resnet18","name":"MedMNIST PathMNIST ResNet18 28 seed1","task":"classification","kind":"fine_tissue","algorithm":"pathmnist-resnet18-28@1","path":settings.fine_tissue_weights_path,"sha":fine_tissue.WEIGHTS_SHA256,"source":"https://zenodo.org/records/7782114","license":"CC BY 4.0","note":fine_tissue.NOTE},
        {"key":"lung-resnet18-unet","name":"Lamina Lung ResNet18 U-Net research baseline","task":"segmentation","kind":"lung_segmentation","algorithm":"lamina-lung-resnet18-unet-v1@native128-overlap96-v1","path":settings.lung_weights_path,"sha":settings.lung_weights_sha256,"source":"https://wsss4luad.grand-challenge.org/","license":"Independently trained weights; training data CC BY 4.0","note":"研究基线；已知08样例655个真实肿瘤像素漏检，未通过可靠肺癌识别验收。"},
    ]
    if profile and settings.hovernext_base_url:
        name=hovernext.PROFILES[profile[0]][0]
        result.append({"key":"hovernext-"+settings.hovernext_profile,"name":"HoVer-NeXt "+("Lizard-Mitosis tiny" if settings.hovernext_profile=="lizard-mitosis" else "PanNuke tiny"),"task":"instance","kind":"nuclei_segmentation","algorithm":"hovernext-"+name+"@cpu256-center224-v1","path":None,"sha":profile[0],"service":settings.hovernext_base_url,"profile":settings.hovernext_profile,"source":"https://zenodo.org/records/10635618","license":"GPL-3.0-only code; CC BY-NC-SA 4.0 weights","note":"类别与像素尺度由实际配置检查点决定；当前细胞结果不代表其他器官准确率已验收。"})
    return result


def resource_status(contract):
    if contract.get("service"):
        try:
            response=httpx.get(contract["service"].rstrip("/")+"/health",timeout=5);response.raise_for_status();payload=response.json()
            matched=payload.get("weights_sha256")==contract["sha"] and payload.get("profile")==contract["profile"]
            return matched,"service-identity" if matched else "service-identity-mismatch"
        except (httpx.HTTPError,ValueError):return False,"service-unavailable"
    path=Path(contract["path"]) if contract.get("path") else None
    if not path or not path.is_file():return False,"weights-missing"
    try:
        info=path.stat();matched=_digest(str(path),info.st_size,info.st_mtime_ns)==contract["sha"]
        return matched,"weights-sha256" if matched else "weights-sha256-mismatch"
    except OSError:return False,"weights-unreadable"


def sync_runtime_registry(db):
    settings=get_settings()
    if not settings.research_models_enabled:return []
    registered=[]
    for item in contracts(settings):
        model=db.scalar(select(MLModel).where(MLModel.key==item["key"]))
        if not model:
            model=MLModel(key=item["key"],name=item["name"],task=item["task"],framework="pytorch",trainable=False,is_pretrained=True)
            db.add(model);db.flush()
        model.name=item["name"];model.task=item["task"];model.trainable=False
        model.source_url=item["source"];model.license=item["license"];model.description=item["note"]
        version=db.scalar(select(ModelVersion).where(ModelVersion.model_id==model.id,ModelVersion.version==item["algorithm"]))
        if not version:
            version=ModelVersion(model_id=model.id,version=item["algorithm"],source="trained" if item["kind"]=="lung_segmentation" else "pretrained")
            db.add(version);db.flush()
        available,verification=resource_status(item)
        evidence=None
        for job in db.scalars(select(Job).where(Job.kind==item["kind"],Job.state=="succeeded").order_by(Job.created_at.desc()).limit(64)):
            summary=job.result_json or {}
            if matches_version(job.kind, summary, item["algorithm"]) and (summary.get("model") or {}).get("weights_sha256")==item["sha"]:
                evidence=job.id;break
        runtime={"managed_by":"runtime-registry-v1","kind":item["kind"],"algorithm_version":item["algorithm"],"available":available,"verification":verification,"expected_weights_sha256":item["sha"],"last_inference_job":evidence,"backend":"http-service" if item.get("service") else "worker-python","clinical_validation":False}
        version.weights_path=item.get("path");version.weights_sha256=item["sha"] if available else None
        version.status="ready" if available else "unavailable"
        version.params_json={**(version.params_json or {}),"runtime":runtime,"research_only":True}
        version.notes=item["note"]
        registered.append(version.id)
    db.flush()
    return registered


def matches_version(kind, summary, algorithm):
    actual = summary.get("algorithm_version")
    if kind in ("virtual_shg", "virtual_her2"):
        shg_model = kind == "virtual_shg"
        base = "uw-loci-shg@native128-linear96-v1" if shg_model else "bci-attention-unet32@1.0.0"
        stream = summary.get("streaming") or {}
        scale = stream.get("downsample")
        mode = "shg-direct-v1" if shg_model else "her2-direct-v1"
        if (algorithm == base and stream.get("inference_mode") == mode and type(scale) is int
                and scale in (1,2,4,8,16,32,64,128)):
            return actual == base.split("@")[0] + f"@direct-{scale}x-v1"
    # Algorithm and checkpoint are separate. A wider field is an inference
    # setting of the same checkpoint, but only accept a complete, known variant.
    if kind == "nuclei_segmentation" and isinstance(actual, str) and isinstance(algorithm, str):
        suffix = "@cpu256-center224-v1"
        if algorithm.endswith(suffix) and actual == algorithm[:-len(suffix)] + "@direct224-v1":
            model = summary.get("model") or {}
            return ((summary.get("direct_inputs") or {}).get("mode") == "direct-input-v1"
                    and model.get("retained_center") == 224 and model.get("patch_size") == 256)
        if algorithm.endswith(suffix) and actual == algorithm[:-len(suffix)] + "@cuda512-deep2-center448-v1":
            model = summary.get("model") or {}
            return (model.get("feature_downsample") == 2 and model.get("patch_size") == 512
                    and model.get("retained_center") == 448)
        return actual == algorithm or actual == algorithm.replace("@cpu256-", "@cuda256-")
    return actual == algorithm


def bind_result_version(db, job, summary):
    model=summary.get("model") or {}
    if not isinstance(model, dict):  # patch index/search store an embedder name
        return
    if model.get("version_id") and db.get(ModelVersion,model["version_id"]):
        job.model_version_id=model["version_id"];return
    digest=model.get("weights_sha256")
    if not digest:return
    for version in db.scalars(select(ModelVersion).where(ModelVersion.weights_sha256==digest)):
        runtime=(version.params_json or {}).get("runtime") or {}
        if runtime.get("kind")==job.kind and matches_version(job.kind, summary, runtime.get("algorithm_version")):
            job.model_version_id=version.id;return
