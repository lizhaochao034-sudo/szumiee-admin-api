"""定义账号表及 PostgreSQL 连接。"""

from threading import Lock

import sqlalchemy as sa
from sqlalchemy.engine import Connection, Engine, make_url

from app.core.config import DatabasePoolSettings

AUTH_SCHEMA = "admin_auth"
ROLES = ("admin", "super_admin")
account_table = sa.Table(
    "admin_account",
    sa.MetaData(),
    sa.Column("admin_account_id", sa.Uuid(), primary_key=True),
    sa.Column("account", sa.String(128)),
    sa.Column("name", sa.String(128)),
    sa.Column("password_hash", sa.Text()),
    sa.Column("role", sa.String(32)),
    sa.Column("session_id", sa.Uuid()),
    sa.Column("disabled_at", sa.DateTime(timezone=True)),
    schema=AUTH_SCHEMA,
)


def database_engine(url: str) -> Engine:
    """创建延迟连接的 PostgreSQL 引擎。

    Args:
        url: PostgreSQL 连接地址，允许省略 psycopg 驱动名。
    """
    parsed = make_url(url)
    if parsed.drivername not in {"postgresql", "postgresql+psycopg"}:
        raise ValueError("数据库 URL 必须使用 PostgreSQL 和 psycopg。")
    pool_settings = DatabasePoolSettings()
    return sa.create_engine(
        parsed.set(drivername="postgresql+psycopg"),
        pool_pre_ping=True,
        pool_size=pool_settings.admin_database_pool_size,
        max_overflow=pool_settings.admin_database_pool_max_overflow,
        pool_timeout=pool_settings.admin_database_pool_timeout,
        connect_args={"connect_timeout": 3},
    )


def initializeReadSnapshot(connection: Connection) -> None:
    """在已有 PostgreSQL 事务的首条业务查询前设为可重复读、只读和 5 秒语句超时。"""
    connection.execute(sa.text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
    connection.execute(sa.text("SET LOCAL statement_timeout = '5s'"))


# 只接受进程配置中的固定连接，不接收请求参数。不同数据库角色不能复用同一个池。
_engines: dict[str, Engine] = {}
_engine_lock = Lock()


def pooled_engine(url: str) -> Engine:
    """按连接配置复用进程内的连接池，避免多角色交替访问时重复建池。"""
    with _engine_lock:
        if url not in _engines:
            _engines[url] = database_engine(url)
        return _engines[url]


def dispose_engines() -> None:
    """应用关闭时释放所有已注册的连接池，迁移工具单独管理自己的引擎。"""
    with _engine_lock:
        engines = list(_engines.values())
        _engines.clear()

    # 单池的关闭或回调失败时，仍须尝试回收其他角色的连接。
    first_error = None
    for engine in engines:
        try:
            engine.dispose()
        except Exception as error:
            if first_error is None:
                first_error = error
    if first_error is not None:
        raise first_error
