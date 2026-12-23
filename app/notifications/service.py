"""通知名单试算与发送的业务编排。"""

from uuid import uuid4

from fastapi import HTTPException, Request
from sqlalchemy.engine import Connection

from app.auth.schemas import Identity
from app.learning.common import Page
from app.learning.dependencies import learning_connection
from app.notifications import repository
from app.notifications.schemas import (
    Audience, MAX_RECIPIENTS, Notification, NotificationHistoryItem, NotificationQuery, Preview, ReceiptQuery,
    RecipientReceipt, Send, SendResult,
)
from app.notifications.shared import claim_request, fingerprint, finish_request, now_ms, write_connection


def resolve_audience(connection: Connection, audience: Audience, *, lock: bool = False) -> Preview:
    """用同一查询实现发送和预览的成员并集。

    Args:
        connection: 当前共享库事务连接。
        audience: 显式成员及分组条件，角色与部门在分组内取交集。
        lock: 发送时锁定账号键直至回执行提交。

    Returns:
        按成员 ID 排序的去重受众及未在目录找到的显式成员。

    Raises:
        HTTPException: 受众超过上限时返回 422。
    """
    rows = repository.fetch_audience(connection, audience, MAX_RECIPIENTS + 1, lock)
    if len(rows) > MAX_RECIPIENTS:
        raise HTTPException(422, "接收人数超过上限，请缩小受众范围")
    reachable = {row.account_id for row in rows}
    return Preview(recipients=rows, recipient_count=len(rows),
                   unreachable_account_ids=sorted(set(audience.account_ids) - reachable))


def list_notifications(request: Request, admin: Identity, query: NotificationQuery) -> Page[NotificationHistoryItem]:
    """读取发送历史页。"""
    with learning_connection(request, admin) as connection:
        return repository.page_notifications(connection, query)


def list_recipients(request: Request, admin: Identity, message_id: str,
                    query: ReceiptQuery) -> Page[RecipientReceipt]:
    """分页读取实际收件记录。

    Raises:
        HTTPException: 消息不存在时返回 404。
    """
    with learning_connection(request, admin) as connection:
        if not repository.notification_exists(connection, message_id):
            raise HTTPException(404, "通知不存在")
        return repository.page_receipts(connection, message_id, query)


def preview_recipients(request: Request, admin: Identity, audience: Audience) -> Preview:
    """按发送口径试算接收人，不写入共享库。"""
    with learning_connection(request, admin) as connection:
        return resolve_audience(connection, audience)


def send_notification(request: Request, admin: Identity, body: Send) -> SendResult:
    """原子写入基线消息、每人回执和后台发送元数据。"""
    payload = body.model_dump(exclude={"idempotency_key"})
    payload["audience"].update(account_ids=sorted(set(body.audience.account_ids)), roles=sorted(set(body.audience.roles)))
    with write_connection(request, admin, "notification") as (connection, operator):
        original = claim_request(connection, "notification", operator, body.idempotency_key, fingerprint(payload))
        if original is not None:
            return SendResult.model_validate(original)
        audience = resolve_audience(connection, body.audience, lock=True)
        if not audience.recipients:
            raise HTTPException(422, "没有可达接收者")
        sent_at = now_ms()
        if body.deadline_at is not None and body.deadline_at <= sent_at:
            raise HTTPException(422, "截止时间必须晚于当前时间")
        notification = Notification(id="msg_" + uuid4().hex, kind=body.kind, title=body.title, content=body.content,
                                    sender_id=operator, sent_at=sent_at, deadline_at=body.deadline_at,
                                    status="partially_sent" if audience.unreachable_account_ids else "sent",
                                    recipient_count=audience.recipient_count, read_count=0, deleted_count=0,
                                    unreachable_count=len(audience.unreachable_account_ids))
        repository.insert_message(connection, notification)
        repository.insert_receipts(connection, notification.id, [entry.account_id for entry in audience.recipients])
        repository.insert_meta(connection, notification)
        result = SendResult(notification=notification, unreachable_account_ids=audience.unreachable_account_ids)
        finish_request(connection, "notification", operator, body.idempotency_key, result)
    return result
