"""独立后台账号开户与状态变更。"""
from secrets import randbelow
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, field_validator
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.admin_accounts.changes import VersionCheck, accountChange, accountWriter, recordChange
from app.admin_accounts.schemas import SearchText
from app.auth.dependencies import check_origin, unavailable
from app.auth.password_reset import ResetResult, _hash
from app.auth.schemas import Identity


class NewAccount(BaseModel):
    """仅接收独立账号和姓名，初始身份由数据库固定。"""
    model_config = ConfigDict(extra="forbid", strict=True)
    account: SearchText
    name: SearchText

    @field_validator("account", "name")
    @classmethod
    def has_text(cls, value: str) -> str:
        """避免空值和不可见控制符。"""
        if not value or not value.isprintable():
            raise ValueError("姓名和账号不能为空或包含控制字符")
        return value


class Created(ResetResult):
    """仅在开户成功时返回临时密码。"""
    admin_account_id: str
    role: Literal["admin"]
    role_version: int


class StatusChange(VersionCheck):
    """绑定版本，明确指定目标状态。"""
    status: Literal["active", "disabled"]


class StatusReceipt(BaseModel):
    """返回本次变更后的状态和版本。"""
    status: Literal["active", "disabled"]
    role_version: int


def create_account(request: Request, admin: Identity, body: NewAccount) -> Created:
    """仅写管理员账号，开户和审计共用事务，拒绝重复开户。"""
    check_origin(request)
    if not admin.business_admin or not admin._shared_session:
        raise HTTPException(403, "无权创建后台账号")
    writer = accountWriter(request, "admin_account_create")
    target = str(uuid4())
    pin = f"{randbelow(1_000_000):06d}"
    stored = _hash(pin)
    try:
        with writer.begin() as db:
            db.execute(text("SET LOCAL statement_timeout='5s'"))
            db.execute(text("SELECT pg_advisory_xact_lock(5175, 48)"))
            result = db.execute(text("""
                INSERT INTO zg.admin_account
                    (admin_account_id, name, account, password_hash, created_by,
                     must_change_password, password_reset_expires_at)
                SELECT :target, :name, :account, :stored, :actor, true, clock_timestamp()+interval '24 hours'
                FROM zg.admin_account WHERE admin_account_id=:actor AND role=:role AND role_version=:version
                    AND disabled_at IS NULL AND NOT must_change_password
                RETURNING role, role_version, password_reset_expires_at
            """), dict(target=target, name=body.name, account=body.account, stored=stored,
                       actor=admin.id, role=admin.role, version=admin._login_version)).mappings().one_or_none()
            if not result:
                raise HTTPException(401, "登录状态已变更，请重新登录")
            if result["role"] != "admin":
                raise unavailable()
            recordChange(db, admin.id, target, "create", None, "admin", None, False)
            return Created(admin_account_id=target, temporary_password=pin, role=result["role"],
                           role_version=result["role_version"], expires_at=result["password_reset_expires_at"])
    except SQLAlchemyError as exc:
        if getattr(getattr(exc, "orig", None), "sqlstate", None) == "23505":
            raise HTTPException(409, "后台账号已存在") from None
        raise unavailable() from None


def change_status(request: Request, admin: Identity, target: str, body: StatusChange) -> StatusReceipt:
    """保留原凭据及历史，状态变化使既有会话和改密令牌失效。"""
    with accountChange(request, admin, target, body.expected_role_version, "admin_account_status") as (db, item):
        if item["role"] != "admin":
            raise HTTPException(403, "不能直接停用或启用超级管理员")
        disabled = body.status == "disabled"
        if disabled == (item["disabled_at"] is not None):
            raise HTTPException(409, "账号已处于该状态")
        version = db.scalar(text("""
            UPDATE zg.admin_account SET disabled_at=CASE WHEN :off THEN clock_timestamp() END,
                disabled_by=CASE WHEN :off THEN :actor END
            WHERE admin_account_id=:target RETURNING role_version
        """), dict(off=disabled, actor=admin.id, target=target))
        recordChange(db, admin.id, target, "disable" if disabled else "enable", "admin", "admin", not disabled, disabled)
        return StatusReceipt(status=body.status, role_version=version)
