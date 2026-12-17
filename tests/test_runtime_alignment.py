import runpy
from pathlib import Path

import pytest


root = Path(__file__).resolve().parents[1]
align = runpy.run_path(str(root / "tools/align_runtime_code.py"))["align"]


def test_same_release_preserves_data_profiles_and_external_mounts():
    mounts = ["disk:/data", "/src/engine.py:/opt/hovernext/engine.py:ro"]
    services = {"api": {"volumes": mounts + ["old:/app/app/worker.py:ro"]},
                "worker-gpu1": {"volumes": mounts + [{"target": "/app/app", "read_only": True}]},
                "worker-retired": {"profiles": ["off"]}, "mysql": {}}
    assert align({"services": services}, root / "services/backend/app") == ["api", "worker-gpu1"]
    assert services["api"] == services["worker-gpu1"]
    assert services["api"]["volumes"][:-1] == mounts
    assert services["api"]["volumes"][-1]["read_only"]
    assert services["mysql"] == {} and services["worker-retired"] == {"profiles": ["off"]}


def test_refuses_writable_mounts_and_partial_releases(tmp_path):
    config = {"services": {"api": {"volumes": ["storage:/app/app/results"]}}}
    with pytest.raises(ValueError, match="Incomplete release"):
        align(config, tmp_path)
    with pytest.raises(ValueError, match="Unexpected mount"):
        align(config, root / "services/backend/app")
