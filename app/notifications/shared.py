"""通知与徽章共用的共享账号、写事务和幂等机制。"""

import hashlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from time import monotonic, time_ns
from typing import Annotated

from fastapi import HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.schemas import Identity
from app.core.config import EngagementSettings
from app.core.database import ROLES
from app.learning.common import MAX_OFFSET, Page, reject_invalid_text
from app.learning.dependencies import learning_engine
from app.learning.diagnostics import database_unavailable

SafeID = Annotated[str, StringConstraints(min_length=1, max_length=256), AfterValidator(reject_invalid_text)]
Key = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128),
                AfterValidator(reject_invalid_text)]


class Pagination(BaseModel):
    """后台列表统一分页输入。"""

    model_config = ConfigDict(extra="forbid")
    offset: int = Field(0, ge=0, le=MAX_OFFSET)
    limit: int = Field(20, ge=1, le=100)


def read_page[T: BaseModel](connection: Connection, sql: str, query: Pagination, model: type[T]) -> Page[T]:
    """按固定顺序读取一页数据。

    Args:
        connection: 执行列表查询的数据库连接。
        sql: 调用方提供且带固定排序的查询语句。
        query: 偏移、页长及可用于查询绑定的筛选条件。
        model: 校验并序列化每一行的模型类型。

    Returns:
        当前页条目及下一页偏移。多读一行判断是否还有数据，到达偏移上限时不返回续页。
    """
    params = query.model_dump()
    rows = connection.execute(text(sql + " LIMIT :fetch OFFSET :offset"),
                              {**params, "fetch": query.limit + 1}).mappings().all()
    next_offset = query.offset + query.limit
    return Page[model](items=[model.model_validate(row) for row in rows[:query.limit]],
                       next_offset=next_offset if len(rows) > query.limit and next_offset <= MAX_OFFSET else None)


@contextmanager
def write_connection(request: Request, admin: Identity, capability: str) -> Iterator[tuple[Connection, str]]:
    """开启共享写事务并校验写入资格和业务操作人。

    Args:
        request: 提供业务数据库配置与诊断上下文的请求。
        admin: 已通过认证的管理员。
        capability: notification 或 badge，对应各自的写入开关及数据库连接。

    Yields:
        已设置语句超时的连接与共享管理员账号 ID。

    Raises:
        HTTPException: 角色、写入开关或映射不允许时返回 403，写库未配置或数据库异常时返回 503。
    """
    settings = request.app.state.settings
    started = monotonic()
    try:
        config = settings if settings.production_strict else EngagementSettings()
        enabled = (config.admin_notification_write_enabled if capability == "notification"
                   else config.admin_badge_write_enabled)
        if admin.role not in ROLES or not enabled:
            raise HTTPException(403, "该功能的写入权限未开放")
        operator = (admin.id if settings.auth_mode == "shared"
                    else config.admin_engagement_operator_map.get(admin.id))
        if not operator or not operator.strip():
            raise HTTPException(403, "未配置共享管理员映射")
        write_url = (config.admin_notification_write_database_url if capability == "notification"
                     else config.admin_badge_write_database_url)
        if write_url is None or not write_url.get_secret_value().strip():
            raise database_unavailable(request, capability + ".write", started, "共享业务写库尚未配置")
        with learning_engine(write_url.get_secret_value()).begin() as connection:
            connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            if connection.scalar(text("SELECT admin_account_id FROM zg.admin_account "
                                      "WHERE admin_account_id = :id FOR KEY SHARE"), {"id": operator}) is None:
                raise HTTPException(403, "共享管理员不存在")
            yield connection, operator
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, capability + ".write", started, "共享业务写入暂不可用", error) from None


def now_ms() -> int:
    """返回当前 Unix 毫秒。"""
    return time_ns() // 1_000_000


def fingerprint(payload: dict) -> str:
    """按规范化后的业务请求生成稳定摘要。"""
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def relation_exists(connection: Connection, name: str) -> bool:
    """检测后台扩展是否部署，供基线历史回读使用。"""
    return connection.scalar(text("SELECT to_regclass(:name) IS NOT NULL"), {"name": name}) is True


def claim_request(connection: Connection, module: str, operator: str, key: str, digest: str) -> dict | None:
    """占有幂等键或读取原结果，并拒绝同键异参。

    调用方必须在同一事务保存结果。冲突插入等待首请求提交，再读取已提交的快照。

    Args:
        connection: 与业务写入共用的事务连接。
        module: 幂等记录所属业务模块，取 notification 或 badge。
        operator: 共享管理员账号 ID。
        key: 调用方为同一次操作提供的幂等键。
        digest: 归一化业务请求的摘要。

    Returns:
        重试时为原响应，新请求为 None。

    Raises:
        HTTPException: 同一操作人重用幂等键提交不同请求时返回 409。
    """
    table = _REQUEST_TABLES[module]
    params = {"operator": operator, "key": key, "digest": digest}
    claimed = connection.scalar(text(f"""
        INSERT INTO {table} (operator_id, request_key, fingerprint)
        VALUES (:operator, :key, :digest) ON CONFLICT DO NOTHING RETURNING request_key
    """), params)
    if claimed is not None:
        return None
    original = connection.execute(text(f"""
        SELECT fingerprint, result FROM {table} WHERE operator_id = :operator AND request_key = :key
    """), params).one()
    if original.fingerprint != digest:
        raise HTTPException(409, "幂等键已用于其他请求")
    return original.result


def finish_request(connection: Connection, module: str, operator: str, key: str, result: BaseModel) -> None:
    """随业务写入原子保存响应快照。

    Args:
        connection: 已占有幂等键的事务连接。
        module: 幂等记录所属业务模块，取 notification 或 badge。
        operator: 共享管理员账号 ID。
        key: 本次操作占有的幂等键。
        result: 用于后续重试回放的业务响应。
    """
    table = _REQUEST_TABLES[module]
    connection.execute(text(f"""
        UPDATE {table} SET result = CAST(:result AS jsonb) WHERE operator_id = :operator AND request_key = :key
    """), {"operator": operator, "key": key, "result": result.model_dump_json()})


_REQUEST_TABLES = {"notification": "zg.admin_notification_request", "badge": "zg.admin_badge_award_request"}
