"""Local copies of originals, separate from the gallery and ZIP downloads."""

import io
import shutil
import tempfile
from contextlib import suppress
from pathlib import Path, PureWindowsPath

from fastapi import HTTPException


def validate_directory(value: str) -> str:
    value = value.strip()
    if not value:
        return ""
    if value.startswith('"') and value.endswith('"'):
        value = value[1:-1]  # Windows Explorer's Copy as path
    path = Path(value)
    if not path.is_absolute() or path.drive.startswith("\\\\") or "\x00" in value:
        raise HTTPException(422, "请输入本机文件夹的完整路径")
    try:
        path = path.resolve(strict=True)
        if not path.is_dir() or path.drive.startswith("\\\\"):
            raise HTTPException(422, "请选择本机已有的文件夹")
        # Test actual creation, including Windows ACLs, before replacing a good setting.
        with tempfile.NamedTemporaryFile(dir=path, prefix=".lumina-"):
            pass
    except (OSError, ValueError, RuntimeError) as exc:
        raise HTTPException(422, "下载文件夹不存在或无法写入，请检查路径和权限") from exc
    return str(path)


def _create_unique(folder: Path, name: str):
    if PureWindowsPath(name).name != name:
        raise HTTPException(422, "图片文件名无效")
    stem, ext = name.rsplit(".", 1)
    # Leave space for the extension and collision suffix on byte-limited filesystems.
    stem = stem.encode("utf-8")[:230].decode("utf-8", "ignore").strip(" .") or "未命名"
    if PureWindowsPath(stem).is_reserved():
        stem = "_" + stem
    for index in range(10000):
        suffix = f" ({index})" if index else ""
        try:
            # Exclusive creation also protects against concurrent downloads.
            return (folder / f"{stem}{suffix}.{ext}").open("xb")
        except FileExistsError:
            continue
    raise HTTPException(409, "同名文件过多，请更换图片下载目录")


def save_original(directory: str, name: str, source: Path | bytes) -> str:
    """Only server-generated image names and already-authorized sources reach here."""
    if not directory:
        raise HTTPException(409, "尚未设置图片下载目录，请刷新页面后重试")
    try:
        with (io.BytesIO(source) if isinstance(source, bytes) else source.open("rb")) as original:
            output = _create_unique(Path(directory), name)
            target = Path(output.name)
            try:
                with output:
                    shutil.copyfileobj(original, output)
            except OSError:
                with suppress(OSError):
                    target.unlink()
                raise
            return target.name
    except OSError as exc:
        raise HTTPException(507, "保存图片失败，请检查下载目录、写入权限和磁盘空间") from exc
