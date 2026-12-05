"""共享学习数据库连接与只读事务。"""

from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
from time import monotonic

from fastapi import HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.schemas import Identity
from app.core.database import ROLES, database_engine
from app.learning.diagnostics import database_unavailable


# 每个进程复用最近一次配置对应的连接池。
learning_engine = lru_cache(maxsize=1)(database_engine)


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
            connection.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            yield connection
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, "learning.read", started, "共享学习数据暂不可用", error) from None
