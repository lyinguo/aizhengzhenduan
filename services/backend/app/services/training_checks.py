"""Bounded API-side checks for frozen files. Workers always hash the full input."""
import hashlib
import os
import stat
from functools import lru_cache
from pathlib import Path

from app.core.errors import AppError
from app.services.dataset_versions import sha


@lru_cache(maxsize=32768)
def _digest(path, identity):
    return sha(path)


def selection_hash(path):
    info = os.stat(path)
    if not stat.S_ISREG(info.st_mode):
        raise OSError("Expected a regular dataset file")
    # ctime also changes when a same-size file is rewritten and mtime restored
    # on Linux. On platforms without that guarantee, read the file every time.
    if os.name != 'posix':
        return sha(path)
    return _digest(path, (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns))


try:
    import msgspec
except ImportError:
    import json

    def _types(raw):
        return frozenset(obj['type'] for obj in json.loads(raw)['instances'])
else:
    # Skip polygon vertices already validated at freeze time. Do not allocate
    # a Python list of every coordinate just to read each instance's type.
    class _Cell(msgspec.Struct):
        type: str

    class _Annotation(msgspec.Struct):
        instances: list[_Cell]

    def _types(raw):
        annotation = msgspec.json.decode(raw.removeprefix(b'\xef\xbb\xbf'), type=_Annotation)
        return frozenset(obj.type for obj in annotation.instances)


@lru_cache(maxsize=16384)
def cell_types(path, digest):
    # The caller verifies the current file against the manifest even on hits.
    # Store only the observed class keys, never coordinates or model decisions.
    try:
        raw = Path(path).read_bytes()
        if hashlib.sha256(raw).hexdigest() != digest:
            raise AppError('REVISION_TAMPERED','不可变版本文件缺失或已改变',409)
        return _types(raw)
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise AppError('INVALID_ANNOTATION','细胞标注文件无法读取，请重新校验数据集',422) from exc
