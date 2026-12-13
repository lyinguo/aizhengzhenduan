# SPDX-License-Identifier: GPL-3.0-only
from io import BytesIO
import os
import re
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from PIL import Image, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool

from engine import infer, load_model
from profiles import get_profile
from threading import Lock

app = FastAPI(title="Private HoVer-NeXt research inference")
PROFILE = os.environ.get("HOVERNEXT_PROFILE", "pannuke")
CONTRACT = get_profile(PROFILE)
INFERENCE_LOCK = Lock()
WEIGHTS = os.environ.get("HOVERNEXT_WEIGHTS_PATH", "/models/best_model.pth")


@app.get("/health")
def health():
    # Liveness includes a strict real-checkpoint load; no random model is served.
    load_model(WEIGHTS, PROFILE)
    return {"status": "ok", "weights_sha256": CONTRACT["sha256"], "profile": PROFILE}


@app.post("/infer")
async def predict(request: Request, mpp_x: float | None = None, mpp_y: float | None = None, preset: str | None = None):
    if any(v is not None and not (.01 <= v <= 10) for v in (mpp_x, mpp_y)):
        raise HTTPException(422, "Invalid pixel calibration")
    weights = WEIGHTS
    if preset is not None:
        if not re.fullmatch(r"[A-Za-z0-9_\-\u4e00-\u9fff][A-Za-z0-9._\-\u4e00-\u9fff]{0,127}", preset):
            raise HTTPException(422, "Invalid local preset")
        path = Path("/data/models/presets") / preset / "pretrained/model.pth"
        if path.resolve() != path or not path.is_file():
            raise HTTPException(422, "Missing local checkpoint")
        weights = str(path)
    data = await request.body()
    if not data or len(data) > 20_000_000:
        raise HTTPException(413, "Image payload exceeds research limit")
    try:
        with Image.open(BytesIO(data)) as image:
            if image.width * image.height > CONTRACT["source_pixels"]:
                raise HTTPException(413, "Select a smaller ROI")
            output = await run_in_threadpool(infer_serial, image.convert("RGB"), mpp_x, mpp_y, weights)
    except (UnidentifiedImageError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc
    if preset is not None:
        output["preset"] = preset
    return output


def infer_serial(image, mpp_x, mpp_y, weights=WEIGHTS):
    with INFERENCE_LOCK:
        return infer(image, weights, mpp_x, mpp_y, PROFILE)
