"""Bounded look-ahead for one idle GPU. Only the owner writes the TIFF.

Each temporary slot holds one compressed prediction, never an entire slide.
The owner never waits for a helper. A missing/late/damaged slot falls back to
the normal local GPU path. The active marker is scoped to the job attempt.
"""
from contextlib import contextmanager
import hashlib
import json
import logging
import shutil
import time

from .cooperative import try_lock

KINDS = ('virtual_shg', 'virtual_her2')
WINDOW = 6
log = logging.getLogger(__name__)


def _publish(tmp, target):
    # On Windows even a very short read may prevent os.replace (unlike POSIX).
    for retry in range(4):
        try:
            tmp.replace(target)
            return
        except PermissionError:
            if retry == 3:
                raise
            time.sleep(.005)


def _discard(path):
    for retry in range(4):
        try:
            path.unlink(missing_ok=True)
            return
        except OSError:
            if retry == 3:
                log.warning("Unable to remove temporary GPU exchange file %s", path.name)
                return
            time.sleep(.005)


@contextmanager
def slot(root):
    """Take the helper slot before opening a large slide or loading weights."""
    try:
        handle = (root / 'helper.lock').open('a')
    except OSError:
        yield False
        return
    with handle:
        yield try_lock(handle)


def available(root):
    with slot(root) as acquired:
        return acquired


class Exchange:
    def __init__(self, ctx, key, count, kind):
        self.ctx = ctx
        self.root = ctx.artifact_dir / 'blocks'
        self.marker = self.root / 'active'
        self.key = key
        self.count = count
        self.kind = kind
        self.active = False
        self.disabled = False

    def __enter__(self):
        return self

    def __exit__(self, *args):
        if self.active:
            _discard(self.marker)
            for i in range(WINDOW):
                _discard(self.path(i))
            _discard(self.root / 'peer.part')
            self.active = False

    def advance(self, index):
        # Small HER2 slides are quicker with one GPU and input prefetch alone.
        minimum = 64 if self.kind == 'virtual_her2' else 8
        if self.disabled or (not self.active and (self.ctx.device != 'cuda'
                or self.ctx.worker_name == 'local' or self.count - index < minimum)):
            return
        tmp = self.root / 'cursor.tmp'
        try:
            if not self.active:
                self.root.mkdir(exist_ok=True)
            tmp.write_text(f'{self.key} {index}')
            _publish(tmp, self.marker)
            self.active = True
        except OSError:
            # Exchange failure is recoverable; the durable TIFF has its own checks.
            self.disabled = True
            _discard(tmp)
            if self.active:
                _discard(self.marker)
            log.warning("GPU coordination unavailable; continuing on owner GPU", exc_info=True)

    def cursor(self):
        try:
            key, index = self.marker.read_text().split()
            return int(index) if key == self.key else None
        except (OSError, ValueError):
            return None

    def path(self, index):
        return self.root / f'peer-{index % WINDOW}.tile'

    def staged(self, index):
        # A hint for speculative reads only. take() always verifies the actual bytes.
        if not self.active or self.disabled:
            return False
        try:
            with self.path(index).open('rb') as f:
                header = json.loads(f.readline(512))
            return isinstance(header, list) and header[:2] == [self.key, index]
        except (OSError, ValueError):
            return False

    def take(self, index, limit, decode):
        if not self.active or self.disabled:
            return None
        path = self.path(index)
        try:
            with path.open('rb') as f:
                line = f.readline(512)
                header = json.loads(line)
                if (not isinstance(header, list) or len(header) != 3 or
                        header[:2] != [self.key, index] or not isinstance(header[2], str)):
                    return None
                digest = f.read(32)
                block = f.read(limit + 1)
            if len(block) > limit or hashlib.sha256(line + block).digest() != digest:
                return None
            output = decode(block)
            if output is not None:
                return header[2], block, output
        except (OSError, ValueError):
            pass
        return None

    def help(self, predict, limit, reserve):
        # Keep at least one tile between the two GPUs. A slow helper cannot
        # stall the owner or grow storage unboundedly, even after a crash.
        next_index = 0
        while not self.ctx.cancelled():
            cursor = self.cursor()
            if cursor is None:
                return
            index = max(cursor + 2, next_index)
            if index >= self.count:
                return
            if index > cursor + WINDOW - 1:
                time.sleep(.05)
                continue
            if shutil.disk_usage(self.root).free < reserve + (WINDOW + 3) * limit:
                return
            block = predict(index)
            if self.ctx.cancelled():
                return
            current = self.cursor()
            if current is None:
                return
            next_index = index + 2
            if index <= current:
                continue
            if not 0 < len(block) <= limit:
                raise RuntimeError("协作分块大小异常")
            line = (json.dumps([self.key, index, self.ctx.worker_name]) + '\n').encode()
            tmp = self.root / 'peer.part'
            try:
                with tmp.open('wb') as f:
                    f.write(line)
                    f.write(hashlib.sha256(line + block).digest())
                    f.write(block)
                if self.cursor() is not None:
                    _publish(tmp, self.path(index))
            finally:
                _discard(tmp)
