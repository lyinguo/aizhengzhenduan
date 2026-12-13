# SPDX-License-Identifier: GPL-3.0-only
"""One offline GPU prediction. Accept PNG bytes via stdin, emit only JSON."""
import json
import sys
from io import BytesIO
from pathlib import Path
from contextlib import redirect_stdout

from PIL import Image

if __name__ == "__main__":
    weights, profile, raw = sys.argv[1:]
    params = json.loads(raw)
    with redirect_stdout(sys.stderr):
        from engine import infer
        with Image.open(BytesIO(sys.stdin.buffer.read())) as image:
            result = infer(image, weights, params.get("mpp_x"), params.get("mpp_y"), profile, "cuda")
    result["preset"] = Path(weights).parent.parent.name
    json.dump(result, sys.stdout, allow_nan=False)
