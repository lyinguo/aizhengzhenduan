# SPDX-License-Identifier: GPL-3.0-only
"""Constructed probability protocol tests; not model accuracy measurements."""
import numpy as np
from PIL import Image

from engine import instances_from_probabilities, resize_for_scale


def test_no_foreground_means_no_invented_nuclei():
    values = np.zeros((8, 64, 64), np.float32)
    values[0] = 1
    assert instances_from_probabilities(values) == []


def test_cell_type_comes_from_learned_head_not_nuclear_shape():
    values = np.zeros((8, 64, 64), np.float32)
    values[0] = 1
    values[0, 10:30, 20:40] = .01
    values[1, 10:30, 20:40] = .99
    values[4] = .9  # learned class channel 2: inflammatory (class background is index 2)
    instances = instances_from_probabilities(values, sx=2, sy=2, calibrated=True)
    assert len(instances) == 1 and instances[0]["type"] == "inflammatory"
    assert instances[0]["area_px"] == 100 and instances[0]["area_um2"] == 25
    assert instances[0]["centroid"] == [14.75, 9.75]


def test_scale_projection_matches_actual_resized_dimensions():
    image = Image.new("RGB", (101, 99))
    resized, sx, sy, calibrated = resize_for_scale(image, .5, .5)
    assert resized.size == (202, 198) and sx == sy == 2 and calibrated


def test_seven_learned_channels_produce_the_seven_author_types():
    from profiles import LIZARD
    values = np.zeros((10, 64, 240), np.float32)
    values[0] = 1
    for index in range(7):
        left = 5 + index * 33
        values[0, 10:30, left:left+20] = .01
        values[1, 10:30, left:left+20] = .99
        values[3+index, 10:30, left:left+20] = .99
    instances = instances_from_probabilities(values, profile=LIZARD)
    assert [row["type"] for row in instances] == [row["key"] for row in LIZARD["types"]]
    assert all(row["area_um2"] is None for row in instances)


def test_lizard_scale_is_half_micron_and_projection_uses_rounded_dimensions():
    from profiles import LIZARD
    image = Image.new("RGB", (101, 99))
    resized, sx, sy, calibrated = resize_for_scale(image, .25, .25, LIZARD)
    assert resized.size == (50, 50) and sx == 50/101 and sy == 50/99 and calibrated


def test_wrong_probability_head_and_unknown_profile_are_rejected():
    import pytest
    from profiles import LIZARD, get_profile
    with pytest.raises(ValueError, match="PROBABILITIES"):
        instances_from_probabilities(np.zeros((8, 8, 8)), profile=LIZARD)
    with pytest.raises(ValueError, match="UNKNOWN_PROFILE"):
        get_profile("unverified")


def test_calibrated_border_contours_stay_inside_source_roi():
    from profiles import LIZARD
    values = np.zeros((10, 40, 50), np.float32)
    values[0] = 1
    # Four independent learned epithelial instances touch each image edge.
    for ys, xs in [(slice(0, 10), slice(0, 10)), (slice(0, 10), slice(40, 50)),
                   (slice(30, 40), slice(0, 10)), (slice(30, 40), slice(40, 50))]:
        values[0, ys, xs] = .01
        values[1, ys, xs] = .99
        values[4, ys, xs] = .99
    sx, sy = 50/107, 40/89
    rows = instances_from_probabilities(values, sx, sy, True, LIZARD)
    assert len(rows) == 4
    for row in rows:
        assert row['type'] == 'epithelial-cell'
        assert row['area_px'] == round(100/(sx*sy), 3)
        assert all(0 <= x <= 107 and 0 <= y <= 89 for x, y in row['points'])
    assert any(x == 0 and y == 0 for row in rows for x, y in row['points'])


def test_wrong_checkpoint_is_rejected_before_inference(tmp_path):
    import pytest
    from engine import load_model
    path = tmp_path / 'not-weights.pth'
    path.write_bytes(b'no random model or fallback')
    with pytest.raises(RuntimeError, match="HASH_MISMATCH"):
        load_model(str(path), 'lizard-mitosis')
