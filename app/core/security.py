"""处理密码和本端 JWT 会话。"""

import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from argon2.low_level import Type

COOKIE_NAME = "admin_session"
COOKIE_PATH = "/api/auth"
SESSION_SECONDS = 1800
ISSUER = "szumiee-admin-api"
AUDIENCE = "szumiee-admin-web"
SHARED_AUDIENCE = "szumiee-admin-web-shared"
password_hasher = PasswordHasher(type=Type.ID)
_dummy_hash = password_hasher.hash(secrets.token_urlsafe(32))


def verify_password(password: str, stored_hash: str | None) -> bool:
    """校验 Argon2id 密码。账号不存在时仍执行一次同成本校验。

    Args:
        password: 待校验的密码。
        stored_hash: 账号已保存的密码哈希，允许为空。

    Returns:
        存储哈希类型正确且密码匹配时返回 True。
    """
    is_supported = stored_hash is not None and stored_hash.startswith("$argon2id$")
    try:
        password_hasher.verify(stored_hash if is_supported else _dummy_hash, password)
    except (InvalidHashError, VerifyMismatchError):
        return False
    return is_supported


def create_token(account_id: UUID | str, session_id: UUID, secret: str, *, shared: bool = False) -> str:
    """签发绑定当前服务和会话的短期令牌。

    Args:
        account_id: 管理员账号 ID。
        session_id: 当前登录会话 ID。
        secret: 令牌签名密钥。
        shared: 是否使用共享账号模式对应的令牌受众。

    Returns:
        签名后的 JWT 字符串。
    """
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "iss": ISSUER,
            "aud": SHARED_AUDIENCE if shared else AUDIENCE,
            "sub": str(account_id),
            "jti": str(session_id),
            "iat": now,
            "exp": now + timedelta(seconds=SESSION_SECONDS),
        },
        secret,
        algorithm="HS256",
    )


def read_token(token: str, secret: str, *, shared: bool = False) -> tuple[UUID | str, UUID] | None:
    """验证签名和必要声明，成功时返回账号 ID 与会话 ID。

    Args:
        token: Cookie 中的 JWT 字符串。
        secret: 校验签名所用的密钥。
        shared: 是否使用共享账号模式对应的令牌受众。

    Returns:
        账号 ID 和会话 ID，令牌无效时返回 None。
    """
    try:
        claims = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            issuer=ISSUER,
            audience=SHARED_AUDIENCE if shared else AUDIENCE,
            options={"require": ["iss", "aud", "sub", "jti", "iat", "exp"], "strict_aud": True},
        )
        subject = claims["sub"]
        if not subject or "\x00" in subject:
            return None
        return (subject if shared else UUID(subject)), UUID(claims["jti"])
    except (jwt.InvalidTokenError, ValueError):
        return None
