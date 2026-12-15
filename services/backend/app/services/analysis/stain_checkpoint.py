"""One resumable, lossless BigTIFF. No second slide-sized assembly file."""
import hashlib
import io
import os
import struct
from contextlib import contextmanager

import numpy as np
import tifffile

# Fixed records let us replay a validated prefix after a torn data/index write.
_RECORD = struct.Struct("<Q32s")


def _template(width, height, step, shg, count, labels=False):
    """Let tifffile choose the correct tags and integer widths for this geometry."""
    header = io.BytesIO()
    shape = (height, width) if shg or labels else (height, width, 3)
    with tifffile.TiffWriter(header, bigtiff=True) as writer:
        writer.write((b"" for _ in range(count)), shape=shape, tile=(step, step),
                     dtype=np.float32 if shg else np.uint8, compression="deflate",
                     photometric="minisblack" if shg or labels else "rgb",
                     metadata={"axes": "YX" if shg or labels else "YXS"})
    return header


@contextmanager
def checkpoint(cache, plan):
    raw = cache / "prediction.part"
    journal = cache / "tiles.idx"
    if raw.is_symlink() or journal.is_symlink():
        raise RuntimeError("整片缓存路径异常")
    # Create without truncation, including when two workers race to recover.
    with os.fdopen(os.open(journal, os.O_CREAT | os.O_RDWR, 0o666), "r+b") as index:
        if os.name == "posix":
            import fcntl
            fcntl.flock(index, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with os.fdopen(os.open(raw, os.O_CREAT | os.O_RDWR, 0o666), "r+b") as data:
            yield TileStore(data, index, plan)


class TileStore:
    def __init__(self, data, index, plan):
        self.data, self.index = data, index
        self.count = plan["chunks"]
        step = plan["chunk_size"]
        shg = plan["kind"] == "virtual_shg"
        labels = plan["kind"] == "lung_segmentation"
        self.limit = int(step * step * (4 if shg else 1 if labels else 3) * 1.01) + 16384
        self.header = _template(plan["width"], plan["height"], step, shg, self.count, labels)
        self.start = (self.header.tell() + 4095) // 4096 * 4096
        self.offset = self.start
        self.offsets, self.sizes, self.hashes = [], [], []
        self.linked = os.fstat(data.fileno()).st_nlink > 1
        self.saved = min(self.count, os.fstat(index.fileno()).st_size // _RECORD.size)

    def _advance(self, size, checksum):
        self.offsets.append(self.offset)
        self.sizes.append(size)
        self.hashes.append(checksum)
        self.offset += size

    def restore(self, decode):
        number = len(self.sizes)
        if number >= self.saved:
            return None
        self.index.seek(number * _RECORD.size)
        size, checksum = _RECORD.unpack(self.index.read(_RECORD.size))
        if 0 < size <= self.limit:
            self.data.seek(self.offset)
            block = self.data.read(size)
            if len(block) == size and hashlib.sha256(block).digest() == checksum:
                tile = decode(block)
                if tile is not None:
                    self._advance(size, checksum)
                    return tile
        # A damaged block cannot safely supply offsets for the following prefix.
        # Only discard unpublished data. Never modify an already linked artifact.
        if self.linked:
            raise RuntimeError("已链接的整片结果校验失败")
        self.saved = number
        self.index.truncate(number * _RECORD.size)
        self.data.truncate(self.offset)
        return None

    def append(self, block):
        if self.linked or not 0 < len(block) <= self.limit or len(self.sizes) >= self.count:
            raise RuntimeError("整片分块大小或写入位置不正确")
        checksum = hashlib.sha256(block).digest()
        self.data.seek(self.offset)
        self.data.write(block)
        self.data.flush()
        self.index.seek(len(self.sizes) * _RECORD.size)
        self.index.write(_RECORD.pack(len(block), checksum))
        self.index.flush()
        self._advance(len(block), checksum)

    def seal(self, ctx):
        if len(self.sizes) != self.count:
            raise RuntimeError("整片分块不完整")
        self.header.seek(0)
        with tifffile.TiffFile(self.header, mode="r+b") as tif:
            tags = tif.pages[0].tags
            tags["TileOffsets"].overwrite(tuple(self.offsets))
            tags["TileByteCounts"].overwrite(tuple(self.sizes))
        header = self.header.getvalue()
        if len(header) > self.start:
            raise RuntimeError("整片文件头超出预留范围")
        if not self.linked:
            self.data.seek(0)
            self.data.write(header)
            self.data.truncate(self.offset)
            self.data.flush()
            os.fsync(self.data.fileno())
            os.fsync(self.index.fileno())
        self.data.seek(0)
        prefix = self.data.read(self.start)
        if not prefix.startswith(header):
            raise RuntimeError("整片文件头校验失败")
        digest = hashlib.sha256(prefix)
        for i, (size, checksum) in enumerate(zip(self.sizes, self.hashes)):
            if ctx.cancelled():
                raise RuntimeError("CANCELLED")
            block = self.data.read(size)
            if len(block) != size or hashlib.sha256(block).digest() != checksum:
                raise RuntimeError("整片分块校验失败")
            digest.update(block)
            ctx.report("assemble", i + 1, self.count)
        return digest.hexdigest()
