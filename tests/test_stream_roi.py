"""Check bounded reads and exact output coordinates, independent of model accuracy."""
import math

import numpy as np
import pytest
import tifffile

from app.services.analysis import shg, streaming_stain as stream, virtual_stain
from app.services.analysis.base import AnalysisContext


@pytest.mark.parametrize("kind", ["virtual_shg", "virtual_her2"])
def test_stream_roi_coordinates_and_crop(tmp_path, monkeypatch, kind):
    settings = stream.get_settings()
    monkeypatch.setattr(settings, "wsi_streaming_disk_reserve_bytes", 0)
    is_shg = kind == "virtual_shg"
    provider = shg if is_shg else virtual_stain
    monkeypatch.setattr(provider, "available", lambda: True)
    monkeypatch.setattr(provider, "load_generator", lambda *args: object())
    coords = np.indices((653, 889)).sum(axis=0).astype(np.uint8)
    rgb = np.stack([coords, 255-coords, coords//2], axis=-1)
    slide = tmp_path/"source.tif"
    tifffile.imwrite(slide, rgb, photometric="rgb")

    class Reader:
        def read_region(self, x, y, w, h, level):
            assert level == 0 and 0 < w < 600 and 0 < h < 600
            return rgb[y:y+h, x:x+w]

    monkeypatch.setattr(stream, "get_reader", lambda _: Reader())
    def identity(model, image, *args, extent=None):
        if is_shg:
            h,w = extent
            return image[:h,:w,0].astype(np.float32)/255
        return image
    monkeypatch.setattr(provider, "predict", identity)
    original = stream.plan
    def small_plan(k,w,h):
        plan = original(k,w,h)
        plan.update(chunk_size=256, chunks=math.ceil(w/256)*math.ceil(h/256))
        return plan
    monkeypatch.setattr(stream, "plan", small_plan)

    def run(name, x, y, w, h, source=None):
        root = tmp_path/name
        root.mkdir()
        roi = dict(type="rectangle",geometry=dict(min_x=x,min_y=y,max_x=x+w,max_y=y+h))
        ctx = AnalysisContext("id","s",slide,889,653,10,None,None,root,roi=roi,stain_source=source)
        result = stream.run(ctx,kind)
        summary = result.summary
        spec = summary["streaming"]
        assert result.overlay["origin_x"] == x and result.overlay["origin_y"] == y
        assert summary["region"] == dict(x=x,y=y,width=w,height=h)
        assert summary["intensity_sampled_pixels"] == summary["output_pixels"] == w*h
        assert summary["scope"] == roi and spec["completed_chunks"] == spec["chunks"]
        raw = root/spec["raw_file"]
        expected = coords[y:y+h,x:x+w].astype(np.float32)/255 if is_shg else rgb[y:y+h,x:x+w]
        np.testing.assert_array_equal(tifffile.imread(raw), expected)
        return spec, (name, raw, summary["region"], spec["raw_sha256"])

    first, source = run("first",31,37,601,501)
    assert first["completed_chunks"] == 6
    # Same dimensions at a different origin must not hit the old checkpoint.
    next_spec, _ = run("second",288,152,601,501)
    assert next_spec["reused_chunks"] == 0
    monkeypatch.setattr(provider, "load_generator", lambda *a: pytest.fail("unexpected inference"))
    monkeypatch.setattr(stream, "get_reader", lambda *a: pytest.fail("unexpected slide read"))
    cropped, _ = run("crop",101,181,421,333,source)
    assert cropped["source_job_id"] == "first" and cropped["reused_chunks"] == 4


def test_roi_progress_distinguishes_model_chunks_from_pyramid_files():
    from types import SimpleNamespace
    from app.services.jobview import progress_units
    job = SimpleNamespace(kind="virtual_shg", state="running", phase="compute",
                          input_json={"roi":{"type":"rectangle"}, "streaming_plan":{"chunks":12}},
                          done_units=1575,total_units=12000)
    assert progress_units(job) == (1,12)
    job.phase,job.done_units,job.total_units = "pyramid",42,847
    assert progress_units(job) == (42,847)
    job.state,job.done_units = "succeeded",847
    assert progress_units(job) == (12,12)
