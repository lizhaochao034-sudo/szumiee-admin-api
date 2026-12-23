"""提供 A41–A46 资料文件接口。"""

from dataclasses import dataclass
from time import monotonic
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import SecretStr
from starlette.concurrency import run_in_threadpool
from starlette.responses import Response

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.learning.common import Limit, Offset, Page
from app.library import repository
from app.library.route_archives import listRouteArchiveFiles
from app.library.schemas import (
    ArchivedFile, EditFile, FileDetail, FileQuery, FileReadDetail, FileSummary, RouteArchivePage, UploadInput, Version,
)
from app.learning.diagnostics import database_unavailable
from app.library.uploads import parse_upload

router = APIRouter(prefix="/api/auth/library/files", tags=["library"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权执行操作"},
                              503: {"description": "资料服务暂不可用"}})
route_archives_router = APIRouter(prefix="/api/auth/library", tags=["library"], route_class=AuthRoute,
                                  responses={401: {"description": "请先登录"}})


@route_archives_router.get("/route-archives", summary="分页查询路线归档资料", responses={
    403: {"description": "仅有业务权限的管理员可查看路线归档资料"},
    503: {"description": "路线归档资料来源暂不可用"},
})
def getRouteArchiveFiles(request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 20) -> RouteArchivePage:
    """列出可通过归档路线保留的发布快照核实的资料版本。"""
    if not admin.business_admin:
        raise HTTPException(403, "仅有业务权限的管理员可查看路线归档资料")
    with repository.transaction(request, admin) as connection:
        return listRouteArchiveFiles(connection, request, admin, offset, limit)


_WRITE = [Depends(check_origin)]
_CONFLICT = {"description": "资料版本冲突或仍存在业务引用"}
_NOT_FOUND = {"description": "资料不存在或不可见"}
_UPLOAD_FORM = {"requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
    "type": "object", "required": ["file", "purpose"], "additionalProperties": False,
    "properties": {"file": {"type": "string", "format": "binary"}, **UploadInput.model_json_schema()["properties"]},
}}}}}


@dataclass(frozen=True)
class WriteAccess:
    """已获写入资格的管理员及专用连接地址。"""

    admin: Identity
    source: SecretStr


def writable(request: Request, admin: Admin) -> WriteAccess:
    """在业务处理前检查写入开关并取得专用连接。"""
    return WriteAccess(admin, repository.require_write(request, admin))


Writer = Annotated[WriteAccess, Depends(writable)]


@router.get("", response_model=Page[FileSummary])
def list_files(request: Request, admin: Admin, filters: Annotated[FileQuery, Query()]) -> Page[FileSummary]:
    """分页列出当前管理员可见的资料，可选返回引用数量。"""
    with repository.transaction(request, admin) as connection:
        return repository.list_files(connection, request, admin, filters)


@router.get("/{file_id}", response_model=FileReadDetail, responses={404: _NOT_FOUND})
def get_file(request: Request, admin: Admin, file_id: UUID) -> FileReadDetail:
    """查询资料详情、可见引用及有业务权限的管理员可见的课程固定引用。"""
    with repository.transaction(request, admin) as connection:
        return repository.read_file_detail(connection, request, admin, file_id)


@router.post("", status_code=201, response_model=FileDetail, dependencies=_WRITE, openapi_extra=_UPLOAD_FORM,
             responses={404: _NOT_FOUND, 409: _CONFLICT, 413: {"description": "上传内容超过大小限制"},
                        415: {"description": "上传格式不受支持"}, 422: {"description": "上传表单无效"}})
async def upload_file(request: Request, writer: Writer) -> FileDetail:
    """上传新资料文件或追加一个内容版本。"""
    started = monotonic()
    try:
        payload, upload = await parse_upload(request)
    except OSError as error:
        raise database_unavailable(request, "library.upload", started, "资料文件暂不可用", error) from None

    def persist() -> FileDetail:
        """在线程池中执行同步的资料写事务。"""
        with repository.transaction(request, writer.admin, write_source=writer.source) as connection:
            return repository.save_upload(connection, request, writer.admin, payload, upload)

    return await run_in_threadpool(persist)


@router.patch("/{file_id}", response_model=FileDetail, dependencies=_WRITE,
              responses={404: _NOT_FOUND, 409: _CONFLICT})
def edit_file(request: Request, writer: Writer, file_id: UUID, patch: EditFile) -> FileDetail:
    """按预期版本原子编辑资料元数据及引用。"""
    with repository.transaction(request, writer.admin, write_source=writer.source) as connection:
        return repository.edit(connection, request, writer.admin, file_id, patch)


@router.get("/{file_id}/content", response_class=Response, responses={
    200: {"description": "通过访问检查的资料文件", "content": {
        media: {"schema": {"type": "string", "format": "binary"}}
        for media in ("application/octet-stream", "image/png", "image/jpeg", "image/webp")}},
    404: _NOT_FOUND, 415: {"description": "此文件只可下载"},
})
def get_content(request: Request, admin: Admin, file_id: UUID,
                disposition: Literal["preview", "download"] = "download",
                content_version: Version | None = Query(default=None, ge=1, lt=2**63 - 1)) -> Response:
    """按当前访问权限返回指定内容版本，省略版本时读取最新内容。"""
    with repository.transaction(request, admin) as connection:
        row = repository.content(connection, request, admin, file_id, content_version)
    preview = disposition == "preview"
    if preview and row.media_type == "application/octet-stream":
        raise HTTPException(415, "此文件只可下载")
    encoded = quote(row.filename, safe="")
    verb = "inline" if preview else "attachment"
    return Response(row.content, media_type=row.media_type if preview else "application/octet-stream", headers={
        "Content-Disposition": f"{verb}; filename*=UTF-8''{encoded}",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    })


@router.delete("/{file_id}", response_model=ArchivedFile, dependencies=_WRITE,
               responses={404: _NOT_FOUND, 409: _CONFLICT})
def archive_file(request: Request, writer: Writer, file_id: UUID, expected_version: Version = Query()) -> ArchivedFile:
    """按预期版本归档资料，仍有关联时返回冲突。"""
    with repository.transaction(request, writer.admin, write_source=writer.source) as connection:
        return repository.archive(connection, request, writer.admin, file_id, expected_version)
