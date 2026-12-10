"""Download the officially published, Apache-2.0 Qwen model; never commit its weights."""
import argparse
import hashlib
from pathlib import Path
import urllib.request

MODEL_FILE = "Qwen3-4B-Q4_K_M.gguf"
SHA256 = "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5"
SOURCE = "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/" + MODEL_FILE


def verify(path: Path) -> None:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != SHA256:
        raise ValueError("Model checksum mismatch; the file is not enabled")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mirror", default="https://huggingface.co",
                        choices=["https://huggingface.co", "https://hf-mirror.com"])
    args = parser.parse_args()
    path = args.output.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        partial = path.with_suffix(".part")
        url = SOURCE.replace("https://huggingface.co", args.mirror)
        with urllib.request.urlopen(url, timeout=60) as response, partial.open("wb") as target:
            for chunk in iter(lambda: response.read(1024 * 1024), b""):
                target.write(chunk)
        verify(partial)
        partial.replace(path)
    verify(path)
    print(f"Verified {path.name}: {SHA256}")


if __name__ == "__main__":
    main()
