from copy import deepcopy
from app.services.demo_snapshot import compact_nuclei


def test_public_contours_use_lossless_offsets():
    row = dict(id=7, type="cell", score=0.23456, centroid=[10.05,14.091],
               points=[[8.123,15.07],[18.102,14.101],[8.123,15.07]],area_um2=None)
    vector = dict(types=[{"key":"cell"}],instances=[row])
    original = deepcopy(vector)
    encoded = compact_nuclei(vector)
    assert encoded["centers"] == [10050,14091]
    assert encoded["offsets"] == [[-1927,979,8052,10,-1927,979]]
    assert encoded["columns"]["score"] == [0.23456]
    assert encoded["columns"]["area_um2"] == [None]
    assert vector == original
    assert compact_nuclei(dict(vector,tiled=True)) is None
    assert compact_nuclei(dict(vector,instances=[row,dict(row,extra=True)])) is None
    row["points"][0][0] = 8.1234
    assert compact_nuclei(vector) is None
