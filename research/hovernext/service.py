# SPDX-License-Identifier: GPL-3.0-only
from io import BytesIO
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from PIL import Image, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool

from engine import infer, load_model, WEIGHTS_SHA256

app = FastAPI(title="Private HoVer-NeXt research inference")
WEIGHTS = os.environ.get("HOVERNEXT_WEIGHTS_PATH", "/models/best_model.pth")


@app.get("/health")
def health():
    # Liveness includes a strict real-checkpoint load; no random model is served.
    load_model(WEIGHTS)
    return {"status": "ok", "weights_sha256": WEIGHTS_SHA256}


@app.post("/infer")
async def predict(request: Request, mpp_x: float | None = None, mpp_y: float | None = None):
    if any(v is not None and not (.01 <= v <= 10) for v in (mpp_x, mpp_y)):
        raise HTTPException(422, "Invalid pixel calibration")
    data = await request.body()
    if not data or len(data) > 20_000_000:
        raise HTTPException(413, "Image payload exceeds research limit")
    try:
        with Image.open(BytesIO(data)) as image:
            if image.width * image.height > 4_000_000:
                raise HTTPException(413, "Select a smaller ROI")
            output = await run_in_threadpool(infer, image.convert("RGB"), WEIGHTS, mpp_x, mpp_y)
    except (UnidentifiedImageError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc
    return output
