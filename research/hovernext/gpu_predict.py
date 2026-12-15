# SPDX-License-Identifier: GPL-3.0-only
"""Offline GPU inference for a single PNG or a framed stream of RGB blocks."""
import json
import sys
from io import BytesIO
from pathlib import Path
from contextlib import redirect_stdout

from PIL import Image

if __name__ == "__main__":
    weights, profile, raw = sys.argv[1:]
    params = json.loads(raw)
    if params.get("stream"):
        # Framed RGB input. Keep weights on this GPU for the entire slide.
        import struct
        out = sys.stdout.buffer
        with redirect_stdout(sys.stderr):
            from engine import infer
            while header := sys.stdin.buffer.read(8):
                w, h = struct.unpack(">II", header)
                if not w or not h or w*h > 32_000_000:
                    raise ValueError("Invalid RGB tile dimensions")
                image = Image.frombytes("RGB", (w, h), sys.stdin.buffer.read(w*h*3))
                result = infer(image, weights, params.get("mpp_x"), params.get("mpp_y"), profile, "cuda",
                               feature_downsample=params.get("feature_downsample", 1))
                result["preset"] = Path(weights).parent.parent.name
                payload = json.dumps(result, allow_nan=False, separators=(",", ":")).encode()
                out.write(struct.pack(">I",len(payload)) + payload)
                out.flush()
        sys.exit(0)
    with redirect_stdout(sys.stderr):
        from engine import infer
        with Image.open(BytesIO(sys.stdin.buffer.read())) as image:
            result = infer(image, weights, params.get("mpp_x"), params.get("mpp_y"), profile, "cuda")
    result["preset"] = Path(weights).parent.parent.name
    json.dump(result, sys.stdout, allow_nan=False)
