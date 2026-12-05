"""会话查询、认证配置及浏览器来源依赖。"""

from functools import lru_cache
from hmac import compare_digest
from threading import BoundedSemaphore
from typing import Annotated
from uuid import UUID, uuid4

import sqlalchemy as sa
from fastapi import Depends, HTTPException, Request
from sqlalchemy.engine import Engine, RowMapping
from sqlalchemy.exc import SQLAlchemyError

from app.auth.schemas import Identity
from app.core.config import Settings
from app.core.database import ROLES, account_table, database_engine
from app.core.security import COOKIE_NAME, create_token, read_token, verify_password
from app.core.shared_auth import (
    credential_tag,
    find_shared_account,
    revoke_shared_session,
    save_shared_session,
    shared_session_tag,
)


columns = account_table.c
account_id_column = columns.admin_account_id
identity_columns = (account_id_column, columns.name, columns.role)
# 限制同时执行的 Argon2 校验次数，控制每个进程的内存开销。
_password_slots = BoundedSemaphore(4)


def unavailable() -> HTTPException:
    """构造认证服务不可用的 HTTP 错误。

    Returns:
        状态码为 503 的异常对象。
    """
    return HTTPException(status_code=503, detail="服务暂不可用")


@lru_cache(maxsize=1)
def auth_engine(database_url: str) -> Engine:
    """按连接地址复用本进程的认证连接池。

    Args:
        database_url: 认证数据库连接地址。

    Returns:
        SQLAlchemy 引擎。
    """
    return database_engine(database_url)


def auth_settings(request: Request) -> tuple[Settings, Engine, str]:
    """从应用状态取得认证配置，检查签名密钥并获取连接池。

    Args:
        request: 提供应用状态的 HTTP 请求。

    Returns:
        运行配置、认证数据库引擎与签名密钥。

    Raises:
        HTTPException: 配置无效或无法创建数据库引擎。
    """
    settings: Settings = request.app.state.settings
    secret = settings.jwt_secret.get_secret_value() if settings.jwt_secret else ""
    if settings.database_url is None or len(secret.encode("utf-8")) < 32:
        raise unavailable()
    try:
        engine = auth_engine(settings.database_url.get_secret_value())
    except (ValueError, SQLAlchemyError):
        raise unavailable() from None
    return settings, engine, secret


def check_origin(request: Request) -> None:
    """校验会话写请求的浏览器来源。

    Args:
        request: 包含 Origin 请求头的 HTTP 请求。

    Returns:
        校验通过时返回 None。

    Raises:
        HTTPException: 请求缺少唯一可信来源时返回 403。
    """
    settings: Settings = request.app.state.settings
    allowed = {origin.strip() for origin in settings.auth_origins.split(",") if origin.strip()}
    origins = request.headers.getlist("origin")
    if len(origins) != 1 or origins[0] == "null" or origins[0] not in allowed:
        raise HTTPException(status_code=403, detail="请求来源不受信任")


def identity(row: RowMapping) -> Identity:
    """将数据库记录转换为管理员身份。

    Args:
        row: 包含管理员 ID、姓名和角色的数据库记录。

    Returns:
        供 HTTP 响应或认证依赖使用的身份对象。
    """
    return Identity(id=str(row[account_id_column]), name=row["name"], role=row["role"])


def shared_source(settings: Settings) -> str:
    """取得共享管理员账号的数据库连接地址。

    Args:
        settings: 应用运行配置。

    Returns:
        共享账号数据库连接地址。

    Raises:
        HTTPException: 未配置共享账号来源时返回 503。
    """
    if settings.shared_auth_database_url is None:
        raise unavailable()
    return settings.shared_auth_database_url.get_secret_value()


def check_password(password: str, stored_hash: str | None) -> bool:
    """在并发限制下校验密码。

    Args:
        password: 本次登录提交的密码。
        stored_hash: 数据库存储的哈希，账号不存在时为 None。

    Returns:
        密码匹配时为 True。

    Raises:
        HTTPException: 校验并发已满时返回 503。
    """
    if not _password_slots.acquire(blocking=False):
        raise unavailable()
    try:
        return verify_password(password, stored_hash)
    finally:
        _password_slots.release()


def login_shared(settings: Settings, engine: Engine, secret: str, account: str, password: str) -> tuple[Identity, str]:
    """校验共享账号并在本服务创建会话。

    Args:
        settings: 共享账号来源等运行配置。
        engine: 本端认证数据库引擎。
        secret: 会话签名密钥。
        account: 已规范化的登录名。
        password: 本次登录提交的密码。

    Returns:
        管理员身份与签发的会话令牌。

    Raises:
        HTTPException: 凭证无效或认证服务不可用。
    """
    row = find_shared_account(shared_source(settings), account=account)
    stored_hash = row["password_hash"] if row is not None else None
    if not check_password(password, stored_hash) or row is None or row["role"] not in ROLES:
        raise HTTPException(status_code=401, detail="账号或密码错误")
    user = Identity(id=row["admin_account_id"], name=row["name"], role=row["role"])
    session_id = uuid4()
    save_shared_session(engine, user.id, session_id, credential_tag(secret, row["password_hash"]))
    return user, create_token(user.id, session_id, secret, shared=True)


def current_shared(settings: Settings, engine: Engine, secret: str, account_id: str, session_id: UUID) -> Identity | None:
    """核对本端会话与共享账号当前状态。

    Args:
        settings: 共享账号来源等运行配置。
        engine: 本端认证数据库引擎。
        secret: 用于核对凭证标签的签名密钥。
        account_id: 共享管理员 ID。
        session_id: 已解码的会话 ID。

    Returns:
        有效管理员身份，或在会话失效时返回 None。
    """
    tag = shared_session_tag(engine, account_id, session_id)
    if tag is None:
        return None
    row = find_shared_account(shared_source(settings), account_id=account_id)
    if row is None or row["role"] not in ROLES or not compare_digest(tag, credential_tag(secret, row["password_hash"])):
        revoke_shared_session(engine, account_id, session_id)
        return None
    return Identity(id=row["admin_account_id"], name=row["name"], role=row["role"])


def current_admin(request: Request) -> Identity:
    """解析 Cookie 并核对数据库会话，供受保护的 API 使用。

    Args:
        request: 携带会话 Cookie 的 HTTP 请求。

    Returns:
        通过认证的管理员身份。

    Raises:
        HTTPException: 会话无效时返回 401，认证服务不可用时返回 503。
    """
    settings, engine, secret = auth_settings(request)
    shared = settings.auth_mode == "shared"
    claims = read_token(request.cookies.get(COOKIE_NAME, ""), secret, shared=shared)
    if claims is not None:
        account_id, session_id = claims
        try:
            if shared:
                user = current_shared(settings, engine, secret, str(account_id), session_id)
                if user is not None:
                    return user
            else:
                with engine.connect() as connection:
                    row = connection.execute(
                        sa.select(*identity_columns).where(
                            account_id_column == account_id, columns.session_id == session_id
                        )
                    ).mappings().one_or_none()
                if row is not None:
                    return identity(row)
        except (SQLAlchemyError, ValueError):
            raise unavailable() from None
    raise HTTPException(status_code=401, detail="请先登录")


Admin = Annotated[Identity, Depends(current_admin)]
