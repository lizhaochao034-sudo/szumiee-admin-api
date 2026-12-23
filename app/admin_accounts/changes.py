"""管理员身份和临时凭据共用的授权、串行事务与审计。"""
import logging
from contextlib import contextmanager
from uuid import uuid4

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.admin_accounts.schemas import AdminRole
from app.auth.dependencies import auth_settings, check_origin, unavailable
from app.auth.schemas import Identity
from app.core.shared_auth import shared_auth_engine


class VersionCheck(BaseModel):
    """确认弹窗所读取的账号版本。"""
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_role_version: int = Field(ge=1, le=9223372036854775807)


class RoleChange(VersionCheck):
    """仅变更管理员身份。"""
    expected_role: AdminRole
    role: AdminRole


class RoleReceipt(BaseModel):
    """供列表回读核对的变更回执。"""
    role: AdminRole
    role_version: int


def accountWriter(request: Request, action: str):
    """选择已启用的独立账号写连接，禁止回退到学员连接。"""
    settings = request.app.state.settings
    if settings.auth_mode != "shared" or not getattr(settings, action + "_enabled"):
        raise unavailable()
    url = getattr(settings, action + "_database_url")
    if not url or not url.get_secret_value().strip():
        raise unavailable()
    return shared_auth_engine(url.get_secret_value())


def recordChange(db, actor: str, target: str, action: str, previous: str | None, current: str,
                 was_disabled: bool | None = False, disabled: bool = False):
    """在写事务内追加成功记录，不保存凭据。"""
    db.execute(text("""
        INSERT INTO zg.admin_account_audit
            (actor_id, target_id, action, previous_role, new_role, previous_disabled,
             current_disabled, request_id, outcome)
        VALUES (:actor, :target, :event, :old, :new, :was_disabled, :disabled, :request, 'success')
    """), dict(actor=actor, target=target, event=action, old=previous, new=current,
              was_disabled=was_disabled, disabled=disabled, request=str(uuid4())))


@contextmanager
def accountChange(request: Request, admin: Identity, target: str, version: int, action: str):
    """串行修改账号并在锁内复核双方。角色和凭据更新均由数据库触发器推进版本。"""
    check_origin(request)
    status_change = action == "admin_account_status"
    allowed = admin.business_admin if status_change else admin.role == "super_admin"
    if not allowed or not admin._shared_session or admin.id == target:
        raise HTTPException(403, "无权修改该账号")
    if not target or len(target) > 256 or "\x00" in target:
        raise HTTPException(422, "账号编号无效")
    try:
        with accountWriter(request, action).begin() as db:
            db.execute(text("SET LOCAL statement_timeout='5s'"))
            db.execute(text("SELECT pg_advisory_xact_lock(5175, 48)"))
            rows = db.execute(text("""
                SELECT admin_account_id, role, role_version, disabled_at, must_change_password
                FROM zg.admin_account WHERE admin_account_id IN (:actor,:target)
                ORDER BY admin_account_id FOR UPDATE
            """), dict(actor=admin.id, target=target)).mappings()
            accounts = {x["admin_account_id"]: x for x in rows}
            actor = accounts.get(admin.id)
            if (not actor or actor["role"] != admin.role or actor["disabled_at"]
                    or actor["must_change_password"] or actor["role_version"] != admin._login_version):
                raise HTTPException(401, "登录状态已变更，请重新登录")
            item = accounts.get(target)
            if not item:
                raise HTTPException(404, "账号不存在")
            if (item["disabled_at"] and not status_change) or item["role_version"] != version:
                raise HTTPException(409, "账号状态已变更，请重新核对")
            yield db, item
    except SQLAlchemyError:
        logging.getLogger(__name__).warning("admin_write_failed operation=%s", action)
        raise unavailable() from None
    # 仅清理旧版本。即使会话库暂不可用，请求鉴权仍会拒绝已失效版本。
    try:
        _, sessions, _ = auth_settings(request)
        with sessions.begin() as conn:
            conn.execute(text("""
                DELETE FROM admin_auth.shared_admin_session
                WHERE admin_account_id=:target AND role_version<=:version
            """), dict(target=target, version=version))
    except (SQLAlchemyError, HTTPException):
        logging.getLogger(__name__).warning("admin_session_cleanup_deferred")


def changeRole(request: Request, admin: Identity, target: str, body: RoleChange) -> RoleReceipt:
    """变更在任管理员身份，保留账号、密码与所有业务历史。"""
    with accountChange(request, admin, target, body.expected_role_version, "admin_role_change") as (db, item):
        if item["role"] != body.expected_role or body.role == item["role"]:
            raise HTTPException(409, "身份已变化或无需变更")
        if item["must_change_password"]:
            raise HTTPException(409, "待修改临时密码，暂不能更改身份")
        if body.role == "admin" and not db.scalar(text("""
            SELECT EXISTS (SELECT 1 FROM zg.admin_account WHERE role='super_admin'
                AND admin_account_id<>:target AND disabled_at IS NULL AND NOT must_change_password)
        """), dict(target=target)):
            raise HTTPException(409, "必须保留有效超级管理员")
        version = db.scalar(text("""
            UPDATE zg.admin_account SET role=:role, role_changed_by=:actor
            WHERE admin_account_id=:target RETURNING role_version
        """), dict(target=target, actor=admin.id, role=body.role))
        recordChange(db, admin.id, target, "role_change", item["role"], body.role)
        return RoleReceipt(role=body.role, role_version=version)
