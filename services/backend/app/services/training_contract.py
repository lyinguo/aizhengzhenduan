"""The current training runner supports classification only."""
from app.core.errors import AppError

ARCHITECTURES = {"resnet18", "resnet34", "mobilenet_v3_small"}


def require_training_target(model, dataset, arch="resnet18"):
    if not model or not model.trainable or model.task != "classification":
        raise AppError("MODEL_NOT_TRAINABLE", "当前训练台仅支持标记为可训练的分类模型，不支持分割、实例或嵌入模型", 422)
    if not dataset or dataset.task_type != "classification":
        raise AppError("DATASET_TASK_MISMATCH", "分类训练必须使用分类数据集", 422)
    if arch not in ARCHITECTURES:
        raise AppError("UNSUPPORTED_ARCHITECTURE", "不支持的分类训练架构", 422)
