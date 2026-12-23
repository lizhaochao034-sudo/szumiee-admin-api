"""提供已登录管理员可用的后台账号目录入口。"""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Request

from app.admin_accounts import lifecycle, repository
from app.admin_accounts.changes import RoleChange, RoleReceipt, changeRole
from app.admin_accounts.schemas import AdminAccountDetail, AdminAccountQuery, AdminAccountSummary
from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning.common import Page
from app.members.schemas import SafeText


router = APIRouter(prefix="/api/auth/admin-accounts", tags=["admin-accounts"], route_class=AuthRoute,
                   responses={
                       401: {"description": "请先登录"}, 403: {"description": "无权查看后台账号"},
                       503: {"description": "认证或账号数据源暂不可用"},
                   })


@router.get("", summary="查询后台管理员账号名单")
def list_admin_accounts(request: Request, admin: Admin, query: Annotated[AdminAccountQuery, Query()]) -> Page[AdminAccountSummary]:
    """查询当前认证来源的后台账号名单。

    Args:
        request: 提供认证配置的请求。
        admin: 已认证的后台管理员。
        query: 查询条件及分页参数。

    Returns:
        后台账号摘要分页。
    """
    with repository.directory_connection(request) as (connection, table):
        return repository.list_accounts(connection, table, query)


@router.patch("/{admin_account_id:path}/role", summary="更新管理员身份",
              responses={404: {"description": "账号不存在"}, 409: {"description": "账号状态或版本冲突"}})
def updateRole(request: Request, admin: Admin, admin_account_id: str, body: RoleChange) -> RoleReceipt:
    """超管按详情版本变更其他在任管理员的身份。"""
    return changeRole(request, admin, admin_account_id, body)


@router.get("/{admin_account_id:path}", summary="读取后台管理员账号详情",
            responses={404: {"description": "后台管理员账号不存在"}})
def get_admin_account(request: Request, admin: Admin,
                      admin_account_id: Annotated[SafeText, Path(min_length=1, max_length=256)]) -> AdminAccountDetail:
    """读取单个后台管理员账号的公开详情。

    Args:
        request: 提供认证配置的请求。
        admin: 已认证的后台管理员。
        admin_account_id: 当前认证来源中的管理员标识。

    Returns:
        后台管理员账号详情。

    Raises:
        HTTPException: 查无记录时返回 404。
    """
    with repository.directory_connection(request) as (connection, table):
        account = repository.get_account(connection, table, admin_account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="后台管理员账号不存在")
    return account


@router.post("", status_code=201, responses={409: {"description": "后台账号已存在"}})
def create(request: Request, admin: Admin, body: lifecycle.NewAccount) -> lifecycle.Created:
    """新建独立普通管理员并一次性签发首次登录凭据。"""
    return lifecycle.create_account(request, admin, body)


@router.patch("/{admin_account_id:path}/status", responses={404: {}, 409: {}})
def set_status(request: Request, admin: Admin, admin_account_id: str,
               body: lifecycle.StatusChange) -> lifecycle.StatusReceipt:
    """按版本停用或启用其他普通管理员账号。"""
    return lifecycle.change_status(request, admin, admin_account_id, body)
