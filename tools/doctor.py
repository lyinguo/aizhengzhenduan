#!/usr/bin/env python3
"""环境自检：Python/依赖、切片读取、数据库、卷、模型权重与设备。

    python tools/doctor.py --device cpu
    python tools/doctor.py --device cuda
"""
from __future__ import annotations

import argparse
import platform
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "backend"))

from app.core.config import get_settings  # noqa: E402


def check(label: str, fn) -> bool:
    try:
        result = fn()
        print(f"[OK]   {label}: {result}")
        return True
    except Exception as exc:  # noqa: BLE001
        print(f"[FAIL] {label}: {exc}")
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description="环境自检")
    parser.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    args = parser.parse_args()
    settings = get_settings()
    ok = True

    print(f"Python {platform.python_version()} · {platform.platform()}")
    print(f"数据根目录：{settings.data_root}")

    ok &= check("numpy", lambda: __import__("numpy").__version__)
    ok &= check("torch", lambda: __import__("torch").__version__)
    ok &= check("tifffile", lambda: __import__("tifffile").__version__)
    ok &= check("openslide", lambda: "可用" if __import__("openslide") else "不可用")
    ok &= check("transformers", lambda: __import__("transformers").__version__)
    ok &= check("segment_anything", lambda: "可用" if __import__("segment_anything") else "不可用")

    def db_check() -> str:
        from sqlalchemy import text

        from app.core.db import engine

        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return "连接正常"

    ok &= check("数据库", db_check)

    def volume_check() -> str:
        for path in (
            settings.slides_path,
            settings.uploads_path,
            settings.results_path,
            settings.tile_cache_path,
            settings.datasets_path,
            settings.models_path,
        ):
            path.mkdir(parents=True, exist_ok=True)
            probe = path / ".probe"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink()
        return "全部可写"

    ok &= check("数据卷", volume_check)

    def model_check() -> str:
        from app.services.model_zoo import model_status

        status = model_status()
        return ", ".join(f"{k}={v['available']}" for k, v in status.items())

    ok &= check("模型权重", model_check)

    if args.device == "cuda":
        def cuda_check() -> str:
            import torch

            if not torch.cuda.is_available():
                raise RuntimeError("CUDA 不可用")
            x = torch.randn(64, 64, device="cuda")
            y = (x @ x).sum().item()
            return f"{torch.cuda.get_device_name(0)} 计算结果 {y:.3f}"

        ok &= check("CUDA 真实计算", cuda_check)

    def slide_check() -> str:
        from app.services.slide_io import HAS_OPENSLIDE, SlideReader
        from app.services.synthetic import generate_slide

        tmp = settings.slides_path / "doctor-probe.tif"
        generate_slide(tmp, width=513, height=377, levels=3, mpp=0.25)
        reader = SlideReader(tmp)
        meta = reader.metadata()
        reader.close()
        tmp.unlink(missing_ok=True)
        return f"{meta.width0}×{meta.height0} levels={len(meta.levels)} backend={meta.backend} openslide={HAS_OPENSLIDE}"

    ok &= check("切片读取（合成金字塔 TIFF）", slide_check)

    print("\n结论：" + ("全部通过" if ok else "存在失败项"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
