"""Check level-0 ownership separately from overlapping model context."""
from types import SimpleNamespace

import numpy as np
import pytest

from app.services.analysis.partition_grid import limits, nucleus_geometry, tile_parts, unit
from app.services.analysis.streaming_stain import predict_parts, source_window
from app.services.analysis.tiled_nuclei import windows


@pytest.mark.parametrize('kind,step,scale', [
    ('virtual_shg', 2032, 1), ('virtual_her2', 1024, 1), ('lung_segmentation', 512, 2)])
def test_odd_stitched_tiles_and_global_context(kind, step, scale):
    width, height = 2101, 1093
    ctx = SimpleNamespace(cancelled=lambda: False)
    image = np.random.default_rng(17).integers(0, 255, (height, width, 3), dtype=np.uint8)
    reader = SimpleNamespace(read_region=lambda x,y,w,h,level: image[y:y+h, x:x+w])
    parts = tile_parts(kind, width, height, step, 13)
    counts = np.zeros((height, width), np.uint8)
    calls = []
    for (x,y), pieces in parts.items():
        w,h = min(step, width-x), min(step, height-y)
        rgb,dx,dy = source_window(reader, kind, x, y, w, h, width, height, scale=scale)
        def infer(view, extent, index):
            l,t,r,b = pieces[index]
            counts[t:b,l:r] += 1
            calls.append(index)
            if kind != 'virtual_her2':
                expected = source_window(reader, kind, l,t,r-l,b-t,width,height,scale=scale)[0]
                assert np.array_equal(view, expected)
            return view[:extent[0],:extent[1]]
        out = predict_parts(ctx,kind,pieces,rgb,x,y,w,h,dx,dy,infer,scale)
        assert np.array_equal(out, image[y:y+h,x:x+w])
    assert np.all(counts == 1) and len(calls) >= 13


def test_nucleus_groups_keep_halos_and_cover_every_centroid_once():
    args = (.25,.25,'lizard-mitosis',32_000_000)
    step,halo = nucleus_geometry(*args)
    assert limits(6001,4503,step,unit('nuclei_segmentation',step)) == (6,154)
    for count in [1, 13, 154]:
        areas = list(windows(6001,4503,*args,count))
        assert len(areas) >= count
        seen = np.zeros((4503,6001),np.uint8)
        for (x,y,r,b),box in areas:
            assert r-x <= step and b-y <= step
            assert box == (max(0,x-halo),max(0,y-halo),min(6001,r+halo),min(4503,b+halo))
            seen[y:b,x:r] += 1
        assert np.all(seen == 1)


def test_boundary_centroids_in_overlapping_context_have_one_owner(tmp_path):
    """Engineering fixture for merging existing blocks, without claiming inference."""
    import time
    import json
    from app.services.analysis import hovernext, tiled_nuclei, cooperative
    from app.services.analysis.base import AnalysisContext

    ctx = AnalysisContext('job','slide',tmp_path,771,769,10,.25,.25,tmp_path,
                          params={'partition_count':3})
    work = list(windows(771,769,.25,.25,'lizard-mitosis',32_000_000,3))
    types = [dict(key=key) for key in hovernext.LIZARD_KEYS]
    points = [(447,447),(448,447),(447,448),(448,448),(769,767)]
    def produce(i):
        core,rect = work[i]
        l,t,r,b = rect
        instances = []
        for cx,cy in points:
            if l < cx < r-1 and t < cy < b-1:
                x,y = cx-l,cy-t
                instances.append(dict(type=types[0]['key'],score=.9,area_px=4,centroid=[x,y],
                    points=[[x-1,y-1],[x+1,y-1],[x+1,y+1],[x-1,y+1]]))
        data = dict(types=types,preset='test',model={'weights_sha256':hovernext.LIZARD_CHECKPOINT},
                    instances=instances)
        cells = tiled_nuclei.project(data,core,rect,.25,.25,'lizard-mitosis','test')
        return dict(core=core,instances=cells,types=types,model=data['model'],warnings=[])
    cooperative.process(ctx,len(work),produce,['boundary-test'])
    summary = tiled_nuclei.merge(ctx,work,time.monotonic()).summary
    assert summary['total_nuclei'] == len(points) and summary['partition_count'] == 3
    tiles = json.loads((tmp_path/'nuclei.json').read_text())['tiles']
    assert sorted(tuple(c['centroid']) for tile in tiles for c in tile['sample']) == sorted(points)
