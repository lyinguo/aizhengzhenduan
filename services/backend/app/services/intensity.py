"""Eight-bit display luminance, distinct from classes, SHG signal and IHC scores."""
import numpy as np
from PIL import Image

BANDS = ((0, 50), (51, 101), (102, 152), (153, 203), (204, 255))


def intensity_statistics(histogram) -> dict:
    hist = np.asarray(histogram, dtype=np.int64)
    if hist.shape != (256,) or (hist < 0).any():
        raise ValueError("Expected 256 nonnegative luminance counts")
    total = int(hist.sum())
    return {
        "intensity_statistics_version": "saved-rgb-luminance-v1",
        "intensity_sampled_pixels": total,
        "intensity_mean": float(np.dot(hist, np.arange(256)) / total) if total else None,
        "intensity_histogram": {"counts": hist.tolist(), "min": 0, "max": 255,
            "pixels": total, "conversion": "Pillow RGB.convert('L'): ITU-R 601 luma",
            "basis": "saved_display_prediction_not_raw_shg_or_ihc"},
        "intensity_distribution": [{"label": f"{lo}–{hi}", "low": lo, "high": hi,
            "pixels": int(hist[lo:hi + 1].sum()),
            "percent": float(hist[lo:hi + 1].sum()) * 100 / total if total else 0}
            for lo, hi in BANDS],
    }


def image_intensity_statistics(image: Image.Image) -> dict:
    gray = np.asarray(image.convert("L"))
    valid = np.asarray(image.convert("RGBA"))[..., 3] > 0
    return intensity_statistics(np.bincount(gray[valid], minlength=256))
