"""通知历史、名单预览及发送接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.learning.common import Page
from app.notifications import service
from app.notifications.schemas import (
    Audience, NotificationHistoryItem, NotificationQuery, Preview, ReceiptQuery, RecipientReceipt, Send, SendResult,
)
from app.notifications.shared import Pagination, SafeID

router = APIRouter(prefix="/api/auth/notifications", tags=["notifications"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权执行操作"},
                              503: {"description": "共享库或功能暂不可用"}})


@router.get("", summary="查询通知发送历史")
def list_notifications(request: Request, admin: Admin,
                       query: Annotated[NotificationQuery, Query()]) -> Page[NotificationHistoryItem]:
    """读取发送历史，缺少分类元数据的基线消息标记为 legacy。"""
    return service.list_notifications(request, admin, query)


@router.get("/{message_id}/recipients", summary="查询通知实际收件回执",
            responses={404: {"description": "通知不存在"}})
def list_notification_recipients(request: Request, admin: Admin, message_id: SafeID,
                                 query: Annotated[Pagination, Query()]) -> Page[RecipientReceipt]:
    """分页读取实际收件记录，保留已删除标记和当前姓名。"""
    return service.list_recipients(request, admin, message_id, ReceiptQuery(message_id=message_id,
                                                                          **query.model_dump()))


@router.post("/recipients/preview", summary="预览通知接收人", dependencies=[Depends(check_origin)])
def preview_recipients(request: Request, admin: Admin, audience: Audience) -> Preview:
    """按发送口径试算接收人，不写入共享库。"""
    return service.preview_recipients(request, admin, audience)


@router.post("", status_code=201, summary="发送通知或助教任务", dependencies=[Depends(check_origin)],
             responses={409: {"description": "幂等键请求冲突"}, 422: {"description": "受众或截止时间无效"}})
def send_notification(request: Request, admin: Admin, body: Send) -> SendResult:
    """原子写入基线消息、每人回执和后台发送元数据。"""
    return service.send_notification(request, admin, body)
