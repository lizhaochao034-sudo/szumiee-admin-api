"""限制资料上传请求大小、解析表单并识别可预览内容。"""

from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import PurePosixPath
import unicodedata

from anyio import CancelScope
from fastapi import HTTPException, Request
from pydantic import ValidationError
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect

from app.library.schemas import UploadInput

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_BODY_BYTES = MAX_FILE_BYTES + 32 * 1024
_IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
_DOWNLOAD_EXTENSIONS = frozenset(".pdf .doc .docx .xls .xlsx .ppt .pptx .txt .csv .md .zip .7z .json .odt .ods .odp".split())


@dataclass(frozen=True)
class Upload:
    """可存入资料库的文件名、服务端判定媒体类型及文件数据。"""

    filename: str
    media_type: str
    content: bytes


class _BodyTooLarge(MultiPartException):
    """交由 multipart 解析器清理临时文件的超限异常。"""


async def _bounded_body(request: Request) -> AsyncIterator[bytes]:
    """限制整个上传请求，包括未声明 Content-Length 的请求。"""
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise _BodyTooLarge("上传请求超过大小限制")
        yield chunk


def _media_type(filename: str, data: bytes, *, avatar: bool) -> str:
    """只允许扩展名和文件头一致的光栅图像内联预览。"""
    extension = PurePosixPath(filename).suffix.lower()
    if extension in _IMAGE_TYPES:
        if extension == ".png":
            valid = data.startswith(b"\x89PNG\r\n\x1a\n")
        elif extension in {".jpg", ".jpeg"}:
            valid = data.startswith(b"\xff\xd8\xff")
        else:
            valid = data.startswith(b"RIFF") and data[8:12] == b"WEBP"
        if valid:
            return _IMAGE_TYPES[extension]
        raise HTTPException(415, "图像内容与扩展名不符")
    if avatar or extension not in _DOWNLOAD_EXTENSIONS:
        raise HTTPException(415, "文件格式不受支持")
    return "application/octet-stream"


async def parse_upload(request: Request) -> tuple[UploadInput, Upload]:
    """解析单文件 multipart 表单并在返回前释放临时文件。

    Args:
        request: 已通过来源、身份和写开关检查的 HTTP 请求。

    Returns:
        校验后的元数据及上传文件。

    Raises:
        HTTPException: 上传格式、大小、字段或文件媒体类型不合法。
    """
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "multipart/form-data":
        raise HTTPException(415, "请使用 multipart/form-data")
    size = request.headers.get("content-length", "")
    if size.isascii() and size.isdecimal() and (len(size) > 10 or int(size) > MAX_BODY_BYTES):
        raise HTTPException(413, "上传请求超过大小限制")
    try:
        form = await MultiPartParser(request.headers, _bounded_body(request), max_files=1,
                                    max_fields=len(UploadInput.model_fields), max_part_size=8192).parse()
    except _BodyTooLarge:
        raise HTTPException(413, "上传请求超过大小限制") from None
    except (MultiPartException, ClientDisconnect, ValueError):
        raise HTTPException(422, "上传表单格式无效") from None
    try:
        files = form.getlist("file")
        if len(files) != 1 or not isinstance(files[0], UploadFile):
            raise HTTPException(422, "请上传一个文件")
        fields = {}
        for key, value in form.multi_items():
            if key == "file":
                continue
            if key not in UploadInput.model_fields or key in fields or not isinstance(value, str):
                raise HTTPException(422, "上传表单字段无效")
            fields[key] = value
        try:
            payload = UploadInput.model_validate(fields)
        except ValidationError:
            raise HTTPException(422, "上传表单字段无效") from None
        file = files[0]
        name = PurePosixPath((file.filename or "").replace("\\", "/")).name.strip()
        if not name or name in {".", ".."} or len(name) > 255 or any(
            unicodedata.category(char).startswith("C") for char in name
        ):
            raise HTTPException(422, "文件名无效")
        data = await file.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise HTTPException(413, "单个文件最多 10 MiB")
        if file.size is not None and len(data) != file.size:
            raise OSError("资料临时文件大小与上传记录不符")
        if not data:
            raise HTTPException(422, "文件为空")
        if payload.purpose == "template" and (
            PurePosixPath(name).suffix.lower() != ".pdf" or not data.startswith(b"%PDF-")
        ):
            raise HTTPException(415, "证书模板仅支持 PDF 文件")

        return payload, Upload(name, _media_type(name, data, avatar=payload.purpose == "avatar"), data)
    finally:
        with CancelScope(shield=True):
            await form.close()
