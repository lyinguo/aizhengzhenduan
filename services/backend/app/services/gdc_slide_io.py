"""Read whitelisted, open GDC SVS slides through the official native tile API.

Descriptors are small trusted catalog pointers, never substitutes for image data.
Pixels come from the GDC deep-zoom pyramid and retain level-0 coordinates.
"""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from io import BytesIO
import json
import logging
import math
from pathlib import Path
import threading
import time
import uuid

import httpx
import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.core.errors import AppError
from app.services.slide_io import LevelInfo, SlideMetadata, dzi_max_level

ENDPOINT = "https://portal.gdc.cancer.gov/auth/api/v0/tile/"
CATALOG = json.loads(Path(__file__).with_name("gdc_catalog.json").read_text(encoding="utf-8"))
BY_ID = {row["file_id"]: row for row in CATALOG}
NETWORK_SLOTS = threading.BoundedSemaphore(8)
FETCH_ATTEMPTS = 4
RETRYABLE_STATUS = {408, 429, 500, 502, 503, 504}
logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _client():
    return httpx.Client(timeout=httpx.Timeout(20, connect=6), follow_redirects=False,
                        limits=httpx.Limits(max_connections=8, max_keepalive_connections=8))


def _fetch(path, maximum):
    for attempt in range(1, FETCH_ATTEMPTS + 1):
        status = None
        delay = min(2 ** (attempt - 1), 8)
        try:
            with NETWORK_SLOTS, _client().stream("GET", ENDPOINT + path) as response:
                status = response.status_code
                # Respect short server backoffs without allowing an unbounded stall.
                try:
                    delay = min(8, max(delay, float(response.headers.get("Retry-After", "0"))))
                except ValueError:
                    pass
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > maximum:
                        raise ValueError("GDC response exceeds image bound")
                return bytes(data)
        except (httpx.HTTPError, ValueError) as exc:
            retryable = isinstance(exc, httpx.TransportError) or status in RETRYABLE_STATUS
            details = {"stage": "slide_read", "source": "NCI-GDC", "tile": path,
                       "attempts": attempt, "http_status": status, "reason": type(exc).__name__}
            logger.warning("GDC read failed: tile=%s attempt=%s/%s status=%s reason=%s",
                           path, attempt, FETCH_ATTEMPTS, status, type(exc).__name__)
            if not retryable or attempt == FETCH_ATTEMPTS:
                message = ("GDC原始切片读取失败（网络或上游服务异常），尚未完成分析；"
                           "这不是模型推理错误。请检查网络后重试；不会生成替代图像")
                raise AppError("GDC_UNAVAILABLE", message, 503, details) from exc
        # Release the connection and concurrency slot before waiting.
        time.sleep(delay)


def verify_catalog_metadata(file_id):
    if file_id not in BY_ID:
        raise ValueError("Unknown open GDC catalog entry")
    meta = json.loads(_fetch("metadata/" + file_id, 64_000))
    row = BY_ID[file_id]
    expected = {"Width": str(row["width"]), "Height": str(row["height"]), "TileSize": "512", "Overlap": "1", "Format": "png", "uuid": file_id}
    if any(str(meta.get(key)) != value for key, value in expected.items()):
        raise ValueError("GDC native dimensions or tile contract changed")
    return meta


class GdcSlideReader:
    backend = "gdc-streaming"

    def __init__(self, path):
        self.path = Path(path)
        if not self.path.name.endswith(".gdc.json") or self.path.stat().st_size > 64_000:
            raise ValueError("Invalid GDC descriptor")
        descriptor = json.loads(self.path.read_text(encoding="utf-8"))
        if descriptor.get("schema_version") != 1 or descriptor.get("provider") != "NCI-GDC" or descriptor.get("file_id") not in BY_ID:
            raise ValueError("Unverified GDC catalog descriptor")
        self.file_id = descriptor["file_id"]
        self.entry = BY_ID[self.file_id]
        self.width, self.height = self.entry["width"], self.entry["height"]
        self.zmax = dzi_max_level(self.width, self.height)

    @property
    def level_dimensions(self):
        return [(math.ceil(self.width / 2**i), math.ceil(self.height / 2**i)) for i in range(self.zmax + 1)]

    def level_downsample(self, level):
        if not 0 <= level <= self.zmax:
            raise ValueError("Invalid GDC native level")
        return float(2**level)

    def metadata(self):
        return SlideMetadata(self.width, self.height,
            [LevelInfo(i, w, h, self.level_downsample(i)) for i, (w, h) in enumerate(self.level_dimensions)],
            "svs-gdc-streaming", mpp_x=self.entry.get("mpp_x"), mpp_y=self.entry.get("mpp_y"),
            objective_power=self.entry.get("objective_power"), backend=self.backend, extra={
                "provider": "NCI-GDC", "file_id": self.file_id,
                "mode": "official-tile-streaming", "file_name": self.entry["file_name"],
                "official_md5": self.entry["md5"], "expected_file_bytes": self.entry["file_size"],
                "file_checksum_locally_verified": False,
                "source_url": "https://portal.gdc.cancer.gov/files/" + self.file_id,
                "calibration": self.entry.get("calibration_source", "not supplied by the tile metadata; no MPP is assumed")})

    def _tile(self, z, x, y):
        width, height = math.ceil(self.width / 2**(self.zmax-z)), math.ceil(self.height / 2**(self.zmax-z))
        if not (0 <= z <= self.zmax and 0 <= x < math.ceil(width/512) and 0 <= y < math.ceil(height/512)):
            raise ValueError("Invalid GDC tile coordinates")
        left, top = int(x > 0), int(y > 0)
        expected = (min(512, width-x*512)+left+int((x+1)*512 < width),
                    min(512, height-y*512)+top+int((y+1)*512 < height))
        def decode(data):
            with Image.open(BytesIO(data)) as image:
                if image.format != "PNG" or image.size != expected:
                    raise ValueError("GDC tile geometry does not match the native pyramid")
                rgba = image.convert("RGBA")
                background = Image.new("RGBA", rgba.size, "white")
                return np.asarray(Image.alpha_composite(background, rgba).convert("RGB")).copy()
        cache = get_settings().tile_cache_path / "gdc" / self.file_id / str(z) / f"{x}_{y}.png"
        if cache.is_file():
            try:
                return decode(cache.read_bytes())
            except (OSError, ValueError):
                pass
        data = _fetch(f"{self.file_id}?level={z}&x={x}&y={y}", 4_000_000)
        try:
            result = decode(data)
        except (OSError, ValueError) as exc:
            raise AppError("GDC_TILE_INVALID", "GDC返回的图像与原片金字塔不一致，请重试", 503) from exc
        temporary = None
        try:
            cache.parent.mkdir(parents=True, exist_ok=True)
            temporary = cache.with_name(cache.name + "." + uuid.uuid4().hex + ".tmp")
            temporary.write_bytes(data)
            temporary.replace(cache)
        except OSError:
            pass
        finally:
            if temporary is not None and temporary.exists():
                temporary.unlink()
        return result

    def read_region(self, x, y, width, height, level=0):
        ds = self.level_downsample(level)
        out_w, out_h = max(1, math.ceil(width/ds)), max(1, math.ceil(height/ds))
        if out_w * out_h > 32_000_000:
            raise ValueError("GDC read exceeds region pixel bound")
        output = np.full((out_h, out_w, 3), 255, np.uint8)
        if width <= 0 or height <= 0:
            return output
        lx, ly = math.floor(x/ds), math.floor(y/ds)
        w, h = self.level_dimensions[level]
        x0, y0, x1, y1 = max(0, lx), max(0, ly), min(w, lx+out_w), min(h, ly+out_h)
        if x1 <= x0 or y1 <= y0:
            return output
        coordinates = [(tx, ty) for ty in range(y0//512, (y1-1)//512+1) for tx in range(x0//512, (x1-1)//512+1)]
        def read(pair):
            tx, ty = pair
            return tx, ty, self._tile(self.zmax-level, tx, ty)
        with ThreadPoolExecutor(max_workers=min(4, len(coordinates))) as pool:
            for tx, ty, tile in pool.map(read, coordinates):
                # Strip upstream overlap while stitching exact requested level pixels.
                ax, ay = tx*512, ty*512
                bx0, by0, bx1, by1 = max(x0, ax), max(y0, ay), min(x1, ax+512), min(y1, ay+512)
                ox, oy = int(tx > 0), int(ty > 0)
                output[by0-ly:by1-ly, bx0-lx:bx1-lx] = tile[by0-ay+oy:by1-ay+oy, bx0-ax+ox:bx1-ax+ox]
        return output

    def close(self):
        pass
