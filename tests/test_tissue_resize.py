"""Check the exact model input, including rounding ties and patch boundaries."""
import numpy as np
import pytest
from PIL import Image
import torch

from app.services.model_zoo import _classifier_pixels


@pytest.mark.parametrize("side,target", [(64, 224), (32, 224), (64, 64), (65, 96)])
def test_tissue_resize_matches_pillow_byte_for_byte(side, target):
    rng = np.random.default_rng(7)
    data = rng.integers(0, 256, (9, side, side + 4, 3), dtype=np.uint8)
    images = [row[:, 2:-2] for row in data]
    images[0][:] = 255
    images[-1][:] = 0
    images[-1][::2, ::2, :] = 255
    images[-1][1::2, 1::2, :] = 255
    expected = np.stack([np.asarray(Image.fromarray(img).resize((target,target), Image.BILINEAR))
                         for img in images])
    with torch.inference_mode():
        actual = _classifier_pixels(images, target, "cpu")
    assert actual.dtype == torch.uint8
    np.testing.assert_array_equal(actual.numpy(), expected)
