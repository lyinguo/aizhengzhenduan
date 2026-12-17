"""Build a bounded, read-only overview from an explicitly approved synthetic demo."""
import base64
import json
import logging
import math
import os
import re
from contextlib import contextmanager
from pathlib import Path
import tempfile
import threading
import uuid

from app.core.db import SessionLocal
from app.models.entities import Job
from app.services import portal_demo, tiles
from app.services.dataset_versions import sha

log = logging.getLogger(__name__)
_lock = threading.Lock()
ROOT = Path("/var/cache/lamina-demo")


@contextmanager
def _publishing():
    # Serialize refresh and withdrawal across API processes sharing the volume.
    with _lock, (ROOT / ".publish.lock").open("a") as lock:
        if os.name == "posix":
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def _tiles(width, height, maximum, size):
    for z in range(min(maximum, 11) + 1):
        span = size * 2 ** (maximum - z)
        for x in range(math.ceil(width / span)):
            for y in range(math.ceil(height / span)):
                yield z, x, y


def compact_nuclei(vector):
    """Columnar public contours. Fall back to the original file for unknown precision."""
    rows = vector.get("instances")
    if vector.get("tiled") or not isinstance(rows, list) or not rows:
        return None
    def milli(value):
        n = round(value * 1000)
        if n / 1000 != value or abs(n) >= 2**50:
            raise ValueError("unsupported coordinate")
        return n
    try:
        keys = set(rows[0])
        if not {"points", "centroid", "type", "score"} <= keys or any(set(r) != keys for r in rows):
            return None
        columns = {k: [row[k] for row in rows] for k in sorted(keys - {"points", "centroid"})}
        centers, offsets = [], []
        for row in rows:
            cx, cy = map(milli, row["centroid"])
            centers.extend((cx, cy))
            offsets.append([v for x, y in row["points"] for v in (milli(x)-cx, milli(y)-cy)])
        return dict(format="nuclei-delta-v1", meta={k:v for k,v in vector.items() if k != "instances"},
                    columns=columns, centers=centers, offsets=offsets)
    except (TypeError, ValueError, KeyError, OverflowError):
        return None


def build(db, digest, folder):
    from app.routers.portal import demo_slide_detail, demo_statistics, demo_vector, InterpretRequest
    from app.services.portal import portal_payload

    sid, selected = portal_demo.selection(db)
    slide = portal_demo.visible_slide(db, sid)
    if (not slide or not slide.is_demo or not selected or not digest or
            slide.source_sha256 != digest or slide.width0 * slide.height0 > 40_000_000
            or sha(slide.source_path) != digest):
        return None
    detail = demo_slide_detail(sid, db)
    if not detail["results"]:
        return None
    portal = portal_payload(db)
    levels = detail["slide"]["levels"]
    generation = uuid.uuid4().hex
    levels.pop("source", None)
    assets, vectors, stats, compact = {}, {}, {}, {}
    def media(key, data, ext, inline):
        if inline:
            content = base64.b64encode(data).decode('ascii')
            assets[key] = 'data:image/' + ext + ';base64,' + content
        else:
            name = f"{generation}-{len(assets)}.{ext}"
            (folder / name).write_bytes(data)
            assets[key] = "/demo-static/" + name

    media("thumbnail", tiles.slide_thumbnail(sid, slide.source_path), "jpeg", True)
    for z, x, y in _tiles(slide.width0, slide.height0, levels["zmax"], levels["tile_size"]):
        media(f"base/{z}/{x}_{y}", tiles.render_slide_tile(sid, slide.source_path, z, x, y), "jpeg", z <= 10)
    for result in detail["results"]:
        jid = result["job_id"]
        job = db.get(Job, jid)
        overlay = result.get("overlay")
        if overlay:
            for z, x, y in _tiles(overlay["width"], overlay["height"], overlay["max_level"], overlay["tile_size"]):
                data = tiles.render_overlay_tile(job.artifact_dir, overlay, z, x, y)
                media(f"{jid}/{z}/{x}_{y}", data, "png", overlay["max_level"] <= 8)
        if result.get("vector"):
            vector = demo_vector(jid, db)
            name = f"{generation}-vector-{len(vectors)}.json"
            (folder / name).write_text(json.dumps(vector, separators=(',', ':')), encoding="utf-8")
            vectors[jid] = "/demo-static/" + name
            if result.get("kind") == "nuclei_segmentation":
                packed = compact_nuclei(vector)
                if packed:
                    # Separate URL keeps already-open clients and legacy snapshots compatible.
                    filename = f"{generation}-vector-{len(detail['results']) + len(compact)}.json"
                    (folder / filename).write_text(json.dumps(packed, separators=(',', ':')), encoding="utf-8")
                    compact[jid] = "/demo-static/" + filename
                    # A predictable URL lets the browser start before the index arrives.
                    # The generation-specific URL is checked before using these points.
                    if len(compact) == 1:
                        (folder / "contours.json").write_text(json.dumps(
                            {"source":compact[jid], "packed":packed}, separators=(',', ':')), encoding="utf-8")
        try:
            stats[jid] = demo_statistics(sid, InterpretRequest(job_ids=[jid]), db)
        except Exception:
            # Older results may lack enough data for whole-slide statistics.
            log.exception("Demo statistics unavailable for %s", jid)
    return dict(detail=detail, assets=assets, vectors=vectors, compact_vectors=compact, first_contours=next(iter(compact.values()), None), stats=stats,
                models=portal.get("analysis_models") or portal["showcase_models"])


def refresh():
    digest = os.environ.get("DEMO_STATIC_SHA256")
    if not digest:
        return
    try:
        with _publishing(), SessionLocal() as db, tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            folder = Path(tmp)
            data = build(db, digest, folder)
            if not data:
                (ROOT / "index.json").unlink(missing_ok=True)
                return
            index = folder / "index.json"
            index.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
            # Publish the index last so readers never see a partial generation.
            previous = [p for p in ROOT.iterdir() if re.fullmatch(
                r"[0-9a-f]{32}-(?:\d+\.(?:jpeg|png)|vector-\d+\.json)", p.name)]
            if not (folder / 'contours.json').exists():
                (ROOT / 'contours.json').unlink(missing_ok=True)
            for path in folder.iterdir():
                path.chmod(0o644)
                if path != index:
                    path.replace(ROOT / path.name)
            (ROOT / ".digest").write_text(digest, encoding="ascii")
            index.replace(ROOT / index.name)
            for old in previous:
                old.unlink(missing_ok=True)
    except Exception:
        log.exception("Static overview unavailable, use published demo endpoints")


def startup():
    # A volume can outlive a deployment that changed or disabled its allowlist.
    if (ROOT / "index.json").is_file():
        with _publishing():
            marker = ROOT / ".digest"
            digest = os.environ.get("DEMO_STATIC_SHA256")
            if not digest or not marker.is_file() or marker.read_text(encoding="ascii") != digest:
                (ROOT / "index.json").unlink(missing_ok=True)
    schedule()


def schedule():
    if os.environ.get("DEMO_STATIC_SHA256"):
        threading.Thread(target=refresh, name="demo-overview", daemon=True).start()


def commit_change(db):
    """Withdraw the static index before changing publication or visibility."""
    if not os.environ.get("DEMO_STATIC_SHA256"):
        db.commit()
        return
    with _publishing():
        (ROOT / "index.json").unlink(missing_ok=True)
        db.commit()
    schedule()
