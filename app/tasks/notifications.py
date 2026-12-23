"""只面向已确认对象的通知投递及提交后对账。"""
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text

from app.core.config import Settings
from app.learning.dependencies import learning_connection, learning_engine
from app.notifications import repository
from app.notifications.schemas import Notification, Send, SendResult
from app.notifications.service import resolve_audience
from app.notifications.shared import claim_request, fingerprint, finish_request, now_ms
from app.tasks.authorization import authorize


def _digest(body):
    data = body.model_dump(exclude={"idempotency_key"})
    for key in ("roles","account_ids"):
        data["audience"][key] = sorted(set(data["audience"][key]))
    return fingerprint(data)


def _deadline(body):
    if body.deadline_at is not None and body.deadline_at <= now_ms():
        raise HTTPException(422, "截止时间必须晚于当前时间")


def prepare(request, admin, body):
    """提交时要求名单与预览完全一致。"""
    msg = body.message
    _deadline(msg)
    with learning_connection(request, admin) as conn:
        preview = resolve_audience(conn, msg.audience)
    confirmed = sorted(set(body.confirmed))
    if confirmed != sorted(r.account_id for r in preview.recipients):
        raise HTTPException(409, "接收范围已变化，请重新确认")
    payload = dict(message=msg.model_dump(), confirmed=confirmed)
    return payload, fingerprint(dict(message=_digest(msg), confirmed=confirmed))


def _engine():
    settings = Settings()
    url = settings.admin_notification_write_database_url
    if not settings.admin_notification_write_enabled or not url or settings.auth_mode != "shared":
        raise HTTPException(403)
    return learning_engine(url.get_secret_value())


def _evidence(conn, task, original):
    result = SendResult.model_validate(original)
    msg = result.notification
    confirmed = set(task["payload"]["confirmed"])
    actual = set(conn.scalars(text("SELECT account_id FROM zg.received_message WHERE message_id=:id"),
                              {"id":msg.id}))
    saved = conn.execute(text("""SELECT m.sender_id,m.title,m.content,m.sent_at,n.kind,n.deadline_at,
        n.unreachable_count FROM zg.message m JOIN zg.admin_notification_meta n ON n.message_id=m.id
        WHERE m.id=:id"""), {"id":msg.id}).first()
    if (not actual or not actual <= confirmed or len(actual)!=msg.recipient_count or
            msg.sender_id!=task["actor"] or saved is None or tuple(saved)!=(
                msg.sender_id,msg.title,msg.content,msg.sent_at,msg.kind,msg.deadline_at,msg.unreachable_count)):
        raise ValueError("通知证据不一致")
    missed = set(result.unreachable_account_ids) | (confirmed-actual)
    return dict(state="partial" if missed else "success", good=len(actual), bad=len(missed),
                receipt=dict(message_id=msg.id,recipient_count=len(actual),excluded_count=len(missed)))


def perform(db, task, identity):
    """复用原业务幂等记录，单事务内落消息、回执、元数据与结果。"""
    msg = Send.model_validate(task["payload"]["message"])
    actor = identity.id
    with _engine().begin() as conn:
        conn.execute(text("SET LOCAL statement_timeout='5s'"))
        if not conn.scalar(text("SELECT admin_account_id FROM zg.admin_account WHERE admin_account_id=:id FOR KEY SHARE"),
                           {"id":actor}):
            raise HTTPException(403)
        original = claim_request(conn,"notification",actor,task["idem"],_digest(msg))
        if original is not None:
            return _evidence(conn, task, original)
        preview = resolve_audience(conn,msg.audience,lock=True)
        confirmed = set(task["payload"]["confirmed"])
        ids = sorted(confirmed.intersection(r.account_id for r in preview.recipients))
        if not ids:
            raise HTTPException(422)
        missed = sorted((confirmed-set(ids)) | set(preview.unreachable_account_ids))
        authorize(task)
        _deadline(msg)
        notice = Notification(id="msg_"+uuid4().hex, kind=msg.kind, title=msg.title, content=msg.content,
                              sender_id=actor, sent_at=now_ms(), deadline_at=msg.deadline_at,
                              recipient_count=len(ids), read_count=0, deleted_count=0, unreachable_count=len(missed),
                              status="partially_sent" if missed else "sent")
        repository.insert_message(conn,notice)
        repository.insert_receipts(conn,notice.id,ids)
        repository.insert_meta(conn,notice)
        result = SendResult(notification=notice,unreachable_account_ids=missed)
        finish_request(conn,"notification",actor,task["idem"],result)
        return dict(state="partial" if missed else "success",good=len(ids),bad=len(missed),
                    receipt=dict(message_id=notice.id,recipient_count=len(ids),excluded_count=len(missed)))


def reconcile(task):
    """只能凭持久化的共享业务证据补记结果。"""
    msg = Send.model_validate(task["payload"]["message"])
    with _engine().begin() as conn:
        row = conn.execute(text("""SELECT fingerprint,result FROM zg.admin_notification_request
            WHERE operator_id=:actor AND request_key=:key"""),
            {"actor":task["actor"],"key":task["idem"]}).first()
        if row and row.fingerprint == _digest(msg) and row.result:
            return _evidence(conn,task,row.result)
        return None
