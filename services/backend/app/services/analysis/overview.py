"""A custom partition is one model input. Decode tiles never become model jobs."""
import math
import time

import numpy as np
from PIL import Image

from app.core.config import get_settings
from app.services.slide_io import get_reader, dzi_max_level
from .base import AnalysisResult, OverlayWriter, write_json
from .semantic_grid import partitions

MODE = "overview-v1"
DIRECT = "direct-input-v1"
DIRECT_KINDS = {"tissue_semantic", "tumor_heatmap", "nuclei_segmentation", "virtual_her2"}
DIRECT_NOTE = "每片独立推理一次。减少片数会降低空间分辨率，分片边界可能不连续。"
CLASSIFIERS = {"tissue_semantic", "tumor_heatmap", "fine_tissue"}
# The SHG and lung runners pad a single 96px stride to their 128px window.
EDGES = {"virtual_shg": 96, "virtual_her2": 256, "lung_segmentation": 96,
         "nuclei_segmentation": 224, "fine_tissue": 28}
WARNING = "快速概览按分片缩小输入，细小结构可能丢失，分片边界可能不连续。请用推荐模式或 ROI 复核。"


def layout(width, height, count, kind, input_size=None):
    if type(count) is not int or not 1 <= count <= min(width * height, 65536):
        raise ValueError("快速概览分片数量超出范围")
    edge = int(EDGES.get(kind, input_size or 224))
    if not 1 <= edge <= 2048:
        raise ValueError("模型输入尺寸超出快速概览支持范围")
    # The output canvas is bounded independently of the source and inference.
    bands = max(math.ceil(count / width), min(count, height, int(math.sqrt(count * height / width) + .5)))
    span = max(math.ceil(width / (count // bands)), math.ceil(height / bands))
    ds = max(1, math.ceil(max(width, height) / 4096))
    if kind not in CLASSIFIERS:
        ds = max(ds, math.ceil(span / edge))
    while math.ceil(width / ds) * math.ceil(height / ds) < count:
        ds -= 1
    cols, rows = math.ceil(width / ds), math.ceil(height / ds)
    return dict(mode=MODE, count=count, input_edge=edge, width=width, height=height,
                cols=cols, rows=rows, output_downsample=ds)


def boxes(plan):
    ds = plan["output_downsample"]
    for x, y, w, h in partitions(plan["cols"], plan["rows"], plan["count"]):
        yield ((x*ds, y*ds, min((x+w)*ds, plan["width"]), min((y+h)*ds, plan["height"])),
               (x, y, w, h))


def overview_storage(plan, kind):
    area = plan["cols"] * plan["rows"]
    # Bound temporary files and saved pyramids by actual output dimensions.
    data = plan["count"] * 4 * 1024**2 if kind == "nuclei_segmentation" else area * 16
    return dict(schema_version=1, mode=MODE, kind=kind, width=plan["width"], height=plan["height"],
                chunks=plan["count"], estimated_disk_bytes=data + 128 * 1024**2)


def read_input(reader, box, edge, cancelled):
    """Read the best real pyramid level. Bound decoding even for a flat TIFF."""
    left, top, right, bottom = box
    width, height = right-left, bottom-top
    factor = max(1., max(width, height) / edge)
    tw, th = max(1, round(width/factor)), max(1, round(height/factor))
    levels = [(reader.level_downsample(i), i) for i in range(len(reader.level_dimensions))]
    ds, level = max((s, i) for s, i in levels if 0 < s <= factor)
    nx, ny = math.ceil(width/(2048*ds)), math.ceil(height/(2048*ds))
    # Additional decode strips only contribute to the same input. A final box
    # reduction combines them even when the strip count exceeds the input size.
    w, h = max(nx, tw), max(ny, th)
    canvas = Image.new("RGB", (w, h))
    for j in range(ny):
        for i in range(nx):
            if cancelled():
                raise RuntimeError("CANCELLED")
            a, b = i*width//nx, j*height//ny
            rw, rh = (i+1)*width//nx-a, (j+1)*height//ny-b
            tile = reader.read_region(left+a, top+b, rw, rh, level)
            if tile.shape[:2] != (math.ceil(rh/ds), math.ceil(rw/ds)):
                raise RuntimeError("分片读取不完整")
            x, y = i*w//nx, j*h//ny
            size = ((i+1)*w//nx-x, (j+1)*h//ny-y)
            canvas.paste(Image.fromarray(tile[:, :, :3]).resize(size, Image.Resampling.BOX), (x, y))
    if canvas.size != (tw, th):
        canvas = canvas.resize((tw, th), Image.Resampling.BOX)
    return np.array(canvas), level


def run(ctx, kind):
    from . import fine_tissue, lung, semantic, shg, virtual_stain
    from app.services.intensity import image_intensity_statistics
    direct = ctx.params.get("partition_mode") == DIRECT and kind in ("tissue_semantic", "tumor_heatmap")
    if ctx.roi or (not direct and ctx.params.get("partition_mode") != MODE):
        raise ValueError("快速概览仅支持整片")
    settings = get_settings()
    start = time.monotonic()
    bundle = ctx.params.get("_classifier")
    count = ctx.params["partition_count"]
    plan = layout(ctx.width0, ctx.height0, count, kind, getattr(bundle, "input_size", None))
    if direct:
        plan["mode"] = DIRECT
    reader = get_reader(str(ctx.slide_path))
    info = dict(ctx.params.get("_model_info") or {})
    root = ctx.artifact_dir
    width, height = plan["cols"], plan["rows"]
    ds = plan["output_downsample"]
    shape = (height, width)
    model = None
    classified = kind in CLASSIFIERS
    heatmap = kind == "tumor_heatmap"
    labels = ctx.params.get("_labels")
    if classified:
        if kind == "fine_tissue":
            labels = fine_tissue.LABELS
            if bundle is None:
                model = fine_tissue.load_model(settings.fine_tissue_weights_path, ctx.device)
                info.update(name="PathMNIST ResNet18", weights_sha256=fine_tissue.WEIGHTS_SHA256)
        palette = fine_tissue.COLORS if kind == "fine_tissue" else [
            semantic._color_for(label, i) for i, label in enumerate(labels)]
        positive = ctx.params.get("positive_label", "tumor")
        if direct and heatmap and positive not in labels:
            raise ValueError("此模型没有指定的肿瘤类别")
        pos = labels.index(positive) if positive in labels else 0
        counts = [0] * len(labels)
        output = np.zeros(shape, np.uint8)
    elif kind == "lung_segmentation":
        from app.services.lung_network import LABELS
        labels, palette = LABELS, lung.COLORS
        model = ctx.params.get("_lung_model")
        if model is None:
            model, _ = lung.load_network(settings.lung_weights_path, settings.lung_weights_sha256, ctx.device)
            info.update(name="Lung ResNet18 U-Net", weights_sha256=settings.lung_weights_sha256)
        output = np.empty(shape, np.uint8)
    elif kind in ("virtual_shg", "virtual_her2"):
        is_shg = kind == "virtual_shg"
        provider = shg if is_shg else virtual_stain
        weights = settings.shg_weights_path if is_shg else settings.her2_weights_path
        model = provider.load_generator(ctx.local_weights or weights, ctx.device)
        info.update(name="UW-LOCI SHG" if is_shg else "BCI Attention U-Net",
                    weights_sha256=provider.WEIGHTS_SHA256, source=provider.SOURCE)
        output = np.empty(shape, np.float32) if is_shg else np.empty((*shape, 3), np.uint8)
    else:
        raise ValueError("此模型不支持快速概览")
    trace = []
    ctx.report("compute", 0, count)
    for i, (box, (x, y, w, h)) in enumerate(boxes(plan)):
        rgb, level = read_input(reader, box, plan["input_edge"], ctx.cancelled)
        record = dict(bounds=box, source_level=level, reduced_size=[rgb.shape[1], rgb.shape[0]])
        if ctx.cancelled():
            raise RuntimeError("CANCELLED")
        if classified:
            scores = (bundle.predict_proba([rgb]) if bundle is not None else
                      fine_tissue.predict(model, [Image.fromarray(rgb)], ctx.device))
            scores = np.asarray(scores)
            if (scores.shape != (1, len(labels)) or not np.isfinite(scores).all()
                    or not np.allclose(scores.sum(), 1, atol=.001) or scores.min() < 0):
                raise RuntimeError("分片分类结果无效")
            label = int(scores[0].argmax())
            record.update(probabilities=scores[0].tolist())
            # Even blank inputs went through the model. Do not paint empty tissue.
            if kind != "fine_tissue" and semantic._is_background(rgb):
                record["background"] = True
                value = 0
            else:
                counts[label] += 1
                value = round(float(scores[0, pos]) * 255) if heatmap else label+1
        else:
            if kind == "lung_segmentation":
                prediction = lung.predict(model, rgb, ctx.device, cancelled=ctx.cancelled)
                method = Image.Resampling.NEAREST
            else:
                prediction = provider.predict(model, rgb, ctx.device)
                method = Image.Resampling.BILINEAR
            value = np.asarray(Image.fromarray(prediction).resize((w, h), method))
        output[y:y+h, x:x+w] = value
        trace.append(record)
        ctx.report("compute", i+1, count)
    if len(trace) != count or ctx.cancelled():
        raise RuntimeError("CANCELLED")
    plan["model_inputs"] = len(trace)
    plan["source_levels"] = sorted({row["source_level"] for row in trace})
    plan["statistics_unit"] = "partition" if classified else "overview_pixel"
    write_json(root / "partitions.json", trace)
    summary = dict(kind=kind, algorithm_version=kind + "@overview-v1", partition_count=count,
                   scope={"type": "whole_slide"}, region=dict(x=0,y=0,width=ctx.width0,height=ctx.height0),
                   model=info, overview=plan, warnings=[WARNING], note=WARNING, device={"type":ctx.device})
    if direct:
        del summary["overview"]
        summary.update(algorithm_version=kind+"@"+DIRECT, direct_inputs=plan,
                       warnings=[DIRECT_NOTE], note=DIRECT_NOTE)
        info.update(model_inputs=count, forward_calls=count)
    files = {}
    if classified or kind == "lung_segmentation":
        if not classified:
            counts = [int((output == i+1).sum()) for i in range(len(labels))]
            Image.fromarray(output).save(root / "lung-mask.png")
            files["image"] = "lung-mask.png"
        total = sum(counts)
        legend = [dict(key=str(i+1), label=label, color=palette[i]) for i, label in enumerate(labels)]
        summary.update(labels=labels, grid=dict(width=width,height=height), downsample=ds,
                       tissue_cells=total, valid_cells=count if classified else output.size,
                       distribution=[dict(label=k, color=palette[i], cells=n, fraction=n/(total or 1),
                                          percent=round(100*n/(total or 1), 2))
                                     for i,(k,n) in enumerate(zip(labels, counts))])
        if kind in ("tissue_semantic", "tumor_heatmap"):
            summary.update(positive_label=labels[pos], positive_cells=counts[pos],
                           positive_fraction=counts[pos]/(total or 1))
        elif kind == "fine_tissue":
            summary.update(positive_label=labels[-1], analyzed_source_pixels=ctx.width0*ctx.height0)
            files["image"] = "fine-tissue-labels.png"
            Image.fromarray(output).save(root / files["image"])
        else:
            summary.update(positive_label="tumor", output_pixels=output.size)
            for row in summary["distribution"]:
                row["pixels"] = row["cells"]
        writer = OverlayWriter(root, width, height, dzi_max_level(width, height))
        native = Image.fromarray(output)
        for z in range(writer.max_level, -1, -1):
            writer.write_level(z, np.asarray(native.resize(writer.level_size(z), Image.Resampling.NEAREST)))
        style = dict(type="heatmap", positive_label=labels[pos],
                     ramp=[[0,"#00FFFFFF"],[64,"#1E88E5"],[160,"#FDD835"],[255,"#D64550"]]) if heatmap else dict(
                         type="classes", palette={row["key"]: row["color"] for row in legend})
        overlay = writer.manifest(dict(**style, downsample=ds, legend=legend, default_opacity=.6))
    else:
        image = shg.display_image(output) if is_shg else Image.fromarray(output)
        if is_shg:
            files["raw_prediction"] = "virtual-shg-raw.tiff"
            Image.fromarray(output).save(root / files["raw_prediction"])
        files["image"] = kind.replace("_", "-") + ".png"
        image.save(root / files["image"])
        overlay = virtual_stain.write_rgb_pyramid(root, image, dzi_max_level(width, height))
        overlay["downsample"] = ds
        summary.update(image_intensity_statistics(image), output_pixels=width*height)
        summary["warnings"].append(provider.NOTE)
    summary["result_name"] = {"virtual_shg": "虚拟 SHG 成像", "virtual_her2": "HER2 虚拟染色",
        "tissue_semantic": "组织分析", "tumor_heatmap": "肿瘤分析", "fine_tissue": "结直肠组织分类",
        "lung_segmentation": "肺腺癌区域分割"}[kind] + ("" if direct else " · 快速概览")
    if ctx.cancelled():
        raise RuntimeError("CANCELLED")
    summary["elapsed_seconds"] = round(time.monotonic()-start,3)
    write_json(root / "summary.json", summary)
    write_json(root / "manifest.json", dict(schema_version=1, summary="summary.json", overlay=overlay,
               coordinate_space="level0_px", partitions="partitions.json", **files))
    return AnalysisResult(summary=summary, overlay=overlay, device_info={"type":ctx.device})
