"""徽章定义维护、批量颁发和历史流水。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from starlette.responses import Response

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.badges import service
from app.badges.icons import IMAGE_TYPES
from app.badges.schemas import (
    AwardBody, AwardHistoryItem, AwardQuery, AwardResult, Badge, BadgeListing, BadgeQuery, CreateBadge, PatchBadge,
)
from app.learning.common import Page
from app.notifications.shared import SafeID

router = APIRouter(prefix="/api/auth", tags=["badges"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权执行操作"},
                              503: {"description": "共享库或功能暂不可用"}})


@router.get("/badges", summary="查询徽章定义")
def list_badges(request: Request, admin: Admin, query: Annotated[BadgeQuery, Query()]) -> BadgeListing:
    """读取已有徽章并兼容尚未安装后台扩展的业务库。"""
    return service.list_badges(request, admin, query)


@router.post("/badges", status_code=201, summary="创建徽章定义", dependencies=[Depends(check_origin)])
def create_badge(request: Request, admin: Admin, body: CreateBadge) -> Badge:
    """将定义和初始维护状态写入同一个事务。"""
    return service.create_badge(request, admin, body)


@router.patch("/badges/{badge_id}", summary="更新徽章定义", dependencies=[Depends(check_origin)],
              responses={404: {"description": "徽章不存在"}, 409: {"description": "版本冲突"}})
def patch_badge(request: Request, admin: Admin, badge_id: SafeID, body: PatchBadge) -> Badge:
    """校验预期版本后编辑元数据或停用，不删除既有颁发。"""
    return service.patch_badge(request, admin, badge_id, body)


@router.get("/badges/{badge_id}/icon", summary="读取资料徽章图标", response_class=Response,
            responses={200: {"content": {media: {"schema": {"type": "string", "format": "binary"}}
                                         for media in IMAGE_TYPES}},
                       404: {"description": "徽章没有资料图标"}})
def get_badge_icon(request: Request, admin: Admin, badge_id: SafeID) -> Response:
    """读取管理员可见徽章的固定光栅图标。

    Args:
        request: 提供业务库配置的 HTTP 请求。
        admin: 当前管理会话身份。
        badge_id: 徽章标识。

    Returns:
        图标的原始二进制内容及实际媒体类型。
    """
    media_type, content = service.read_badge_icon(request, admin, badge_id)
    return Response(content, media_type=media_type, headers={"X-Content-Type-Options": "nosniff"})


@router.post("/badges/{badge_id}/awards", status_code=201, summary="批量颁发徽章", dependencies=[Depends(check_origin)],
             responses={404: {"description": "徽章不存在"}, 409: {"description": "禁用或幂等冲突"},
                        422: {"description": "包含无效成员"}})
def create_awards(request: Request, admin: Admin, badge_id: SafeID, body: AwardBody) -> AwardResult:
    """批量创建颁发流水、账号索引和后台依据，保留已颁事实。"""
    return service.create_awards(request, admin, badge_id, body)


@router.get("/badges/{badge_id}/awarded-owners", summary="核对候选成员已有的徽章")
def list_awarded_owners(request: Request, admin: Admin, badge_id: SafeID,
                        account_ids: Annotated[list[SafeID], Query(min_length=1, max_length=100)]) -> list[str]:
    """在本次候选成员中返回已有该徽章的账号标识。"""
    return service.awarded_owners(request, admin, badge_id, account_ids)


@router.get("/badge-awards", summary="查询徽章颁发流水")
def list_awards(request: Request, admin: Admin, query: Annotated[AwardQuery, Query()]) -> Page[AwardHistoryItem]:
    """按现有颁发事实回读，不根据定义停用状态隐藏历史。"""
    return service.list_awards(request, admin, query)
