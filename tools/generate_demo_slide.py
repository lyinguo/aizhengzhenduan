#!/usr/bin/env python3
"""生成合成 H&E 演示切片（金字塔 TIFF）。

用法：
    python tools/generate_demo_slide.py --out /data/slides/demo/lamina-demo.tif
    python tools/generate_demo_slide.py --out ./demo.tif --width 3001 --height 2203 --no-mpp
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "backend"))

from app.services.synthetic import generate_slide  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="生成合成 H&E 演示切片")
    parser.add_argument("--out", required=True, help="输出 TIFF 路径")
    parser.add_argument("--width", type=int, default=6001)
    parser.add_argument("--height", type=int, default=4503)
    parser.add_argument("--levels", type=int, default=5)
    parser.add_argument("--tile", type=int, default=256)
    parser.add_argument("--mpp", type=float, default=0.25, help="每像素微米数；0 表示不写校准值")
    parser.add_argument("--seed", type=int, default=20261207)
    args = parser.parse_args()

    out = Path(args.out)
    slide = generate_slide(
        out,
        width=args.width,
        height=args.height,
        levels=args.levels,
        tile=args.tile,
        mpp=args.mpp or None,
        seed=args.seed,
    )
    print(f"已生成：{slide.path}")
    print(f"尺寸：{slide.width}×{slide.height}，mpp={slide.mpp}")
    print(f"地标：{slide.landmarks}")
    print(f"组织区域：{len(slide.regions)} 个，元数据：{out.with_suffix('.json')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
