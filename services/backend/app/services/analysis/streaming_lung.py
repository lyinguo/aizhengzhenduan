"""Native lung segmentation. Blend all windows that intersect a core before cropping."""
import hashlib
import json

from app.services.analysis.base import write_json
from app.services.analysis.lung import predict
from app.services.analysis.partition_grid import tile_parts
from app.services.analysis.stain_checkpoint import checkpoint
from app.services.analysis.streaming_stain import (
    build_pyramid, predict_parts, check_cancel, decode_chunk, encode_chunk, ensure_space, source_window,
)
from app.services.slide_io import get_reader
from app.services.wsi_streaming import plan


KIND = "lung_segmentation"


def run_blocks(ctx, model, digest):
    from .base import roi_bounds
    ox, oy, right, bottom = roi_bounds(ctx.roi, ctx.width0, ctx.height0)
    width, height = right - ox, bottom - oy
    options = {k: ctx.params[k] for k in ("lung_tile_size", "lung_adaptive") if k in ctx.params}
    spec = plan(KIND, width, height, lung_params=options) if options else plan(KIND, width, height)
    scale = spec.get("feature_downsample", 1)
    # Larger stem activations need smaller batches. Keep the native path unchanged.
    batch = {1: 16, 2: 12, 4: 4}[scale] if ctx.device == "cuda" else 1
    step, total = spec["chunk_size"], spec["chunks"]
    count = ctx.params.get('partition_count')
    parts = tile_parts(KIND, width, height, step, count)
    stat = ctx.slide_path.stat()
    identity = dict(slide=ctx.slide_id, source=str(ctx.slide_path), size=stat.st_size,
                    modified=stat.st_mtime_ns, weights=digest, width=width, height=height,
                    step=step, algorithm="lung-native128-stride96-v1")
    if ctx.roi:
        identity['origin'] = [ox, oy]
    if count:
        identity['partition_count'] = count
    if spec.get("feature_mode"):
        identity.update(algorithm=spec["feature_mode"], feature_downsample=scale)
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    cache = ctx.artifact_dir.parent / "stream-cache" / key
    cache.mkdir(parents=True, exist_ok=True)
    reader = get_reader(str(ctx.slide_path))
    done = reused = 0
    raw_name = "lung-mask.tiff"
    with checkpoint(cache, spec) as store:
        write_json(cache / "plan.json", identity)
        for y in range(0, height, step):
            for x in range(0, width, step):
                check_cancel(ctx)
                ensure_space(ctx, 2 * store.limit)
                w, h = min(step, width - x), min(step, height - y)
                labels = store.restore(lambda b: decode_chunk(b, KIND, step, h, w))
                if labels is None:
                    # Use global stride origins on both sides of every boundary.
                    # Only the actual slide edges may have replicated padding.
                    rgb, dx, dy = source_window(reader, KIND, ox+x, oy+y, w, h, ctx.width0, ctx.height0, scale=scale)
                    if rgb.shape[0] < dy + h or rgb.shape[1] < dx + w:
                        raise RuntimeError("肺分割原图分块读取不完整")
                    def infer(image, extent, index):
                        return predict(model, image, ctx.device, cancelled=ctx.cancelled,
                                       batch_size=batch, feature_downsample=scale)
                    if parts:
                        labels = predict_parts(ctx, KIND, parts[x, y], rgb, x, y, w, h, dx, dy, infer, scale)
                    else:
                        labels = infer(rgb, None, 0)[dy:dy+h, dx:dx+w]
                    check_cancel(ctx)
                    store.append(encode_chunk(labels, step))
                    del rgb
                else:
                    reused += 1
                del labels
                done += 1
                ctx.report("compute", done, total)
        raw_sha = store.seal(ctx)
        raw = cache / "prediction.part"
        overlay, hist = build_pyramid(cache, raw, width, height, KIND, ctx)
        overlay.update(origin_x=ox, origin_y=oy)
        check_cancel(ctx)
        if int(hist[1:5].sum()) != width * height or hist.sum() != width * height:
            raise RuntimeError("肺分割整片覆盖或标签校验失败")
        (ctx.artifact_dir / raw_name).hardlink_to(raw)
        (cache / "overlay").rename(ctx.artifact_dir / "overlay")
        (cache / "preview.png").replace(ctx.artifact_dir / "preview.png")
    return overlay, hist, dict(**spec, partition_count=count or total, completed_chunks=done, reused_chunks=reused,
                               coverage=1.0, raw_file=raw_name, raw_sha256=raw_sha,
                               storage="inline-bigtiff-v3", preview_file="preview.png",
                               preview_only=True, label_counts=hist[1:5].tolist())
