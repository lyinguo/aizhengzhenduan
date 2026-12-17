"""Geometry, input counts and publication checks. Model accuracy is not inferred here."""
import json

import numpy as np
import pytest
import tifffile

from app.services.analysis import overview
from app.services.analysis.base import AnalysisContext
from app.services.analysis_reuse import _signature


@pytest.mark.parametrize("kind", sorted(set(overview.EDGES) | overview.CLASSIFIERS))
@pytest.mark.parametrize("width,height,n", [(129479,70141,8), (6001,4503,13), (179,101,1), (100,19,127)])
def test_plan_covers_each_source_pixel_once(kind, width, height, n):
    plan = overview.layout(width,height,n,kind)
    pieces = list(overview.boxes(plan))
    assert len(pieces) == n
    area = 0
    for i, ((l,t,r,b), _) in enumerate(pieces):
        assert 0 <= l < r <= width and 0 <= t < b <= height
        area += (r-l)*(b-t)
        for (a,c,x,y), _ in pieces[:i]:
            assert x <= l or r <= a or y <= t or b <= c
    assert area == width*height
    if (width, n, kind) == (129479,8,"tissue_semantic"):
        assert pieces[0][0] == (0,0,32352,35072)


@pytest.mark.parametrize("mode", [overview.MODE, overview.DIRECT])
def test_real_raster_each_region_one_input_and_progress(tmp_path,mode):
    # An instrumented scorer tests orchestration. No pretrained accuracy claim.
    path = tmp_path / "raster.tif"
    image = np.full((317, 5041, 3), 128, np.uint8)
    tifffile.imwrite(path, image, photometric='rgb')
    inputs, progress = [], []

    class Spy:
        input_size = 128

        def predict_proba(self, images):
            assert len(images) == 1 and max(images[0].shape[:2]) <= self.input_size
            inputs.extend(images)
            return np.array([[.25, .75]])

    params = dict(partition_mode=mode, partition_count=8, _classifier=Spy(), _labels=['other','tumor'])
    ctx = AnalysisContext('test','slide',path,5041,317,13,None,None,tmp_path,params=params,
                          progress=lambda phase,d,n: progress.append((d,n)))
    result = overview.run(ctx,'tumor_heatmap')
    assert len(inputs) == len(json.loads((tmp_path/'partitions.json').read_text())) == 8
    assert progress == [(i,8) for i in range(9)]
    assert result.summary['positive_cells'] == 8
    if mode == overview.DIRECT:
        assert "overview" not in result.summary
        assert result.summary["direct_inputs"]["model_inputs"] == 8
        assert result.summary["model"]["forward_calls"] == 8
    assert (tmp_path/'overlay/0/0_0.png').is_file()
    params['partition_count'] = 1
    overview.run(ctx,'tumor_heatmap')
    assert len(inputs) == 9 and (inputs[-1] == 128).all()
    ctx.is_cancelled = lambda: True
    with pytest.raises(RuntimeError,match="CANCELLED"):
        overview.run(ctx,'tumor_heatmap')


def test_overview_never_reuses_native_or_different_count():
    def sig(n, **flags):
        return _signature(dict(params=dict(partition_count=n, **flags)))
    assert sig(8,partition_mode=overview.MODE) not in (sig(8),sig(16,partition_mode=overview.MODE))
