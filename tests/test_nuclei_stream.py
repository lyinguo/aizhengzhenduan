"""Framing faults are injected at the socket boundary, not in model output."""
from contextlib import contextmanager
import socket
import struct
from types import SimpleNamespace

import numpy as np
import pytest

from app.core.errors import AppError
from app.services.analysis import tiled_nuclei as tiles
from app.services.analysis.base import AnalysisContext


@pytest.fixture
def stream(tmp_path, monkeypatch):
    root = tmp_path / "presets" / "nuclei_segmentation" / "pretrained"
    root.mkdir(parents=True)
    (root / "model.pth").touch()
    settings = SimpleNamespace(models_path=tmp_path, hovernext_profile="lizard-mitosis")
    ctx = AnalysisContext("test", "test", tmp_path, 3, 2, 2, None, None, tmp_path, device="cuda")
    rgb = np.arange(18, dtype=np.uint8).reshape(2, 3, 3)
    calls = []
    frames = []

    @contextmanager
    def connect(args):
        assert not calls or calls[-1].fileno() == -1
        parent, child = socket.socketpair()
        with parent, child:
            calls.append(parent)
            child.sendall(frames.pop(0))
            try:
                yield parent, None
            finally:
                child.settimeout(1)
                assert child.recv(8) == struct.pack(">II", 3, 2)
                assert child.recv(18) == rgb.tobytes()

    monkeypatch.setattr(tiles, "_stream", connect)
    monkeypatch.setattr(tiles, "BLOCK_TIMEOUT", .08)
    monkeypatch.setattr(tiles, "_WAIT_SLICE", .01)
    with tiles.predictor(settings, {"preset": "nuclei_segmentation"}, ctx) as predict:
        yield SimpleNamespace(ctx=ctx, calls=calls, frames=frames, run=lambda: predict(rgb, 14))


def test_partial_frame_retried_on_clean_connection(stream, caplog):
    stream.frames.extend([struct.pack(">I", 4) + b"{", struct.pack(">I", 2) + b"{}"])
    assert stream.run() == {}
    assert len(stream.calls) == 2
    assert "block=14 stage=payload" in caplog.text


def test_timeout_is_bounded(stream):
    stream.frames.extend([b"", b""])
    with pytest.raises(AppError) as error:
        stream.run()
    assert error.value.code == "NUCLEI_GPU_TIMEOUT"
    assert len(stream.calls) == 2 and all(s.fileno() == -1 for s in stream.calls)


def test_cancellation_interrupts_wait_without_restart(stream):
    stream.frames.append(b"")
    stream.ctx.is_cancelled = lambda: bool(stream.calls) and stream.calls[0].gettimeout() is not None
    with pytest.raises(RuntimeError, match="CANCELLED"):
        stream.run()
    assert len(stream.calls) == 1


def test_bad_length_is_not_retried(stream):
    stream.frames.append(struct.pack(">I", 0))
    with pytest.raises(RuntimeError, match="长度异常"):
        stream.run()
    assert len(stream.calls) == 1
