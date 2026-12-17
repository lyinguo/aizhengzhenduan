"""Small, self-contained format examples and the manifest-free directory convention."""
import io
import json
import re
import shutil
import tempfile
import zipfile
from pathlib import PurePosixPath

from PIL import Image, ImageDraw, PngImagePlugin

from app.services.dataset_format import DEMO_TAG, FORMATS, NAMES, SPLITS, labels

MAX_BYTES = 512 * 1024**2


def folder_zip(uploads):
    """Preserve relative names without extracting anything on the request path."""
    if not uploads or len(uploads) > 5000 or sum(f.size or 0 for f in uploads) > MAX_BYTES:
        raise ValueError('请选择非空文件夹，每批最多 5000 个文件、512 MiB')
    names = set()
    stream = tempfile.TemporaryFile()
    try:
        with zipfile.ZipFile(stream, 'w') as archive:
            for upload in uploads:
                name = upload.filename or ''
                if not name or name in names or '\x00' in name or name.endswith('/'):
                    raise ValueError('文件名为空或重复，请检查文件夹中的路径')
                names.add(name)
                with archive.open(name, 'w') as output:
                    shutil.copyfileobj(upload.file, output)
        stream.seek(0)
        return stream
    except Exception:
        stream.close()
        raise


def directory_manifest(files, profile, *, detect_classes=False):
    """Build v2 data only for the five supported conventions. Never guess splits."""
    info = profile.source_info or {}
    if profile.kind not in NAMES or profile.data_type not in ('patch', 'image') or not files:
        raise ValueError('缺少 manifest.json，请按模板准备数据包')
    classification = profile.kind in ('tissue_semantic', 'tumor_heatmap')
    cells = profile.kind == 'nuclei_segmentation'
    target = 'annotations' if cells else 'targets'
    classes = labels(profile.label_schema)
    rows, partners = [], {}
    observed = set()
    for name in sorted(files):
        path = PurePosixPath(name)
        if classification and len(path.parts) < 3 and path.suffix.lower() in FORMATS:
            raise ValueError(f'{name} 缺少类别标注，请按 train/类别名/图片 放置或在清单中填写 label')
        if len(path.parts) != 3 or path.parts[0] not in SPLITS:
            raise ValueError(f'{name} 路径不符合示例，请按 train、val、test 分目录，或提供 manifest.json')
        split, directory, _ = path.parts
        sid = path.stem
        if not re.fullmatch(r'[\w.-]{1,128}', sid) or not sid.split('__')[0]:
            raise ValueError(f'{name} 文件名请用唯一来源编号，可加双下划线和图块编号')
        if not classification and directory == target:
            if (split, sid) in partners:
                raise ValueError(f'{name} 重复配对，请为每张原图保留一个同名目标文件')
            partners[split, sid] = name
            continue
        if path.suffix.lower() not in FORMATS:
            raise ValueError(f'{name} 请使用支持的图片格式，如 PNG、JPEG 或 TIFF')
        row = dict(id=sid, group_id=sid.split('__')[0], split=split, image=name)
        if classification:
            if not detect_classes and directory not in classes:
                raise ValueError(f'{name} 类别「{directory}」不在当前数据集内，请核对目录或在数据集设置中添加该类')
            observed.add(directory)
            row['label'] = directory
        elif directory != 'images':
            raise ValueError(f'{name} 请将原图放入 images，配套文件放入 {target}')
        rows.append(row)
    if classification and detect_classes:
        classes = labels(sorted(observed))
    if not classification:
        for row in rows:
            partner = partners.pop((row['split'], row['id']), None)
            if not partner:
                raise ValueError(f"{row['image']} 缺少 {target} 下的同名文件，请核对编号和划分")
            row['annotation' if cells else 'paired_image'] = partner
        if partners:
            raise ValueError(f'{next(iter(partners.values()))} 缺少 images 下的同名原图')
    return dict(schema_version=2, kind=profile.kind, data_type=profile.data_type,
                version=info.get('draft_version', 'v1'), classes=classes, samples=rows,
                provenance={key: info.get(key, '') for key in ('source','license')})


def example_package(kind, classes):
    """Geometric fixtures only. They are tagged so they cannot become training revisions."""
    if kind not in NAMES:
        raise ValueError('请选择五个核心模型之一')
    classification = kind in ('tissue_semantic', 'tumor_heatmap')
    if classification and (not 2 <= len(classes) <= 32 or
                           any(not re.fullmatch(r'[\w-][\w. -]*', c) for c in classes)):
        raise ValueError('示例支持 2 至 32 个可作为文件夹名的类别，请检查类别或使用预置标签')
    if kind == 'tumor_heatmap' and 'tumor' not in classes:
        raise ValueError('肿瘤分析需要 tumor 类别')
    cells = kind == 'nuclei_segmentation'
    if cells and not classes:
        raise ValueError('当前模型缺少细胞核类别')
    output = io.BytesIO()
    tag = PngImagePlugin.PngInfo()
    tag.add_text(DEMO_TAG, kind)
    with zipfile.ZipFile(output, 'w') as archive:
        def save(path, image):
            data = io.BytesIO()
            image.save(data, 'PNG', pnginfo=tag)
            archive.writestr(path, data.getvalue())

        index = 0
        # Repeat each class with distinct IDs to demonstrate multi-image folders.
        categories = [label for label in classes for _ in range(3)] if classification else ['images']
        for split in SPLITS:
            for category in categories:
                index += 1
                sid = f'case{index:03}'
                image = Image.new('RGB', (256, 256), (240-index//200, 220, 244-index%200))
                target = Image.new('L', image.size) if kind == 'virtual_shg' else Image.new('RGB', image.size, 'white')
                instances = []
                for i in range(len(classes) if cells else 9):
                    x, y = 28 + 56*(i%4) + index%11, 32 + 60*(i//4)
                    polygon = [(x-12,y), (x,y-15), (x+13,y), (x,y+15)]
                    ImageDraw.Draw(image).polygon(polygon, fill=(90+i*7, 61, 150))
                    if cells:
                        instances.append(dict(type=classes[i],points=polygon))
                    elif not classification:
                        ImageDraw.Draw(target).polygon(polygon,fill=180 if target.mode=='L' else (142,86,30))
                save(f'{split}/{category}/{sid}.png', image)
                if cells:
                    archive.writestr(f'{split}/annotations/{sid}.json', json.dumps(
                        dict(sample_id=sid,instances=instances), indent=2))
                elif not classification:
                    save(f'{split}/targets/{sid}.png',target)
    return output.getvalue()
