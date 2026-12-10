"""Protocol tests are distinct from the opt-in real checkpoint/image inference."""
import os
from pathlib import Path

import numpy as np
from PIL import Image
import pytest

from app.core.config import get_settings
from app.services.analysis import shg
from app.services.analysis.base import AnalysisContext


def test_shg_refuses_to_substitute_filters_when_model_is_missing(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "research_models_enabled", False)
    assert not shg.available()
    with pytest.raises(RuntimeError, match="不生成滤镜"):
        shg.run(AnalysisContext("job", "slide", tmp_path / "absent.tiff", 32, 32, 5, None, None, tmp_path))
    assert not list(tmp_path.glob("*.png"))


def test_display_interval_never_changes_raw_model_values():
    raw = np.array([[0, 20/255, 100/255, 180/255, 1]], dtype=np.float32)
    before = raw.copy()
    displayed = np.asarray(shg.display_image(raw))
    assert np.array_equal(raw, before)
    assert displayed.shape == (1, 5, 3)
    assert np.max(np.abs(displayed[0, :, 0].astype(int) - np.array([0, 0, 127, 255, 255]))) <= 1


def test_overlapping_linear_fusion_covers_odd_edges_without_intensity_seams():
    torch = pytest.importorskip("torch")
    shapes = []
    class ConstantModel:
        def __call__(self, image):
            shapes.append(tuple(image.shape))
            return torch.full((1, 1, 128, 128), .3125)
    output = shg.predict(ConstantModel(), np.full((137, 193, 3), 128, np.uint8))
    assert output.shape == (137, 193)
    assert np.allclose(output, .3125) and set(shapes) == {(1, 3, 128, 128)}
    with pytest.raises(RuntimeError, match="CANCELLED"):
        shg.predict(ConstantModel(), np.zeros((1, 1, 3), np.uint8), cancelled=lambda: True)


def test_shg_hash_is_checked_before_torch_deserialization(tmp_path):
    pytest.importorskip("torch")
    checkpoint = tmp_path / "invalid.pth"
    checkpoint.write_bytes(b"invalid")
    with pytest.raises(RuntimeError, match="校验"):
        shg.load_generator(str(checkpoint), "cpu")


def test_real_shg_checkpoint_on_author_he_image():
    weights, image = os.environ.get("LAMINA_TEST_SHG_WEIGHTS"), os.environ.get("LAMINA_TEST_SHG_IMAGE")
    if not weights or not image:
        pytest.skip("Set both real SHG checkpoint and author H&E image paths")
    torch = pytest.importorskip("torch")
    torch.set_num_threads(2)
    model = shg.load_generator(weights, "cpu")
    rgb = np.asarray(Image.open(image).convert("RGB").crop((512, 512, 705, 649)))
    output = shg.predict(model, rgb)
    assert output.shape == rgb.shape[:2] and np.isfinite(output).all()
    assert output.min() >= 0 and output.max() <= 1 and output.std() > .001
    # An actual CNN response, not an RGB-to-gray or intensity-filter substitute.
    assert not np.allclose(output, rgb.mean(2) / 255, atol=.01)
