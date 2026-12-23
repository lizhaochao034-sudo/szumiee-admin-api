"""通知发送与历史读取的持久化访问。"""

from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.learning.common import Page
from app.notifications.schemas import (
    Audience, Notification, NotificationHistoryItem, NotificationQuery, ReceiptQuery, Recipient, RecipientReceipt,
)
from app.notifications.shared import read_page, relation_exists


def fetch_audience(connection: Connection, audience: Audience, limit: int, lock: bool) -> list[Recipient]:
    """按账号、角色和部门的并集读取可达接收者。

    Args:
        connection: 当前共享库事务连接。
        audience: 显式成员及分组条件，角色与部门在分组内取交集。
        limit: 多读一行以便调用方判断是否超限。
        lock: 发送时锁定账号键直至回执提交。

    Returns:
        按成员 ID 排序的接收者，已按账号去重。
    """
    rows = connection.execute(text("""
        SELECT a.account_id, COALESCE(NULLIF(a.name, ''), NULLIF(a.username, ''), a.account_id) AS name
        FROM zg.account a
        WHERE EXISTS (SELECT 1 FROM zg.member_identity m WHERE m.account_id = a.account_id)
          AND (a.account_id = ANY(CAST(:account_ids AS text[])) OR (
            (cardinality(CAST(:roles AS text[])) > 0 OR CAST(:department AS text) IS NOT NULL)
            AND (CAST(:department AS text) IS NULL OR EXISTS (
              SELECT 1 FROM zg.member_identity m WHERE m.account_id = a.account_id AND m.department = :department))
            AND (cardinality(CAST(:roles AS text[])) = 0 OR EXISTS (
              SELECT 1 FROM zg.account_term t WHERE t.account_id = a.account_id AND t.ended_at IS NULL
                AND t.kind::text = ANY(CAST(:roles AS text[]))))))
        ORDER BY a.account_id LIMIT :fetch
    """ + (" FOR KEY SHARE OF a" if lock else "")),
        {**audience.model_dump(), "fetch": limit}).mappings().all()
    return [Recipient.model_validate(row) for row in rows]


def page_notifications(connection: Connection, query: NotificationQuery) -> Page[NotificationHistoryItem]:
    """读取发送历史页，缺少分类元数据的基线消息标记为 legacy。"""
    extended = relation_exists(connection, "zg.admin_notification_meta")
    metadata = ("COALESCE(n.kind, 'legacy') AS kind, n.deadline_at, "
                "COALESCE(n.unreachable_count, 0) AS unreachable_count" if extended else
                "'legacy'::text AS kind, NULL::bigint AS deadline_at, 0 AS unreachable_count")
    join = "LEFT JOIN zg.admin_notification_meta n ON n.message_id = m.id" if extended else ""
    sender_name_available = connection.scalar(text("""
        SELECT count(*) = 2 FROM pg_attribute
        WHERE attrelid = to_regclass('zg.admin_account') AND NOT attisdropped
          AND attname IN ('admin_account_id', 'name')
          AND has_column_privilege(attrelid, attnum, 'SELECT')
    """))
    sender_join = ("LEFT JOIN zg.admin_account s ON s.admin_account_id::text = m.sender_id::text"
                   if sender_name_available else "")
    sender_name = "NULLIF(s.name, '')" if sender_name_available else "NULL::text"
    return read_page(connection, f"""
        WITH notifications AS (
            SELECT m.id, m.title, m.content, m.sender_id, CAST(m.sent_at AS bigint) AS sent_at,
                   stats.*, {metadata}, {sender_name} AS sender_name
            FROM zg.message m {join} {sender_join}
            CROSS JOIN LATERAL (
                SELECT count(*) AS recipient_count, count(*) FILTER (WHERE is_read) AS read_count,
                       count(*) FILTER (WHERE is_deleted) AS deleted_count
                FROM zg.received_message r WHERE r.message_id = m.id
            ) stats
        ), states AS (
            SELECT *, CASE WHEN recipient_count = 0 THEN 'no_recipients'
                           WHEN unreachable_count > 0 THEN 'partially_sent' ELSE 'sent' END AS status
            FROM notifications
        ) SELECT * FROM states
        WHERE (CAST(:kind AS text) IS NULL OR kind = :kind)
          AND (CAST(:status AS text) IS NULL OR status = :status)
        ORDER BY sent_at DESC, id DESC
    """, query, NotificationHistoryItem)


def notification_exists(connection: Connection, message_id: str) -> bool:
    """判断消息是否已存在。"""
    return bool(connection.scalar(text("SELECT EXISTS (SELECT FROM zg.message WHERE id = :message_id)"),
                                  {"message_id": message_id}))


def page_receipts(connection: Connection, message_id: str, query: ReceiptQuery) -> Page[RecipientReceipt]:
    """分页读取实际收件记录，保留已删除标记和当前姓名。"""
    return read_page(connection, """
        SELECT r.account_id, COALESCE(NULLIF(a.name, ''), NULLIF(a.username, ''), r.account_id) AS name,
               r.is_read, r.is_deleted
        FROM zg.received_message r LEFT JOIN zg.account a ON a.account_id = r.account_id
        WHERE r.message_id = :message_id
        ORDER BY r.account_id
    """, query, RecipientReceipt)


def insert_message(connection: Connection, notification: Notification) -> None:
    """写入消息基线记录。"""
    connection.execute(text("""
        INSERT INTO zg.message (id, title, content, sender_id, sent_at)
        VALUES (:id, :title, :content, :sender_id, :sent_at)
    """), notification.model_dump())


def insert_receipts(connection: Connection, message_id: str, receivers: list[str]) -> None:
    """为每个接收者写入未读回执。"""
    connection.execute(text("""
        INSERT INTO zg.received_message (account_id, message_id, is_read, is_deleted)
        SELECT receiver, :id, false, false FROM unnest(CAST(:receivers AS text[])) AS receiver
    """), {"id": message_id, "receivers": receivers})


def insert_meta(connection: Connection, notification: Notification) -> None:
    """写入后台发送元数据。"""
    connection.execute(text("""
        INSERT INTO zg.admin_notification_meta (message_id, kind, deadline_at, unreachable_count)
        VALUES (:id, :kind, :deadline_at, :unreachable_count)
    """), notification.model_dump())
