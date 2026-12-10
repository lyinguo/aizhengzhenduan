"""Download BCI's real research checkpoint. Do not commit weights or patient data."""
import argparse
import hashlib
from pathlib import Path
import urllib.request
import zipfile

SOURCE = "https://github.com/bupt-ai-cz/BCI/releases/download/v1.0/trained_on_BCI.zip"
ARCHIVE_SHA256 = "00af1213a71a2b3e93d923651845d3a2945929939fbfd2bab2ac7f35b647aa3e"
WEIGHT_SHA256 = "af1cabeaca25e8fb44f6240498f83e8332186905999b2329277ae144833cde91"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--noncommercial-research", action="store_true", required=True,
                        help="Only run within the BCI noncommercial research terms")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    archive = args.output.with_suffix(".zip.part")
    with urllib.request.urlopen(SOURCE, timeout=60) as response, archive.open("wb") as out:
        for chunk in iter(lambda: response.read(1024 * 1024), b""):
            out.write(chunk)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("BCI archive checksum mismatch")
    with zipfile.ZipFile(archive) as z:
        weight = z.read("trained_on_BCI/latest_net_G.pth")
    if hashlib.sha256(weight).hexdigest() != WEIGHT_SHA256:
        raise ValueError("BCI checkpoint checksum mismatch")
    args.output.write_bytes(weight)
    archive.unlink()
    print(f"Verified BCI generator: {WEIGHT_SHA256}")


if __name__ == "__main__":
    main()
