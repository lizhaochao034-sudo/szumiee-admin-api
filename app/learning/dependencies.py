"""共享学习数据库连接、只读事务和固定写入初始化。"""

from collections.abc import Iterator
from contextlib import contextmanager
from time import monotonic

from fastapi import HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.schemas import Identity
from app.core.database import ROLES, initializeReadSnapshot, pooled_engine
from app.learning.diagnostics import database_unavailable


# 按进程和连接地址复用池，读写角色分别管理。
learning_engine = pooled_engine


def initializeRouteCourseWrite(connection: Connection) -> None:
    """在已有事务首条业务 SQL 和取锁前设为读已提交、读写、锁 3 秒和语句 5 秒。

    仅用于路线草稿、分发及课程版本事务；调用者继续负责连接角色、锁与提交。
    """
    connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE"))
    connection.execute(text("SET LOCAL lock_timeout = '3s'"))
    connection.execute(text("SET LOCAL statement_timeout = '5s'"))


@contextmanager
def learning_connection(request: Request, admin: Identity) -> Iterator[Connection]:
    """开放只读事务，使多次查询共享同一快照。

    Args:
        request: 提供共享库配置及诊断路由名。
        admin: 已通过认证的管理员。

    Yields:
        设置了 5 秒语句超时的共享库连接。

    Raises:
        HTTPException: 角色不允许时返回 403，缺少库配置或查询失败时返回 503。
    """
    if admin.role not in ROLES:
        raise HTTPException(status_code=403, detail="无权查看共享学习数据")
    started = monotonic()
    url = request.app.state.settings.learning_database_url
    if url is None:
        raise database_unavailable(request, "learning.read", started, "共享学习数据库尚未配置")
    try:
        with learning_engine(url.get_secret_value()).begin() as connection:
            initializeReadSnapshot(connection)
            yield connection
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, "learning.read", started, "共享学习数据暂不可用", error) from None
