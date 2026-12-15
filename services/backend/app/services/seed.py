"""初始化：建表、默认账号、门户内容、开源模型注册表、演示切片与预计算结果。

仅在数据库为空时执行；所有内容都可以在管理后台修改。
"""
from __future__ import annotations

import math
import time
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import Base, engine
from app.core.security import hash_password
from app.models.entities import (
    Annotation,
    AnnotationCategory,
    AnnotationStat,
    CancerType,
    Dataset,
    DatasetItem,
    DemoSlide,
    Deployment,
    Job,
    Membership,
    MLModel,
    ModelVersion,
    Organ,
    PortalSection,
    PortalStat,
    PortalStep,
    Project,
    ShowcaseModel,
    SiteSetting,
    Slide,
    User,
    utcnow,
)
from app.services.analysis import nuclei, semantic, similar, tissue_mask
from app.services.analysis.base import AnalysisContext
from app.services.importer import import_slide
from app.services.model_zoo import ModelNotAvailable, get_sam_predictor
from app.services.synthetic import CLASSES, generate_slide, sample_patches
from app.services.training import TrainConfig, train_classifier

settings = get_settings()

ORGANS = [
    ("LUNG", "肺", "Lung", 19731, [("LUAD", "肺腺癌", "Lung Adenocarcinoma", "TCGA-LUAD"), ("LUSC", "肺鳞癌", "Lung Squamous Cell Carcinoma", "TCGA-LUSC")]),
    ("BREAST", "乳腺", "Breast", 10411, [("BRCA", "乳腺癌", "Breast Cancer", "TCGA-BRCA")]),
    ("STOMACH", "胃", "Stomach", 7920, [("STAD", "胃腺癌", "Gastric Adenocarcinoma", "TCGA-STAD"), ("LXG", "私有胃癌项目", "Private gastric project", "Lamina-gastric")]),
    ("PANCREAS", "胰腺", "Pancreas", 11502, [("PAAD", "胰腺癌", "Pancreatic Cancer", "TCGA-PAAD")]),
    ("LIVER", "肝胆", "Liver & Biliary", 5498, [("LIHC", "肝细胞癌", "Hepatocellular Carcinoma", "TCGA-LIHC"), ("CHOL", "胆管癌", "Cholangiocarcinoma", "TCGA-CHOL")]),
    ("KIDNEY", "肾脏", "Kidney", 2953, [("KIRC", "透明细胞肾癌", "Clear Cell RCC", "TCGA-KIRC"), ("KIRP", "乳头状肾癌", "Papillary RCC", "TCGA-KIRP"), ("KICH", "嫌色细胞肾癌", "Chromophobe RCC", "TCGA-KICH")]),
    ("PROSTATE", "前列腺", "Prostate", 3437, [("PRAD", "前列腺腺癌", "Prostate Adenocarcinoma", "TCGA-PRAD")]),
    ("BLADDER", "膀胱", "Bladder", 1972, [("BLCA", "膀胱尿路上皮癌", "Bladder Urothelial Carcinoma", "TCGA-BLCA")]),
    ("UTERUS", "子宫", "Uterus", 1016, [("UCEC", "子宫内膜癌", "Endometrial Cancer", "TCGA-UCEC")]),
    ("THYROID", "甲状腺", "Thyroid", 1144, [("THCA", "甲状腺癌", "Thyroid Cancer", "TCGA-THCA")]),
]

ANNOTATION_CATEGORIES = [
    ("肿瘤细胞", "Tumor cells"),
    ("肿瘤间质", "Tumor stroma"),
    ("炎症细胞", "Inflammatory cells"),
    ("淋巴细胞", "Lymphocytes"),
    ("浆细胞", "Plasma cells"),
    ("中性粒细胞", "Neutrophils"),
    ("巨噬细胞", "Macrophages"),
    ("坏死组织", "Necrosis"),
    ("纤维组织", "Fibrous tissue"),
    ("肌肉组织", "Muscle"),
    ("脂肪组织", "Adipose tissue"),
    ("正常上皮", "Normal epithelium"),
    ("腺体结构", "Glandular structures"),
    ("血管", "Blood vessels"),
    ("神经组织", "Nerve tissue"),
    ("淋巴管", "Lymphatic vessels"),
    ("出血", "Hemorrhage"),
    ("黏液", "Mucin"),
    ("钙化", "Calcification"),
    ("异物", "Foreign body"),
    ("切片边缘", "Tissue edge"),
    ("空白背景", "Background"),
    ("折叠伪影", "Fold artifact"),
    ("染色伪影", "Staining artifact"),
    ("其他", "Other"),
]

SHOWCASE_MODELS = [
    (
        "tissue",
        "组织前景估计",
        "TISSUE FOREGROUND",
        "tissue_mask",
        "在 16× 下采样网格上估计 H&E 组织前景，输出二值掩膜与采样覆盖率。",
        "tissue_mask@1.0.0",
    ),
    (
        "semantic",
        "组织语义分割",
        "SEMANTIC SEGMENTATION",
        "tissue_semantic",
        "以训练台产出的图块分类模型逐格推理，给出组织类别分布与面积占比。",
        "patch_classifier",
    ),
    (
        "nuclei",
        "细胞核分割与分型",
        "NUCLEI INSTANCE",
        "nuclei_segmentation",
        "使用开源 SAM ViT-B 做实例分割，并按形态学特征分为肿瘤、淋巴、基质等类型。",
        "nuclei_sam@1.0.0",
    ),
    (
        "similar",
        "相似图块检索",
        "SIMILAR PATCHES",
        "similar_patches",
        "用 Phikon-v2 提取 1024 维图块嵌入，在项目内做精确余弦检索并跳回原切片。",
        "similar_patches@1.0.0",
    ),
    (
        "tumor",
        "肿瘤分布热图",
        "TUMOR MAP",
        "tumor_heatmap",
        "以阳性类别概率生成热图，用于观察肿瘤区域的空间分布与异质性。",
        "patch_classifier",
    ),
]

PORTAL_STEPS = [
    ("01", "全景浏览", "在浏览器中缩放、拖动整张切片，缩略导航定位到任意区域。"),
    ("02", "细节探索", "切换五类模型结果，框选 ROI，在 20× 倍率下查看细节。"),
    ("03", "结果揭示", "查看图层、分布统计与 AI 辅助解读，导出可复现的科研记录。"),
    ("04", "原图对照", "使用滑动对比在原图与结果之间逐像素核对。"),
]

SITE_SETTINGS = {
    "brand": {
        "name_zh": settings.app_name,
        "name_en": settings.app_name,
        "tagline": "在浏览器中查看和分析全切片",
        "status_text": "在线演示已就绪",
    },
    "nav": [
        {"label": "介绍", "href": "#introduction"},
        {"label": "数据覆盖", "href": "#coverage"},
        {"label": "标注积累", "href": "#annotations"},
        {"label": "功能演示", "href": "#workspace"},
        {"label": "工作台", "href": "/console"},
    ],
    "hero": {
        "eyebrow": f"{settings.app_name} · 数字病理科研工作台",
        "title": "在浏览器中查看和分析全切片",
        "subtitle": "从多器官组织到细胞尺度，先看清数据覆盖，再亲手体验分析流程。",
        "cta_primary": {"label": "打开示例切片", "href": "#workspace"},
        "cta_secondary": {"label": "登录工作台", "href": "/console"},
        "note": "真实切片 · 预计算结果 · 即刻交互",
    },
    "footer": {
        "text": f"{settings.app_name} · 让病理洞察清晰可见",
        "copyright": f"© 2026 {settings.app_name}",
        "disclaimer": "本站输出仅供科研与教学使用，不构成诊断意见。",
        "data_note": "器官与癌种覆盖采用公开项目名称；标注实例为平台样例数据，训练数据概览与可体验的演示样本分别展示。",
    },
}


def create_schema() -> None:
    Base.metadata.create_all(bind=engine)


def seed_all(db: Session) -> None:
    if db.scalar(select(func.count(User.id))) > 0:
        return
    started = time.monotonic()
    print("[seed] 初始化数据库内容…", flush=True)

    admin = User(
        username=settings.default_admin_username,
        password_hash=hash_password(settings.default_admin_password),
        full_name="部署管理员",
        email="admin@lamina.local",
        is_superuser=True,
    )
    researcher = User(
        username="researcher",
        password_hash=hash_password("Lamina@2026"),
        full_name="示例研究员",
        email="researcher@lamina.local",
    )
    db.add_all([admin, researcher])
    db.flush()

    demo_project = Project(name="演示项目", description="公开演示切片与预计算结果", is_demo=True)
    research_project = Project(name="默认研究项目", description="用于上传切片与运行分析")
    db.add_all([demo_project, research_project])
    db.flush()
    db.add_all(
        [
            Membership(project_id=demo_project.id, user_id=admin.id, role="admin"),
            Membership(project_id=demo_project.id, user_id=researcher.id, role="researcher"),
            Membership(project_id=research_project.id, user_id=admin.id, role="admin"),
            Membership(project_id=research_project.id, user_id=researcher.id, role="researcher"),
        ]
    )

    _seed_portal(db)
    _seed_models(db)
    db.commit()

    slide = _seed_demo_slide(db, demo_project, admin)
    dataset = _seed_sample_dataset(db, research_project, admin, slide)
    version = _seed_trained_model(db, dataset, admin)
    if settings.precompute_demo_results and version is not None:
        _seed_demo_results(db, slide, demo_project, admin, version)
    db.commit()
    print(f"[seed] 完成，用时 {time.monotonic() - started:.1f}s", flush=True)


def _seed_portal(db: Session) -> None:
    for key, value in SITE_SETTINGS.items():
        db.add(SiteSetting(key=key, value_json=value))

    sections = [
        ("hero", "在浏览器中查看和分析全切片", "从多器官组织到细胞尺度，先看清数据覆盖，再亲手体验分析流程。", None, "打开示例切片", "#workspace", 0),
        ("stats", "数据与能力概览", "器官方向、癌种覆盖、标注类别与模型能力一览。", None, None, None, 1),
        ("coverage", "看见覆盖，也看见积累", "选择器官查看癌种覆盖，图表与列表联动。", "覆盖范围以公开项目名称标注，私有项目单独标记。", None, None, 2),
        ("annotations", "有效标注实例", "按器官统计的标注实例分布，点击环形图或条目可联动高亮。", "标注实例为平台样例数据，用于演示统计口径。", None, None, 3),
        ("models", "同一切片，五重洞察", "切换模型结果、框选 ROI、调用 AI 辅助解读。", None, "开始体验", "#workspace", 4),
        ("workflow", "从数据基础到真实切片", "导入切片 → 圈选区域 → 复核分析 → 导出记录。", None, None, None, 5),
        ("deploy", "私有化部署", "单台 Linux 主机即可运行，数据库与模型权重全部本地化。", "使用 Docker Compose 一键启动，支持 CPU 与 CUDA 两种分析配置。", None, None, 6),
    ]
    for key, title, subtitle, body, cta_label, cta_href, order in sections:
        db.add(
            PortalSection(
                key=key,
                title=title,
                subtitle=subtitle,
                body=body,
                cta_label=cta_label,
                cta_href=cta_href,
                order_index=order,
            )
        )

    stats = [
        ("器官方向", "10", "类", "覆盖主要实体瘤器官"),
        ("癌种与项目覆盖", "14+1", "个", "公开项目与 1 个私有项目"),
        ("有效标注类别", "25", "类", "组织与细胞形态类别"),
        ("标注实例", "65,584", "个", "样例统计口径"),
        ("可体验模型", "5", "个", "开源模型与自训练模型"),
    ]
    for idx, (label, value, unit, note) in enumerate(stats):
        db.add(PortalStat(label=label, value=value, unit=unit, note=note, order_index=idx))

    for idx, (code, name_zh, name_en, instances, cancers) in enumerate(ORGANS):
        organ = Organ(code=code, name_zh=name_zh, name_en=name_en, order_index=idx)
        db.add(organ)
        db.flush()
        db.add(AnnotationStat(organ_id=organ.id, instances=instances, categories=len(ANNOTATION_CATEGORIES), as_of="2026-12"))
        for cidx, (ccode, cname, cname_en, cohort) in enumerate(cancers):
            db.add(
                CancerType(
                    organ_id=organ.id,
                    code=ccode,
                    name_zh=cname,
                    name_en=cname_en,
                    cohort=cohort,
                    is_private=ccode == "LXG",
                    order_index=cidx,
                )
            )

    for idx, (name, name_en) in enumerate(ANNOTATION_CATEGORIES):
        db.add(
            AnnotationCategory(
                name=name,
                name_en=name_en,
                instances=max(120, 6584 - idx * 213),
                order_index=idx,
            )
        )

    for idx, (key, title, badge, kind, description, version) in enumerate(SHOWCASE_MODELS):
        db.add(
            ShowcaseModel(
                key=key,
                title=title,
                subtitle=version,
                badge=badge,
                description=description,
                kind=kind,
                order_index=idx,
            )
        )

    for idx, (no, title, description) in enumerate(PORTAL_STEPS):
        db.add(PortalStep(step_no=no, title=title, description=description, order_index=idx))


def _seed_models(db: Session) -> None:
    db.add_all(
        [
            MLModel(
                key="tissue-classifier",
                name="组织图块分类器（可训练）",
                task="classification",
                framework="pytorch",
                source_repo="pytorch/vision",
                source_url="https://download.pytorch.org/models/resnet18-f37072fd.pth",
                license="BSD-3-Clause",
                description="以 torchvision ResNet18 为骨干的图块分类模型，可在训练台中微调并部署为推理服务。",
                is_pretrained=True,
                trainable=True,
            ),
            MLModel(
                key="sam-vit-b",
                name="SAM ViT-B",
                task="instance",
                framework="pytorch",
                source_repo="facebookresearch/segment-anything",
                source_url="https://dl.fbaipublicfiles.com/segment_anything/sam_vit_b_01ec64.pth",
                license="Apache-2.0",
                description="通用实例分割模型，用于细胞核实例分割的提示式推理。",
                is_pretrained=True,
                trainable=False,
            ),
            MLModel(
                key="phikon-v2",
                name="Phikon-v2",
                task="embedding",
                framework="pytorch",
                source_repo=settings.phikon_repo,
                source_url=f"https://huggingface.co/{settings.phikon_repo}",
                license="见模型卡（非商业）",
                description="病理图块基础模型，输出 1024 维 CLS 特征，用于相似图块检索。",
                is_pretrained=True,
                trainable=False,
            ),
        ]
    )


def _seed_demo_slide(db: Session, project: Project, admin: User) -> Slide:
    slide_dir = settings.slides_path / "demo"
    slide_dir.mkdir(parents=True, exist_ok=True)
    source = slide_dir / "lamina-demo.tif"
    if not source.exists():
        generate_slide(source, width=6001, height=4503, levels=5, mpp=0.25, seed=20261207)
    slide = Slide(
        project_id=project.id,
        created_by=admin.id,
        name="Lamina-DEMO-001 · 合成 H&E",
        tags=["合成示例", "H&E", "演示"],
        state="validating",
        is_demo=True,
        source_path=str(source),
    )
    db.add(slide)
    db.flush()
    import_slide(db, slide)
    db.add(
        DemoSlide(
            slide_id=slide.id,
            title="合成 H&E 示例切片",
            description="程序生成的金字塔 TIFF，含 6 类组织区域、跨瓦片地标与 0.25 µm/px 校准。",
            organ_code="BREAST",
            order_index=0,
        )
    )
    # 预置两个示例 ROI
    db.add_all(
        [
            Annotation(
                slide_id=slide.id,
                project_id=project.id,
                creator_id=admin.id,
                type="rectangle",
                geometry_json={"min_x": 1800.0, "min_y": 1400.0, "max_x": 2800.0, "max_y": 2400.0},
                label="ROI-001 肿瘤区域",
                note="预置示例 ROI，用于演示分析范围",
                color="#F2A03D",
            ),
            Annotation(
                slide_id=slide.id,
                project_id=project.id,
                creator_id=admin.id,
                type="rectangle",
                geometry_json={"min_x": 3600.0, "min_y": 2600.0, "max_x": 4400.0, "max_y": 3400.0},
                label="ROI-002 间质区域",
                note="预置示例 ROI",
                color="#3E8EDE",
            ),
        ]
    )
    db.commit()
    return slide


def _seed_sample_dataset(db: Session, project: Project, admin: User, slide: Slide) -> Dataset:
    dataset = Dataset(
        project_id=project.id,
        name="合成组织六分类样例集",
        description="由合成 H&E 切片按真值类别图采样的图块数据集，用于训练台演示。",
        task_type="classification",
        labels_json=list(CLASSES.keys()),
        source="sample",
        created_by=admin.id,
    )
    db.add(dataset)
    db.flush()
    out_dir = settings.datasets_path / dataset.id / "patches"
    from app.services.synthetic import SyntheticSlide

    meta_path = Path(slide.source_path or "").with_suffix(".json")
    synthetic = SyntheticSlide(
        path=Path(slide.source_path or ""),
        width=slide.width0,
        height=slide.height0,
        mpp=slide.mpp_x,
        label_map=None,
    )
    if meta_path.exists():
        import json

        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        from app.services.synthetic import Region

        synthetic.regions = [Region(**region) for region in meta.get("regions", [])]
    items = sample_patches(synthetic, out_dir, patch_size=64, per_class=24, seed=7)
    for item in items:
        db.add(
            DatasetItem(
                dataset_id=dataset.id,
                slide_id=slide.id,
                label=item["label"],
                split=item["split"],
                image_path=item["image_path"],
                patch_x=item["patch_x"],
                patch_y=item["patch_y"],
                patch_size=item["patch_size"],
                meta_json={"source": "synthetic"},
            )
        )
    dataset.item_count = len(items)
    dataset.split_json = {
        split: sum(1 for item in items if item["split"] == split) for split in ("train", "val", "test")
    }
    db.commit()
    return dataset


def _seed_trained_model(db: Session, dataset: Dataset, admin: User) -> ModelVersion | None:
    model = db.scalar(select(MLModel).where(MLModel.key == "tissue-classifier"))
    if not model:
        return None
    items = [
        {"image_path": item.image_path, "label": item.label, "split": item.split}
        for item in db.scalars(select(DatasetItem).where(DatasetItem.dataset_id == dataset.id))
    ]
    if not items:
        return None
    labels = sorted({item["label"] for item in items})
    artifact_dir = settings.models_path / "seed-run"
    # Fresh, offline installations can train the synthetic demo from scratch.
    has_backbone = (settings.models_path / "torch/hub/checkpoints/resnet18-f37072fd.pth").is_file()
    if not has_backbone:
        print("[seed] 缺少本地 resnet18-f37072fd.pth，合成示例将从头训练", flush=True)
    config = TrainConfig(arch="resnet18", epochs=3, batch_size=16, learning_rate=3e-4,
                         device="cpu", pretrained=has_backbone)
    print("[seed] 训练样例分类模型（3 epoch）…", flush=True)
    result = train_classifier(items, labels, config, artifact_dir)
    version = ModelVersion(
        model_id=model.id,
        version="seed-1.0",
        source="trained",
        weights_path=result["weights_path"],
        weights_sha256=None,
        params_json={
            "arch": config.arch,
            "input_size": config.input_size,
            "labels": labels,
            "patch_size_level0": 64,
            "train_config": config.__dict__,
        },
        metrics_json=result["metrics"],
        dataset_id=dataset.id,
        status="deployed",
        notes="初始化时由样例数据集训练得到，可在模型管理中查看与重新训练",
    )
    db.add(version)
    db.flush()
    deployment = Deployment(
        model_version_id=version.id,
        name="组织分类推理服务（样例）",
        endpoint=f"{settings.api_prefix}/models/deployments/{{deployment_id}}/predict",
        state="healthy",
        device="cpu",
        config_json={"arch": config.arch, "labels": labels},
        health_json={"healthy": True, "version": version.version},
    )
    db.add(deployment)
    db.commit()
    deployment.endpoint = f"{settings.api_prefix}/models/deployments/{deployment.id}/predict"
    db.commit()
    return version


def _run_job(
    db: Session,
    *,
    slide: Slide,
    project: Project,
    user: User,
    kind: str,
    roi: dict | None,
    params: dict,
    version: ModelVersion | None = None,
) -> Job | None:
    from app.services.inference import load_bundle
    from app.services.slide_io import dzi_max_level, get_reader

    job = Job(
        project_id=project.id,
        slide_id=slide.id,
        created_by=user.id,
        kind=kind,
        algorithm_version="1.0.0",
        model_version_id=version.id if version else None,
        input_json={"scope": roi or {"type": "whole_slide"}, "params": params},
        requested_device="cpu",
        state="running",
        attempt=1,
    )
    db.add(job)
    db.flush()
    artifact_dir = settings.results_path / job.id / "published"
    artifact_dir.mkdir(parents=True, exist_ok=True)

    reader = get_reader(slide.source_path or "")
    meta = reader.metadata()
    ctx = AnalysisContext(
        job_id=job.id,
        slide_id=slide.id,
        slide_path=Path(slide.source_path or ""),
        width0=meta.width0,
        height0=meta.height0,
        zmax=dzi_max_level(meta.width0, meta.height0),
        mpp_x=meta.mpp_x,
        mpp_y=meta.mpp_y,
        artifact_dir=artifact_dir,
        device="cpu",
        roi=roi,
        params=dict(params),
        log=lambda msg: print(f"[seed] {kind}: {msg}", flush=True),
    )
    try:
        if kind in {"tissue_semantic", "tumor_heatmap"} and version is not None:
            bundle, labels, info = load_bundle(version, "cpu")
            ctx.params["_classifier"] = bundle
            ctx.params["_labels"] = labels
            ctx.params["_model_info"] = info
        if kind == "tissue_mask":
            result = tissue_mask.run(ctx)
        elif kind == "tissue_semantic":
            result = semantic.run(ctx, mode="classes")
        elif kind == "tumor_heatmap":
            result = semantic.run(ctx, mode="heatmap")
        elif kind == "nuclei_segmentation":
            result = nuclei.run(ctx)
        elif kind == "patch_index":
            result = similar.build_index(ctx)
        elif kind == "similar_patches":
            latest = db.scalar(
                select(Job)
                .where(Job.slide_id == slide.id, Job.kind == "patch_index", Job.state == "succeeded")
                .order_by(Job.created_at.desc())
                .limit(1)
            )
            if latest is None:
                raise RuntimeError("INDEX_NOT_FOUND")
            ctx.params["_index_dir"] = latest.artifact_dir
            result = similar.query_similar(ctx)
        else:
            raise RuntimeError(f"UNSUPPORTED_KIND:{kind}")
        job.state = "succeeded"
        job.result_json = result.summary
        job.artifact_dir = str(artifact_dir)
        job.actual_device_json = result.device_info or {"type": "cpu"}
        job.finished_at = utcnow()
        # Only the installer may register precomputed examples. Never promote a project job.
        from app.services import portal_demo
        if kind in portal_demo.KINDS:
            row = db.get(SiteSetting, portal_demo.KEY)
            if row is None:
                row = SiteSetting(key=portal_demo.KEY, value_json={"slide_id": slide.id, "jobs": {}})
                db.add(row)
            if row.value_json.get("slide_id") == slide.id:
                row.value_json = {"slide_id": slide.id, "jobs": {kind: job.id, **row.value_json["jobs"]}}
        db.commit()
        return job
    except Exception as exc:  # noqa: BLE001
        print(f"[seed] 预计算 {kind} 失败：{exc}", flush=True)
        job.state = "failed"
        job.error_code = str(exc)[:64]
        job.error_message = str(exc)
        db.commit()
        return None


def _seed_demo_results(
    db: Session, slide: Slide, project: Project, admin: User, version: ModelVersion
) -> None:
    print("[seed] 预计算演示结果…", flush=True)
    roi = {
        "type": "rectangle",
        "geometry": {"min_x": 1800.0, "min_y": 1400.0, "max_x": 2800.0, "max_y": 2400.0},
    }
    # 语义分割/热图的分析图块尺寸与训练数据集保持一致（64 px @ level 0）
    classifier_params = {"patch_size": 64}
    _run_job(db, slide=slide, project=project, user=admin, kind="tissue_mask", roi=None, params={})
    _run_job(
        db,
        slide=slide,
        project=project,
        user=admin,
        kind="tissue_semantic",
        roi=None,
        params=classifier_params,
        version=version,
    )
    _run_job(
        db,
        slide=slide,
        project=project,
        user=admin,
        kind="tumor_heatmap",
        roi=None,
        params=classifier_params,
        version=version,
    )
    _run_job(db, slide=slide, project=project, user=admin, kind="patch_index", roi=None, params={"patch_size": 512, "stride": 512})
    _run_job(db, slide=slide, project=project, user=admin, kind="similar_patches", roi=roi, params={"top_k": 12})
    try:
        get_sam_predictor()
    except ModelNotAvailable:
        print("[seed] 未找到 SAM 权重，细胞核分割将使用经典分水岭兜底", flush=True)
    _run_job(db, slide=slide, project=project, user=admin, kind="nuclei_segmentation", roi=roi, params={})
