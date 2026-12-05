"""记录共享库错误的安全诊断字段，并返回现有的 503 提示。"""

import logging
import re
from time import monotonic
from uuid import uuid4

from fastapi import HTTPException, Request
from pydantic_settings import SettingsError
from sqlalchemy.exc import ArgumentError, DBAPIError, OperationalError, TimeoutError


logger = logging.getLogger(__name__)


def database_unavailable(
    request: Request, operation: str, started: float, detail: str, error: Exception | None = None,
) -> HTTPException:
    """为共享库失败生成诊断日志和带请求编号的 503 异常。

    Args:
        request: 当前请求，仅用于读取匹配到的固定路由名称。
        operation: 固定的数据库操作标识。
        started: 从 monotonic() 取得的操作开始时间。
        detail: 原有的对外错误文案。
        error: 原始异常，仅提取类型和合法的 SQLSTATE。缺省表示配置不可用。

    Returns:
        原有错误正文对应的异常，响应头提供用于查日志的请求编号。
    """
    sqlstate = getattr(error.orig, "sqlstate", None) if isinstance(error, DBAPIError) else None
    if not isinstance(sqlstate, str) or not re.fullmatch(r"[A-Z0-9]{5}", sqlstate):
        sqlstate = "-"
    # 用固定分类区分配置、等待超时、连接故障和其他数据库错误。
    if error is None or isinstance(error, (ArgumentError, SettingsError, ValueError)):
        category = "configuration"
    elif isinstance(error, TimeoutError) or sqlstate in {"57014", "55P03"}:
        category = "timeout"
    elif isinstance(error, DBAPIError) and (
        error.connection_invalidated or sqlstate.startswith("08")
        or isinstance(error, OperationalError) and sqlstate == "-"
    ):
        category = "connection"
    else:
        category = "database"
    request_id = uuid4().hex
    route = getattr(request.scope.get("route"), "name", "-")
    # 原始错误可能携带 SQL、参数或连接串，因此只输出受控字段。
    logger.warning(
        "learning_database_unavailable request_id=%s operation=%s route=%s elapsed_ms=%.1f "
        "category=%s error_type=%s sqlstate=%s",
        request_id, operation, route, (monotonic() - started) * 1000,
        category, type(error).__name__ if error is not None else "-", sqlstate,
    )
    return HTTPException(503, detail, headers={"X-Request-ID": request_id})
