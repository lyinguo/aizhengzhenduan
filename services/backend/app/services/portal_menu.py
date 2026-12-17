"""Public navigation and editable menu configuration share the same ordered rows."""
from urllib.parse import urlsplit

from app.core.errors import AppError

DEFAULT = [
    {"label": "预置模型库", "href": "#models"},
    {"label": "数据概况", "href": "#coverage"},
    {"label": "后台工作台", "href": "/console"},
]
# This original seed was ignored by the old header. Leave the database untouched
# until an administrator explicitly publishes a replacement.
_LEGACY = [
    {"label": "介绍", "href": "#introduction"},
    {"label": "数据覆盖", "href": "#coverage"},
    {"label": "标注积累", "href": "#annotations"},
    {"label": "功能演示", "href": "#workspace"},
    {"label": "工作台", "href": "/console"},
]
_TARGETS = {"#models", "#coverage", "#annotations", "#workspace", "#data", "#introduction",
            "/", "/console", "/viewer"}


def _target(href):
    if href.startswith("/#"):
        href = href[1:]
    if href in _TARGETS:
        return href
    if not href or len(href) > 2048 or "\\" in href or any(c.isspace() or not c.isprintable() for c in href):
        return None
    try:
        url = urlsplit(href)
        if href.startswith(("/console/", "/viewer/", "/viewer?")) and not url.netloc:
            return href
        if (href.lower().startswith("https://") and url.hostname and url.username is None
                and (url.port is None or url.port > 0)):
            return href
    except ValueError:
        pass
    return None


def menu_rows(value, *, saving=False):
    if not saving and (not isinstance(value, list) or value == _LEGACY):
        value = DEFAULT
    if not isinstance(value, list):
        raise AppError("INVALID_MENU", "菜单必须是列表", 422)
    rows = []
    seen = set()
    for index, item in enumerate(value, 1):
        row = item if isinstance(item, dict) else {}
        label, href = row.get("label"), row.get("href")
        label = label.strip() if isinstance(label, str) else ""
        href = _target(href.strip()) if isinstance(href, str) else None
        visible = row.get("visible", True)
        error = None
        if not label or len(label) > 32 or not label.isprintable():
            error = "名称需填写 1 至 32 个可见字符"
        elif not href:
            error = "请选择站内页面或填写有效的 HTTPS 网址"
        elif href in seen:
            error = "跳转位置重复"
        elif not isinstance(visible, bool):
            error = "显示状态无效"
        if error:
            if saving:
                raise AppError("INVALID_MENU", f"第 {index} 项菜单，{error}", 422)
            continue
        seen.add(href)
        rows.append({"label": label, "href": href, "visible": visible})
    return rows
