"""Short-lived job-only download grants; never put a session access token in a URL."""
import hashlib
import hmac
import time
from pathlib import Path
from app.core.config import get_settings
from app.core.errors import AppError


def signature(project,job,user,expires):
    payload=f'native-prediction-v1:{project}:{job}:{user}:{expires}'.encode()
    return hmac.new(get_settings().app_secret.encode(),payload,hashlib.sha256).hexdigest()


def verify(project,job,user,expires,grant):
    if expires<int(time.time()) or expires>int(time.time())+600 or not hmac.compare_digest(signature(project,job,user,expires),grant):
        raise AppError('DOWNLOAD_EXPIRED','下载授权已过期或无效，请重新导出',403)


def prediction_path(job):
    streaming=(job.result_json or {}).get('streaming') or {}
    name=streaming.get('raw_file')
    if job.state!='succeeded' or not job.artifact_dir or name not in {'virtual-shg-raw.tiff','virtual-her2.tiff','lung-mask.tiff'}:
        raise AppError('RESULT_NOT_READY','尚无完整整片 TIFF 结果',409)
    path=Path(job.artifact_dir)/name
    if not path.is_file():raise AppError('NOT_FOUND','整片结果文件不存在',404)
    return path
