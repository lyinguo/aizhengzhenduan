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
