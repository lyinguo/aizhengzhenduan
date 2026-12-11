from pathlib import Path
import importlib.util

import numpy as np
import pytest

spec = importlib.util.spec_from_file_location('lung_evaluation', Path(__file__).parents[1]/'tools/evaluate_lung_segmentation.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def test_full_image_metrics_keep_missed_tumors_and_absent_classes_distinct():
    truth = np.array([[0, 0], [2, 3]], np.uint8)
    prediction = np.array([[2, 2], [2, 3]], np.uint8)
    confusion = evaluation.confusion_matrix(truth, prediction)
    result = evaluation.metrics(confusion)
    assert result['iou'] == [0, None, 1/3, 1]
    assert result['mean_tissue_iou'] == pytest.approx(1/6)
    assert sum(map(sum, result['confusion'])) == 4


def test_wrong_label_encoding_or_dimensions_are_not_silently_remapped():
    with pytest.raises(ValueError):
        evaluation.confusion_matrix(np.array([[0, 255]]), np.array([[0, 1]]))
    with pytest.raises(ValueError):
        evaluation.confusion_matrix(np.zeros((2, 2)), np.zeros((2, 3)))
