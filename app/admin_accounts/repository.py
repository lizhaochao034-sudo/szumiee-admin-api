"""在当前认证来源中隔离读取后台账号目录。"""

from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import Request
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.admin_accounts.schemas import AdminAccountDetail, AdminAccountQuery, AdminAccountSummary
from app.auth.dependencies import auth_settings, shared_source, unavailable
from app.core.shared_auth import shared_auth_engine
from app.learning.common import MAX_OFFSET, Page


@contextmanager
def directory_connection(request: Request) -> Iterator[tuple[Connection, str]]:
    """按当前登录模式打开只读目录事务。

    Args:
        request: 提供应用认证配置的请求。

    Yields:
        数据库连接和由运行模式选定的内部表名。

    Raises:
        HTTPException: 认证配置或账号数据源不可用时返回 503。
    """
    settings, engine, _ = auth_settings(request)
    table = "admin_auth.admin_account"
    try:
        if settings.auth_mode == "shared":
            engine = shared_auth_engine(shared_source(settings))
            table = "zg.admin_account"
        with engine.begin() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            yield connection, table
    except (ValueError, SQLAlchemyError):
        raise unavailable() from None


def list_accounts(connection: Connection, table: str, query: AdminAccountQuery) -> Page[AdminAccountSummary]:
    """分页读取后台账号的公开字段。

    Args:
        connection: 只读事务连接。
        table: 当前认证模式对应的内部固定表名。
        query: 查询条件及分页参数。

    Returns:
        当前结果页及可选的下一页偏移量。
    """
    status = "CASE WHEN disabled_at IS NULL THEN 'active' ELSE 'disabled' END"
    rows = connection.execute(text(f"""
        SELECT admin_account_id::text AS admin_account_id, account, name, role, {status} AS status
        FROM {table}
        WHERE (CAST(:role AS text) IS NULL OR role = :role)
          AND (CAST(:status AS text) IS NULL OR {status} = :status)
          AND (strpos(lower(account), lower(:q)) > 0 OR strpos(lower(name), lower(:q)) > 0)
        ORDER BY account, admin_account_id
        OFFSET :offset LIMIT :fetch
    """), {**query.model_dump(exclude={"limit"}), "fetch": query.limit + 1}).mappings().all()
    following = query.offset + query.limit
    return Page(items=[AdminAccountSummary.model_validate(row) for row in rows[:query.limit]],
                next_offset=following if len(rows) > query.limit and following <= MAX_OFFSET else None)


def get_account(connection: Connection, table: str, account_id: str) -> AdminAccountDetail | None:
    """按 ID 读取后台账号的公开详情。

    Args:
        connection: 只读事务连接。
        table: 当前认证模式对应的内部固定表名。
        account_id: 当前认证来源中的管理员标识。

    Returns:
        匹配的后台账号，查无记录时为 None。
    """
    local_fields = ", member_account_id" if table == "admin_auth.admin_account" else ", role_version, must_change_password"
    row = connection.execute(text(f"""
        SELECT admin_account_id::text AS admin_account_id, account, name, role{local_fields},
               CASE WHEN disabled_at IS NULL THEN 'active' ELSE 'disabled' END AS status
        FROM {table} WHERE admin_account_id::text = :account_id
    """), {"account_id": account_id}).mappings().one_or_none()
    return AdminAccountDetail.model_validate(row) if row is not None else None
