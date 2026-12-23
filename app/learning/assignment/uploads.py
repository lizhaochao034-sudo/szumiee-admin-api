"""作业 multipart 解析、附件校验和临时文件生命周期。"""

from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import PurePosixPath
from time import monotonic
from uuid import UUID, uuid4

from anyio import CancelScope
from fastapi import HTTPException, Request
from starlette.datastructures import FormData, UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect

from app.learning.diagnostics import database_unavailable

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_ATTACHMENTS = 5
MAX_BODY_BYTES = (MAX_ATTACHMENTS + 1) * MAX_FILE_BYTES + 128 * 1024
ATTACHMENT_EXTENSIONS = frozenset(".pdf .docx .xlsx .pptx .txt .csv .md .zip .7z .png .jpg .jpeg .webp".split())


@dataclass(frozen=True)
class Upload:
    """一份已校验的上传文件和供事务读取的临时句柄。"""

    file_id: UUID
    name: str
    file: UploadFile
    size_bytes: int


@dataclass(frozen=True)
class AssignmentInput:
    """归一化后的作业表单、待存文件和待移除附件。"""

    name: str
    description: str | None
    description_provided: bool
    revision: str | None
    requirement: Upload | None
    attachments: list[Upload]
    removals: list[str]


async def bounded_body(request: Request) -> AsyncGenerator[bytes, None]:
    """流式限制整个请求，包括没有 Content-Length 的上传。

    Args:
        request: 提供 multipart 请求体的 HTTP 请求。

    Yields:
        大小仍在限制内的请求体数据块。

    Raises:
        HTTPException: 请求体累计超过限制时返回 413。
    """
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise HTTPException(413, "上传请求超过大小限制")
        yield chunk


def read_field(form: FormData, key: str, maximum: int) -> str | None:
    """校验单值文本字段并去除首尾空白。

    Args:
        form: 已解析的 multipart 表单。
        key: 待读取的字段名。
        maximum: 去除首尾空白后的最大字符数。

    Returns:
        有效文本，缺失或空值返回 None。

    Raises:
        HTTPException: 字段重复、格式、长度或字符无效时返回 422。
    """
    fields = form.getlist(key)
    if not fields:
        return None
    if len(fields) != 1 or not isinstance(fields[0], str):
        raise HTTPException(422, f"{key} 格式无效")
    value = fields[0].strip()
    if len(value) > maximum or "\x00" in value:
        raise HTTPException(422, f"{key} 长度或字符无效")
    return value or None


async def read_upload(file: str | UploadFile, *, requirement: bool = False) -> Upload:
    """校验单个文件并保留可供事务读取的临时文件句柄。

    Args:
        file: multipart 字段中的文件或文本值。
        requirement: 此文件是否为作业要求 PDF。

    Returns:
        带有文件标识和大小的上传对象，文件指针位于起始处。

    Raises:
        HTTPException: 文件过大、扩展名不受支持或内容校验失败。
    """
    if not isinstance(file, UploadFile):
        raise HTTPException(422, "附件格式无效")
    # 文件名仅用于显示和下载，不作为存储路径。
    name = PurePosixPath((file.filename or "").replace("\\", "/")).name.strip()
    if name in ("", ".", "..") or len(name) > 255 or any(ord(char) < 32 or ord(char) == 127 for char in name):
        raise HTTPException(422, "文件名无效")
    extension = PurePosixPath(name).suffix.lower()
    if (requirement and extension != ".pdf") or (not requirement and extension not in ATTACHMENT_EXTENSIONS):
        raise HTTPException(415, "文件格式不受支持")
    # Starlette 在 multipart 解析时累计每个文件的字节数。
    size = file.size
    assert size is not None
    if size > MAX_FILE_BYTES:
        raise HTTPException(413, "每个文件最多 10 MiB")
    if not size or (extension == ".pdf" and await file.read(5) != b"%PDF-"):
        raise HTTPException(422, "文件为空或 PDF 格式无效")
    if extension == ".pdf":
        await file.seek(0)
    return Upload(uuid4(), name, file, size)


@asynccontextmanager
async def parse_upload(request: Request, *, creating: bool) -> AsyncIterator[AssignmentInput]:
    """解析并校验作业表单，在写入期间持有临时文件。

    Args:
        request: 提供 multipart 请求体的 HTTP 请求。
        creating: 是否为创建请求。创建时要求 PDF，更新时要求版本。

    Yields:
        校验完成的作业输入。离开上下文后文件句柄关闭。

    Raises:
        HTTPException: 请求体过大、内容类型不符或表单校验失败。
    """
    started = monotonic()
    content_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if content_type != "multipart/form-data":
        raise HTTPException(415, "请使用 multipart/form-data")
    size = request.headers.get("content-length")
    if size and size.isdecimal() and int(size) > MAX_BODY_BYTES:
        raise HTTPException(413, "上传请求超过大小限制")
    # Starlette 会在解析异常（包括请求体超限、断开及取消）时关闭已打开的临时文件。
    try:
        form = await MultiPartParser(request.headers, bounded_body(request), max_files=MAX_ATTACHMENTS + 1,
                                     max_fields=MAX_ATTACHMENTS + 4, max_part_size=48 * 1024).parse()
    except OSError as error:
        raise database_unavailable(request, "assignment.upload", started, "大作业保存暂不可用", error) from None
    except (MultiPartException, ClientDisconnect):
        raise HTTPException(422, "上传表单格式无效或文件数超限") from None
    try:
        allowed = {"name", "description", "requirement_pdf", "attachments"}
        if not creating:
            allowed.update(("revision", "remove_attachment_ids"))
        if not set(form).issubset(allowed):
            raise HTTPException(422, "上传表单包含未知字段")
        name = read_field(form, "name", 200)
        description = read_field(form, "description", 10000)
        revision = read_field(form, "revision", 20)
        if not name or (not creating and not revision):
            raise HTTPException(422, "请填写作业名称和所需版本")
        requirement = form.getlist("requirement_pdf")
        attachments = form.getlist("attachments")
        if len(requirement) > 1 or (creating and not requirement):
            raise HTTPException(422, "请上传一份作业要求 PDF")
        if len(attachments) > MAX_ATTACHMENTS:
            raise HTTPException(422, "配套资料最多 5 份")
        try:
            removals = [str(UUID(value)) for value in form.getlist("remove_attachment_ids")]
        except (ValueError, TypeError, AttributeError):
            raise HTTPException(422, "待移除的资料 ID 无效") from None
        if len(removals) != len(set(removals)) or len(removals) > MAX_ATTACHMENTS:
            raise HTTPException(422, "待移除的资料重复或超限")
        try:
            data = AssignmentInput(
                name,
                description,
                "description" in form,
                revision,
                await read_upload(requirement[0], requirement=True) if requirement else None,
                [await read_upload(file) for file in attachments],
                removals,
            )
        except OSError as error:
            raise database_unavailable(request, "assignment.upload", started, "大作业保存暂不可用", error) from None
        yield data
    finally:
        with CancelScope(shield=True):
            await form.close()
