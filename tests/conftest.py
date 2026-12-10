import os
import sys
import tempfile
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "services" / "backend"
sys.path.insert(0, str(BACKEND))

os.environ.setdefault("DATA_ROOT", str(Path(tempfile.gettempdir()) / "lamina-test-data"))
os.environ.setdefault(
    "DATABASE_URL", "mysql+pymysql://lamina:lamina@127.0.0.1:3306/lamina?charset=utf8mb4"
)
