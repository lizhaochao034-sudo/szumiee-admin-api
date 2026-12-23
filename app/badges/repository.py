"""徽章定义与颁发流水的持久化访问。"""

from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.badges.icons import icon_join
from app.badges.schemas import (
    Award, AwardHistoryItem, AwardQuery, Badge, BadgeListing, BadgeListingItem, BadgeQuery,
)
from app.learning.common import Page
from app.notifications.shared import read_page, relation_exists


def read_badge(connection: Connection, badge_id: str, lock: bool = False) -> Badge | None:
    """锁定并读取徽章定义及其后台维护状态。

    Args:
        connection: 执行查询的共享业务库连接。
        badge_id: 徽章标识。
        lock: 是否对定义行加排他锁以串行处理修改。

    Returns:
        徽章定义；标识不存在时为 None。
    """
    if lock:
        exists = connection.scalar(text("SELECT badge_id FROM zg.badge WHERE badge_id = :badge_id FOR UPDATE"),
                                   {"badge_id": badge_id})
        if exists is None:
            return None
    columns, join = icon_join(connection)
    row = connection.execute(text(f"""
        SELECT b.*, {columns}, COALESCE(a.status, 'active') AS status, COALESCE(a.version, 0) AS version
        FROM zg.badge b LEFT JOIN zg.admin_badge_meta a USING (badge_id) {join}
        WHERE b.badge_id = :badge_id
    """), {"badge_id": badge_id}).mappings().first()
    return Badge.model_validate(row) if row is not None else None


def save_badge_meta(connection: Connection, badge: Badge) -> None:
    """保存只供后台维护使用的徽章状态和版本。"""
    connection.execute(text("""
        INSERT INTO zg.admin_badge_meta (badge_id, status, version) VALUES (:badge_id, :status, :version)
        ON CONFLICT (badge_id) DO UPDATE SET status = EXCLUDED.status, version = EXCLUDED.version
    """), badge.model_dump())


def insert_badge(connection: Connection, badge: Badge) -> None:
    """写入徽章定义的业务字段。"""
    connection.execute(text("""
        INSERT INTO zg.badge (badge_id, name, type, image_url, intro)
        VALUES (:badge_id, :name, :type, :image_url, :intro)
    """), badge.model_dump())


def update_badge(connection: Connection, badge: Badge) -> None:
    """更新徽章定义的业务字段。"""
    connection.execute(text("""
        UPDATE zg.badge SET name = :name, type = :type, image_url = :image_url, intro = :intro
        WHERE badge_id = :badge_id
    """), badge.model_dump())


def page_badges(connection: Connection, query: BadgeQuery) -> BadgeListing:
    """按筛选条件读取徽章定义页及不受筛选影响的全局计数。"""
    extended = relation_exists(connection, "zg.admin_badge_meta")
    join = "LEFT JOIN zg.admin_badge_meta a USING (badge_id)" if extended else ""
    metadata = ("COALESCE(a.status, 'active') AS status, COALESCE(a.version, 0) AS version" if extended else
                "'active'::text AS status, 0 AS version")
    columns, icons = icon_join(connection)
    page = read_page(connection, f"""
        WITH definitions AS (SELECT b.*, {metadata}, {columns} FROM zg.badge b {join} {icons})
        SELECT definitions.*, (SELECT COUNT(DISTINCT a.owner_id) FROM zg.badge_award a
                               WHERE a.badge_id = definitions.badge_id) AS awarded_count
        FROM definitions
        WHERE (CAST(:type AS text) IS NULL OR type = :type)
          AND (CAST(:status AS text) IS NULL OR status = :status)
          AND (CAST(:q AS text) IS NULL OR strpos(lower(name), lower(:q)) > 0
                                       OR strpos(lower(intro), lower(:q)) > 0)
        ORDER BY badge_id
    """, query, BadgeListingItem)
    badge_total, award_total = connection.execute(text("""
        SELECT (SELECT COUNT(*) FROM zg.badge), (SELECT COUNT(*) FROM zg.badge_award)
    """)).one()
    return BadgeListing(items=page.items, next_offset=page.next_offset,
                        badge_total=badge_total, award_total=award_total)


def page_awards(connection: Connection, query: AwardQuery) -> Page[AwardHistoryItem]:
    """按筛选条件读取徽章颁发流水页。"""
    extended = relation_exists(connection, "zg.admin_badge_award_meta")
    join = "LEFT JOIN zg.admin_badge_award_meta r USING (badge_award_id)" if extended else ""
    reason = "r.reason" if extended else "NULL::text AS reason"
    # 旧库或只读账号可能无法读取管理员名称，颁发流水仍应可用。
    operator_name_available = connection.scalar(text("""
        SELECT count(*) = 2 FROM pg_attribute
        WHERE attrelid = to_regclass('zg.admin_account') AND NOT attisdropped
          AND attname IN ('admin_account_id', 'name')
          AND has_column_privilege(attrelid, attnum, 'SELECT')
    """))
    operator_join = (
        "LEFT JOIN zg.admin_account o ON o.admin_account_id::text = a.operator_id::text"
        if operator_name_available else ""
    )
    operator_name = (
        "CASE WHEN o.name::text ~ '[^[:space:]]' THEN o.name::text END"
        if operator_name_available else "NULL::text"
    )
    return read_page(connection, f"""
        SELECT a.*, {reason}, b.name AS badge_name, m.name AS owner_name, m.username,
               {operator_name} AS operator_name
        FROM zg.badge_award a {join} {operator_join}
        LEFT JOIN zg.badge b ON b.badge_id = a.badge_id
        LEFT JOIN zg.account m ON m.account_id = a.owner_id
        WHERE (CAST(:badge_id AS text) IS NULL OR a.badge_id = :badge_id)
          AND (CAST(:account_id AS text) IS NULL OR a.owner_id = :account_id)
          AND (CAST(:q AS text) IS NULL OR strpos(lower(COALESCE(b.name, '')), lower(:q)) > 0
               OR strpos(lower(COALESCE(m.name, '')), lower(:q)) > 0
               OR strpos(lower(COALESCE(m.username, '')), lower(:q)) > 0)
          AND (CAST(:awarded_from AS bigint) IS NULL OR a.awarded_at >= :awarded_from)
          AND (CAST(:awarded_before AS bigint) IS NULL OR a.awarded_at < :awarded_before)
        ORDER BY a.awarded_at DESC, a.badge_award_id DESC
    """, query, AwardHistoryItem)


def list_awarded_owners(connection: Connection, badge_id: str, owners: list[str]) -> list[str]:
    """返回候选成员中已持有该徽章的账号标识。"""
    return list(connection.scalars(text("""
        SELECT DISTINCT owner_id FROM zg.badge_award
        WHERE badge_id = :badge_id AND owner_id = ANY(CAST(:owners AS text[]))
        ORDER BY owner_id
    """), {"badge_id": badge_id, "owners": owners}))


def lock_member_accounts(connection: Connection, owners: list[str]) -> list[str]:
    """锁定并返回成员目录中存在的账号标识。"""
    return list(connection.scalars(text("""
        SELECT a.account_id FROM zg.account a WHERE a.account_id = ANY(CAST(:owners AS text[]))
          AND EXISTS (SELECT 1 FROM zg.member_identity m WHERE m.account_id = a.account_id)
        ORDER BY a.account_id FOR UPDATE OF a
    """), {"owners": owners}).all())


def insert_award(connection: Connection, params: dict[str, Any]) -> str | None:
    """插入颁发流水，已存在时不重复写入。"""
    return connection.scalar(text("""
        INSERT INTO zg.badge_award (badge_award_id, badge_id, owner_id, operator_id, awarded_at)
        VALUES (:badge_award_id, :badge_id, :owner_id, :operator_id, :awarded_at)
        ON CONFLICT (badge_id, owner_id) DO NOTHING RETURNING badge_award_id
    """), params)


def read_award(connection: Connection, badge_id: str, owner_id: str) -> Award:
    """读取已存在的颁发事实及其依据。"""
    row = connection.execute(text("""
        SELECT a.*, r.reason FROM zg.badge_award a LEFT JOIN zg.admin_badge_award_meta r USING (badge_award_id)
        WHERE a.badge_id = :badge_id AND a.owner_id = :owner_id
    """), {"badge_id": badge_id, "owner_id": owner_id}).mappings().one()
    return Award.model_validate(row)


def append_achievement(connection: Connection, params: dict[str, Any]) -> None:
    """把颁发流水追加到成员档案的徽章索引。"""
    connection.execute(text("""
        UPDATE zg.account SET achievements.badge_ids =
            array_append(COALESCE((achievements).badge_ids, ARRAY[]::text[]), :badge_award_id)
        WHERE account_id = :owner_id
          AND NOT COALESCE(:badge_award_id = ANY((achievements).badge_ids), false)
    """), params)


def insert_award_reason(connection: Connection, params: dict[str, Any]) -> None:
    """保存颁发依据，供流水回读。"""
    connection.execute(text("""
        INSERT INTO zg.admin_badge_award_meta (badge_award_id, reason) VALUES (:badge_award_id, :reason)
    """), params)
