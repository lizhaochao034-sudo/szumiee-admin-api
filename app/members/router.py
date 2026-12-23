"""提供后台成员名单、档案和培训状态的 HTTP 入口。"""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Request

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning.dependencies import learning_connection
from app.members import mutations, repository
from app.members.schemas import MemberDetail, MemberPage, MemberQuery, SafeText

router = APIRouter(prefix="/api/auth/members", tags=["members"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权查看成员"},
                              503: {"description": "共享库或认证暂不可用"}})


@router.get("", summary="查询成员名单")
def list_members(request: Request, admin: Admin, query: Annotated[MemberQuery, Query()]) -> MemberPage:
    """查询后台人员列表及选人所需的成员摘要。

    Args:
        request: 提供共享业务库连接配置的请求。
        admin: 已认证的后台管理员。
        query: 成员筛选及分页参数。

    Returns:
        匹配成员的当前页。
    """
    with learning_connection(request, admin) as connection:
        return repository.list_members(connection, query)


@router.get("/{account_id:path}", summary="读取成员档案", responses={404: {"description": "成员不存在"}})
def get_member(request: Request, admin: Admin,
               account_id: Annotated[SafeText, Path(min_length=1, max_length=256)]) -> MemberDetail:
    """按成员业务账号 ID 获取档案。

    Args:
        request: 提供共享业务库连接配置的请求。
        admin: 已认证的后台管理员。
        account_id: 共享业务库中的成员账号 ID。

    Returns:
        匹配的成员档案。

    Raises:
        HTTPException: 成员不存在时返回 404。
    """
    with learning_connection(request, admin) as connection:
        member = repository.get_member(connection, account_id)
    if member is None:
        raise HTTPException(status_code=404, detail="成员不存在")
    return member


@router.patch("/{account_id:path}/association-status", summary="更新成员协会状态", responses={
    404: {"description": "成员不存在"}, 409: {"description": "档案版本已变化"},
})
def change_association_status(request: Request, admin: Admin,
                              account_id: Annotated[SafeText, Path(min_length=1, max_length=256)],
                              body: mutations.AssociationStatusChange) -> MemberDetail:
    """有业务权限的管理员按档案版本更新协会状态，并回读完整成员资料。"""
    with mutations.write_connection(request, admin) as connection:
        return repository.update_association_status(
            connection, account_id, body.status, body.expected_revision, admin.id)


@router.patch("/{account_id:path}", summary="更新成员档案", responses={
    404: {"description": "成员不存在"}, 409: {"description": "档案版本已变化"},
})
def patch_member(request: Request, admin: Admin, account_id: Annotated[SafeText, Path(min_length=1, max_length=256)],
                 body: mutations.MemberPatch) -> MemberDetail:
    """按预期版本局部更新成员基础档案。

    Args:
        request: 提供请求来源和写入配置。
        admin: 当前后台管理员。
        account_id: 成员档案的业务主键。
        body: 所需变更与当前档案版本。

    Returns:
        含新版本的成员详情。
    """
    with mutations.write_connection(request, admin) as connection:
        return mutations.update_member(connection, account_id, body)


@router.post("/training-status-changes", summary="批量调整培训状态")
def change_training(request: Request, admin: Admin, body: mutations.TrainingChange) -> mutations.TrainingBatch:
    """对当前学员批量调整培训状态。

    Args:
        request: 提供请求来源和写入配置。
        admin: 当前后台管理员。
        body: 账号列表与目标培训状态。

    Returns:
        顺序与输入一致的逐项结果。
    """
    with mutations.write_connection(request, admin) as connection:
        return mutations.change_training(connection, body)
