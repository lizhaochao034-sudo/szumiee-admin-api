"""管理员登录、会话查询和退出的 HTTP 入口。"""

from uuid import uuid4

import sqlalchemy as sa
from argon2.exceptions import VerificationError
from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import (
    account_id_column, auth_settings, check_origin, check_password, columns,
    current_admin, identity, identity_columns, login_shared, unavailable,
)
from app.auth.http import AuthRoute
from app.auth.schemas import Identity, LoginBody
from app.core.database import account_table
from app.core.security import COOKIE_NAME, COOKIE_PATH, SESSION_SECONDS, create_token, read_token
from app.core.shared_auth import revoke_shared_session


router = APIRouter(prefix="/api/auth", tags=["auth"], route_class=AuthRoute)


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response) -> Identity:
    """验证账号密码，写入新会话，并设置本端 Cookie。

    \f
    POST /api/auth/login。验证账号密码，写入新会话，并设置本端 Cookie。

    Args:
        body: 登录账号和密码。
        request: 要校验来源的 HTTP 请求。
        response: 用于设置会话 Cookie 的响应。

    Returns:
        管理员身份。

    Raises:
        HTTPException: 凭证无效、来源不受信任或认证服务不可用。
    """
    check_origin(request)
    settings, engine, secret = auth_settings(request)
    login_name, password = body.account.strip(), body.password.get_secret_value()
    invalid = HTTPException(status_code=401, detail="账号或密码错误")
    if not login_name or "\x00" in login_name or not password:
        raise invalid
    try:
        if settings.auth_mode == "shared":
            user, token = login_shared(settings, engine, secret, login_name, password)
        else:
            with engine.connect() as connection:
                stored_hash = connection.scalar(
                    sa.select(columns.password_hash).where(columns.account == login_name)
                )
            if not check_password(password, stored_hash):
                raise invalid
            session_id = uuid4()
            with engine.begin() as connection:
                row = connection.execute(
                    account_table.update()
                    .where(columns.account == login_name, columns.password_hash == stored_hash)
                    .values(session_id=session_id)
                    .returning(*identity_columns)
                ).mappings().one_or_none()
                if row is None:
                    raise invalid
                user = identity(row)
                token = create_token(user.id, session_id, secret)
    except (SQLAlchemyError, VerificationError, ValueError):
        raise unavailable() from None
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=SESSION_SECONDS,
        path=COOKIE_PATH,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )
    return user


@router.get("/me")
def me(request: Request) -> Identity:
    """检查令牌和服务器会话，并返回当前账号信息。

    \f
    GET /api/auth/me。校验令牌及服务器端会话。

    Args:
        request: 携带会话 Cookie 的 HTTP 请求。

    Returns:
        当前管理员身份。

    Raises:
        HTTPException: 会话无效或认证服务不可用。
    """
    return current_admin(request)


@router.post("/logout", status_code=204)
def logout(request: Request) -> Response:
    """撤销匹配的会话并清理本端 Cookie，允许重复退出。

    \f
    POST /api/auth/logout。撤销匹配会话并清除 Cookie，支持重复调用。

    Args:
        request: 携带浏览器来源与会话 Cookie 的 HTTP 请求。

    Returns:
        无正文的 204 响应，包含删除 Cookie 的指令。

    Raises:
        HTTPException: 来源不受信任或认证服务不可用。
    """
    check_origin(request)
    settings, engine, secret = auth_settings(request)
    shared = settings.auth_mode == "shared"
    claims = read_token(request.cookies.get(COOKIE_NAME, ""), secret, shared=shared)
    if claims is not None:
        account_id, session_id = claims
        try:
            if shared:
                revoke_shared_session(engine, str(account_id), session_id)
            else:
                with engine.begin() as connection:
                    connection.execute(
                        account_table.update()
                        .where(account_id_column == account_id, columns.session_id == session_id)
                        .values(session_id=None)
                    )
        except SQLAlchemyError:
            raise unavailable() from None
    response = Response(status_code=204)
    response.delete_cookie(
        COOKIE_NAME, path=COOKIE_PATH, secure=settings.cookie_secure, httponly=True, samesite="lax"
    )
    return response
