"""从共享库读取账号，在本端认证库保存和撤销会话。"""

import hmac
from functools import lru_cache
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import Engine, RowMapping

from app.core.database import database_engine


@lru_cache(maxsize=1)
def shared_auth_engine(url: str) -> Engine:
    """复用独立的共享库连接池。"""
    return database_engine(url)


def find_shared_account(url: str, *, account: str | None = None, account_id: str | None = None) -> RowMapping | None:
    """按登录名或文本 ID 只读查询管理员。"""
    predicate, value = ("account", account) if account is not None else ("admin_account_id", account_id)
    with shared_auth_engine(url).begin() as connection:
        connection.execute(text("SET TRANSACTION READ ONLY"))
        connection.execute(text("SET LOCAL statement_timeout = '5s'"))
        return connection.execute(text(f"""
            SELECT admin_account_id, name, role, password_hash
            FROM zg.admin_account WHERE {predicate} = :value
        """), {"value": value}).mappings().one_or_none()


def credential_tag(secret: str, password_hash: str) -> bytes:
    """用签名密钥计算口令摘要标签，检测口令变更。"""
    return hmac.digest(secret.encode(), b"szumiee-shared-auth:" + password_hash.encode(), "sha256")


def save_shared_session(engine: Engine, account_id: str, session_id: UUID, tag: bytes) -> None:
    """原子替换该管理员此前的会话。"""
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO admin_auth.shared_admin_session (admin_account_id, session_id, credential_tag)
            VALUES (:id, :session, :tag)
            ON CONFLICT (admin_account_id) DO UPDATE SET
                session_id = EXCLUDED.session_id, credential_tag = EXCLUDED.credential_tag
        """), {"id": account_id, "session": session_id, "tag": tag})


def shared_session_tag(engine: Engine, account_id: str, session_id: UUID) -> bytes | None:
    """查找对应当前有效会话的口令标签。"""
    with engine.connect() as connection:
        return connection.scalar(text("""
            SELECT credential_tag FROM admin_auth.shared_admin_session
            WHERE admin_account_id = :id AND session_id = :session
        """), {"id": account_id, "session": session_id})


def revoke_shared_session(engine: Engine, account_id: str, session_id: UUID) -> None:
    """只撤销匹配的会话，避免旧 Cookie 退出时影响新会话。"""
    with engine.begin() as connection:
        connection.execute(text("""
            DELETE FROM admin_auth.shared_admin_session
            WHERE admin_account_id = :id AND session_id = :session
        """), {"id": account_id, "session": session_id})
