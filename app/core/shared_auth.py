"""从共享库读取账号，在本端认证库保存和撤销会话。"""

import hmac
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import Engine, RowMapping

from app.core.database import pooled_engine


def shared_auth_engine(url: str) -> Engine:
    """复用独立的共享库连接池。

    Args:
        url: 共享账号库连接地址。

    Returns:
        本进程可复用的 SQLAlchemy 引擎。
    """
    return pooled_engine(url)


def find_shared_account(url: str, *, account: str | None = None, account_id: str | None = None) -> RowMapping | None:
    """按登录名或文本 ID 只读查询管理员。

    Args:
        url: 共享账号库连接地址。
        account: 登录名。非空时优先按此字段匹配。
        account_id: 未传登录名时用于匹配的管理员文本 ID。

    Returns:
        管理员数据库记录，找不到时返回 None。
    """
    predicate, value = ("account", account) if account is not None else ("admin_account_id", account_id)
    with shared_auth_engine(url).begin() as connection:
        connection.execute(text("SET TRANSACTION READ ONLY"))
        connection.execute(text("SET LOCAL statement_timeout = '5s'"))
        return connection.execute(text(f"""
            SELECT admin_account_id, name, role, password_hash, role_version, must_change_password
            FROM zg.admin_account WHERE {predicate} = :value AND disabled_at IS NULL
        """), {"value": value}).mappings().one_or_none()


def credential_tag(secret: str, password_hash: str) -> bytes:
    """用签名密钥计算口令摘要标签，检测口令变更。

    Args:
        secret: 用于生成标签的密钥。
        password_hash: 共享账号密码哈希。

    Returns:
        供本端会话保存和比对的二进制标签。
    """
    return hmac.digest(secret.encode(), b"szumiee-shared-auth:" + password_hash.encode(), "sha256")


def save_shared_session(engine: Engine, account_id: str, session_id: UUID, tag: bytes, version: int) -> None:
    """原子替换该管理员此前的会话。

    Args:
        engine: 本端认证库引擎。
        account_id: 共享管理员账号 ID。
        session_id: 本次登录对应的会话 ID。
        tag: 与当前账号凭证绑定的标签。
        version: 登录时的权限版本。

    Returns:
        返回 None，写事务在函数内提交。
    """
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO admin_auth.shared_admin_session (admin_account_id, session_id, credential_tag, role_version)
            VALUES (:id, :session, :tag, :version)
            ON CONFLICT (admin_account_id) DO UPDATE SET
                session_id = EXCLUDED.session_id, credential_tag = EXCLUDED.credential_tag,
                role_version = EXCLUDED.role_version
        """), {"id": account_id, "session": session_id, "tag": tag, "version": version})


def shared_session_tag(engine: Engine, account_id: str, session_id: UUID) -> tuple[bytes, int] | None:
    """查找对应当前有效会话的口令标签。

    Args:
        engine: 本端认证库引擎。
        account_id: 共享管理员账号 ID。
        session_id: 待校验的会话 ID。

    Returns:
        匹配会话的标签，查无会话时返回 None。
    """
    with engine.connect() as connection:
        row = connection.execute(text("""
            SELECT credential_tag, role_version FROM admin_auth.shared_admin_session
            WHERE admin_account_id = :id AND session_id = :session
        """), {"id": account_id, "session": session_id}).one_or_none()
        return (row[0], row[1]) if row else None


def revoke_shared_session(engine: Engine, account_id: str, session_id: UUID) -> None:
    """只撤销匹配的会话，避免旧 Cookie 退出时影响新会话。

    Args:
        engine: 本端认证库引擎。
        account_id: 共享管理员账号 ID。
        session_id: 要撤销的会话 ID。

    Returns:
        返回 None。若会话已替换或删除，数据库状态保持原样。
    """
    with engine.begin() as connection:
        connection.execute(text("""
            DELETE FROM admin_auth.shared_admin_session
            WHERE admin_account_id = :id AND session_id = :session
        """), {"id": account_id, "session": session_id})
