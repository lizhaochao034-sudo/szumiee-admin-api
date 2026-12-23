"""挂载资料目录浏览及写入的 HTTP 接口。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.learning.dependencies import learning_connection
from app.library import folder_repository as repo, folder_schemas as s
from app.library.repository import count_files_by_folder, count_files_by_subtree, folder_transaction

router = APIRouter(prefix="/api/auth/library/folders", tags=["library"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权操作"},
                              503: {"description": "资料目录暂不可用"}})


def _with_counts(
    db: Connection,
    request: Request,
    admin: Admin,
    folders: list[s.Folder],
) -> list[s.FolderWithCounts]:
    """仅为响应中需要统计的目录批量补充直接子级计数。"""
    if not folders:
        return []
    folder_ids = [folder.folder_id for folder in folders]
    child_counts = repo.count_child_folders(db, folder_ids)
    file_counts = count_files_by_folder(db, request, admin, folder_ids)
    return [s.FolderWithCounts(
        **folder.model_dump(),
        child_folder_count=child_counts.get(folder.folder_id, 0),
        file_count=None if file_counts is None else file_counts.get(folder.folder_id, 0),
    ) for folder in folders]


@router.get("", summary="列出资料目录", response_model_exclude_unset=True,
            responses={404: {"description": "父目录不存在"}})
def list_folders(request: Request, admin: Admin, parent_id: UUID | None = None, kind: s.Kind | None = None,
                 include_archived: bool = False, offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
                 limit: Annotated[int, Query(ge=1, le=100)] = 20) -> s.FolderPage:
    """按父节点和分类分页；仅根目录列表返回子树文件数，归档目录仅供有业务权限的管理员查看。"""
    if include_archived and not admin.business_admin:
        raise HTTPException(403, "无权查看归档目录")
    with learning_connection(request, admin) as db:
        folders, next_offset = repo.list_folders(db, parent_id, kind, include_archived, offset, limit)
        items = [s.FolderListItem(**folder.model_dump()) for folder in _with_counts(db, request, admin, folders)]
        if parent_id is None and items:
            subtree_counts = count_files_by_subtree(db, request, admin, [item.folder_id for item in items])
            for item in items:
                item.subtree_file_count = None if subtree_counts is None else subtree_counts.get(item.folder_id, 0)
        return s.FolderPage(items=items, next_offset=next_offset)


@router.get("/{folder_id}/path", summary="读取资料目录路径", responses={404: {"description": "目录不存在"}})
def get_folder_path(request: Request, admin: Admin, folder_id: UUID) -> list[s.FolderWithCounts | s.Folder]:
    """返回从母菜单到指定目录的可见路径，仅末项附直接子级计数。"""
    with learning_connection(request, admin) as db:
        path = repo.folder_path(db, folder_id)
        return [*path[:-1], *_with_counts(db, request, admin, path[-1:])]


@router.post("", summary="新建资料目录", status_code=201, dependencies=[Depends(check_origin)],
             responses={404: {"description": "父目录不存在"}, 409: {"description": "目录冲突"}})
def create_folder(request: Request, admin: Admin, body: s.CreateFolder) -> s.Folder:
    """创建根目录或现有父目录的子节点。"""
    with folder_transaction(request, admin) as db:
        return repo.create_folder(db, body)


@router.patch("/{folder_id}", summary="更新资料目录", dependencies=[Depends(check_origin)],
              responses={404: {"description": "目录不存在"}, 409: {"description": "版本过期或目录冲突"}})
def update_folder(request: Request, admin: Admin, folder_id: UUID, body: s.UpdateFolder) -> s.Folder:
    """按当前版本更新目录并回传结果。"""
    with folder_transaction(request, admin) as db:
        return repo.update_folder(db, folder_id, body)
