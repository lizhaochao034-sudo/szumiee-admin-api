"""维护徽章显式选用的固定资料图标。"""

from uuid import UUID

from fastapi import HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.schemas import Identity
from app.notifications.shared import relation_exists

IMAGE_TYPES = ("image/png", "image/jpeg", "image/webp")


def icon_join(connection: Connection) -> tuple[str, str]:
    """返回图标投影和固定连接语句，兼容尚未迁移的库。"""
    if relation_exists(connection, "zg.admin_badge_icon"):
        return ("i.file_id AS icon_file_id, i.content_version AS icon_content_version",
                "LEFT JOIN zg.admin_badge_icon i USING (badge_id)")
    return "NULL::uuid AS icon_file_id, NULL::bigint AS icon_content_version", ""


def select_icon(connection: Connection, request: Request, admin: Identity, file_id: UUID) -> int:
    """锁定调用者可访问的活跃通用光栅资料。

    Args:
        connection: 徽章定义的写事务，锁持有至提交。
        request: 提供认证模式的 HTTP 请求。
        admin: 当前管理员。依据会话的业务权限确定资料范围。
        file_id: 待选作图标的资料标识。

    Returns:
        查验并锁定时的资料内容版本。

    Raises:
        HTTPException: 图标功能未迁移、资料不可见或用途和类型不符。
    """
    if not relation_exists(connection, "zg.admin_badge_icon"):
        raise HTTPException(503, "资料图标尚未开放")
    row = connection.execute(text("""
        SELECT f.content_version, f.purpose, v.media_type
        FROM zg.admin_library_file f JOIN zg.admin_library_file_version v USING (file_id, content_version)
        WHERE f.file_id = :id AND f.archived_at IS NULL AND (:all_files OR f.owner_id = :actor)
        FOR KEY SHARE OF f
    """), {"id": file_id, "all_files": admin.business_admin,
           "actor": f"{request.app.state.settings.auth_mode}:{admin.id}"}).one_or_none()
    if row is None:
        raise HTTPException(404, "资料不存在")
    if row.purpose != "general" or row.media_type not in IMAGE_TYPES:
        raise HTTPException(422, "徽章图标须使用通用 PNG、JPEG 或 WebP 资料")
    return row.content_version


def store_icon(connection: Connection, badge_id: str, file_id: UUID | None, version: int | None) -> None:
    """同事务替换固定图标绑定。切换到 HTTPS 时传空资料标识。"""
    if file_id is None:
        connection.execute(text("DELETE FROM zg.admin_badge_icon WHERE badge_id = :id"), {"id": badge_id})
        return
    connection.execute(text("""
        INSERT INTO zg.admin_badge_icon (badge_id, file_id, content_version) VALUES (:id, :file, :version)
        ON CONFLICT (badge_id) DO UPDATE SET file_id = EXCLUDED.file_id, content_version = EXCLUDED.content_version
    """), {"id": badge_id, "file": file_id, "version": version})


def read_icon(connection: Connection, badge_id: str) -> tuple[str, bytes]:
    """查询徽章图标固定版本，只传回允许内联的媒体类型。"""
    row = None
    if relation_exists(connection, "zg.admin_badge_icon"):
        row = connection.execute(text("""
            SELECT v.media_type, v.content FROM zg.admin_badge_icon i
            JOIN zg.admin_library_file_version v USING (file_id, content_version)
            WHERE i.badge_id = :id
        """), {"id": badge_id}).one_or_none()
    if row is None or row.media_type not in IMAGE_TYPES:
        raise HTTPException(404, "徽章没有资料图标")
    return row.media_type, row.content
