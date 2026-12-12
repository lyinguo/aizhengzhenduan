"""Use an existing, checksum-verified original SVS without changing public slide IDs."""
from functools import lru_cache
from pathlib import Path
import hashlib
import math
from app.core.config import get_settings
from app.services.gdc_slide_io import GdcSlideReader
from app.services.slide_io import get_reader


@lru_cache(maxsize=16)
def _checksums(path,size,mtime_ns):
    md5=hashlib.md5();sha256=hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda:stream.read(4*1024*1024),b''):
            md5.update(chunk);sha256.update(chunk)
    return md5.hexdigest(),sha256.hexdigest()


def verified_analysis_reader(reader):
    if not isinstance(reader,GdcSlideReader):return reader,getattr(reader,'source_provenance',{'mode':'local-slide-reader','source_level':0})
    entry=reader.entry
    provenance={'provider':'NCI-GDC','file_id':reader.file_id,'source_level':0,'mode':'official-native-tile-streaming'}
    directory=get_settings().gdc_native_sources_dir
    if not directory:return reader,provenance
    root=Path(directory).resolve();path=root/entry['file_name']
    if not path.is_file():return reader,provenance
    if not path.resolve().is_relative_to(root):raise RuntimeError('原始切片缓存路径超出已配置目录')
    stat=path.stat()
    if stat.st_size!=entry['file_size']:raise RuntimeError('原始 SVS 大小与公开目录不符，未执行分类')
    actual_md5,sha256=_checksums(str(path),stat.st_size,stat.st_mtime_ns)
    if actual_md5!=entry['md5']:raise RuntimeError('原始 SVS 校验和与公开目录不符，未执行分类')
    native=get_reader(str(path));meta=native.metadata()
    if (meta.width0,meta.height0)!=(entry['width'],entry['height']):raise RuntimeError('原始 SVS 尺寸与切片坐标不一致')
    for key in ['mpp_x','mpp_y']:
        expected=entry.get(key);actual=getattr(meta,key)
        if expected and (not actual or not math.isclose(expected,actual,rel_tol=.01)):
            raise RuntimeError('原始 SVS 像素标定与切片目录不一致')
    return native,{**provenance,'mode':'verified-original-svs','md5':actual_md5,'sha256':sha256,'file_bytes':stat.st_size,'checksum_verified':True,'dimensions_verified':True,'calibration_verified':True}
