#!/usr/bin/env python3
"""以开源方式下载模型权重到 MODEL_DIR（默认 DATA_ROOT/models）。

    python tools/download_models.py --target all
    python tools/download_models.py --target sam
    python tools/download_models.py --target phikon

权重来源：
  sam    SAM ViT-B（Apache-2.0）      https://dl.fbaipublicfiles.com/segment_anything/sam_vit_b_01ec64.pth
  phikon Phikon-v2（见模型卡）        https://huggingface.co/owkin/phikon-v2（默认走 HF_ENDPOINT 镜像）
  resnet torchvision ResNet18        https://download.pytorch.org/models/resnet18-f37072fd.pth
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "backend"))

from app.core.config import get_settings  # noqa: E402


def download_sam(force: bool = False) -> Path:
    import httpx

    path = get_settings().models_path / "sam/sam_vit_b_01ec64.pth"
    if path.exists() and not force:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    with httpx.stream("GET", get_settings().sam_weights_url, follow_redirects=True, timeout=600) as resp:
        resp.raise_for_status()
        with open(tmp, "wb") as fh:
            for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                fh.write(chunk)
    tmp.rename(path)
    return path


def download_phikon(force: bool = False) -> Path:
    from huggingface_hub import snapshot_download

    target = get_settings().models_path / "phikon-v2"
    if (target / "model.safetensors").exists() and not force:
        return target
    target.mkdir(parents=True, exist_ok=True)
    snapshot_download(
        repo_id=get_settings().phikon_repo,
        local_dir=str(target),
        endpoint=get_settings().hf_endpoint,
        allow_patterns=["*.json", "*.safetensors", "*.txt", "*.md"],
    )
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description="下载开源模型权重")
    parser.add_argument("--target", default="all", choices=["all", "sam", "phikon", "resnet"])
    parser.add_argument("--force", action="store_true", help="已存在时重新下载")
    args = parser.parse_args()

    settings = get_settings()
    print(f"模型目录：{settings.models_path}")
    print(f"HF 端点：{settings.hf_endpoint}")

    targets = ["sam", "phikon", "resnet"] if args.target == "all" else [args.target]
    for target in targets:
        try:
            if target == "sam":
                path = download_sam(force=args.force)
                print(f"[sam] 完成：{path}")
            elif target == "phikon":
                path = download_phikon(force=args.force)
                print(f"[phikon] 完成：{path}")
            else:
                path = settings.models_path / "torch"
                path.mkdir(parents=True, exist_ok=True)
                print(f"[resnet] 缓存目录：{path}")
        except Exception as exc:  # noqa: BLE001
            print(f"[{target}] 失败：{exc}", file=sys.stderr)

    from app.services import model_zoo
    status = model_zoo.model_status()
    for key, info in status.items():
        print(f"  {key}: available={info['available']} path={info['path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
