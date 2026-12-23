"""使用独立写入角色在本端认证库任命和撤任管理员。"""

from collections.abc import Iterator
from contextlib import contextmanager
from threading import BoundedSemaphore
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.admin_accounts.schemas import AdminAccountDetail
from app.auth.dependencies import Admin, auth_settings, check_origin, unavailable
from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.core.config import AppointmentSettings
from app.core.database import pooled_engine
from app.core.security import COOKIE_NAME, password_hasher, read_token
from app.learning.dependencies import learning_connection
from app.members.schemas import SafeText


class AppointmentItem(BaseModel):
    """用真实成员 ID 和独立的初始口令创建后台账号。"""

    model_config = ConfigDict(extra="forbid")
    member_account_id: Annotated[SafeText, StringConstraints(min_length=1, max_length=256)]
    initial_password: SecretStr = Field(min_length=12, max_length=1024)


class AppointmentRequest(BaseModel):
    """描述一次原子任命的成员批次。"""

    model_config = ConfigDict(extra="forbid")
    items: list[AppointmentItem] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def validate_members(self):
        """拒绝重复成员，确保一批只为同一成员创建一个账号。"""
        if len({item.member_account_id for item in self.items}) != len(self.items):
            raise ValueError("成员账号不能重复")
        return self


class AppointmentResult(BaseModel):
    """按提交顺序返回新建账号及其成员绑定。"""

    items: list[AdminAccountDetail]


class RevocationResult(BaseModel):
    """描述后台账号撤任后的状态及本次操作结果。"""

    admin_account_id: UUID
    status: Literal["disabled"] = "disabled"
    result: Literal["revoked", "unchanged"]


router = APIRouter(prefix="/api/auth/admin-appointments", tags=["admin-accounts"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无管理员任命写权限"},
                              503: {"description": "认证、账号写库或成员来源暂不可用"}})
_write_engine = pooled_engine
_hash_slot = BoundedSemaphore(1)


def write_access(request: Request, admin: Identity) -> tuple[str, UUID, UUID]:
    """校验可信来源、当前角色以及本端写配置。

    Args:
        request: 携带认证 Cookie 与浏览器来源的请求。
        admin: 当前后台身份。

    Returns:
        独立本端写连接地址、操作者账号 UUID 和会话 UUID。
    """
    check_origin(request)
    settings, _, secret = auth_settings(request)
    config = settings if settings.production_strict else AppointmentSettings()
    if admin.role != "super_admin" or settings.auth_mode != "local" or not config.admin_appointment_write_enabled:
        raise HTTPException(403, "后台账号任命写入未开放")
    url = config.admin_appointment_write_database_url
    if url is None:
        raise unavailable()
    claims = read_token(request.cookies.get(COOKIE_NAME, ""), secret)
    if claims is None or not isinstance(claims[0], UUID) or str(claims[0]) != admin.id:
        raise HTTPException(401, "请先登录")
    return url.get_secret_value(), claims[0], claims[1]


@contextmanager
def write_connection(access: tuple[str, UUID, UUID]) -> Iterator[Connection]:
    """串行化任命和撤任，并在写事务内复核超管会话。

    Args:
        access: 本端写连接地址与操作者会话标识。

    Yields:
        本端认证库写入事务。
    """
    url, account_id, session_id = access
    try:
        with _write_engine(url).begin() as connection:
            connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            # 事务锁覆盖不同操作者的撤任请求，避免同时通过最后超管检查。
            connection.execute(text("SELECT pg_advisory_xact_lock(627915314, 1)"))
            actor = connection.scalar(text("""
                SELECT admin_account_id FROM admin_auth.admin_account
                WHERE admin_account_id = :id AND session_id = :session
                  AND role = 'super_admin' AND disabled_at IS NULL
                FOR UPDATE
            """), {"id": account_id, "session": session_id})
            if actor is None:
                raise HTTPException(401, "请先登录")
            yield connection
    except IntegrityError as error:
        if getattr(error.orig, "sqlstate", None) == "23505":
            raise HTTPException(409, "成员已经绑定后台账号或登录名已存在") from None
        raise unavailable() from None
    except (ValueError, SQLAlchemyError):
        raise unavailable() from None


def member_names(request: Request, admin: Identity, ids: list[str]) -> dict[str, tuple[str, str]]:
    """从共享成员目录只读查询登录名和显示名。

    Args:
        request: 提供业务库只读配置的请求。
        admin: 当前后台身份。
        ids: 批次内的成员主键。

    Returns:
        以成员主键索引的登录名和显示名。
    """
    with learning_connection(request, admin) as connection:
        rows = connection.execute(text("""
            SELECT a.account_id, a.username, a.name
            FROM zg.account a JOIN zg.member_identity m ON m.account_id = a.account_id
            WHERE a.account_id = ANY(CAST(:ids AS text[]))
        """), {"ids": ids}).mappings().all()
    if len(rows) != len(ids):
        raise HTTPException(404, "批次中存在未找到的成员")
    result = {}
    for row in rows:
        account = (row["username"] or "").strip()
        name = (row["name"] or "").strip() or account
        if not account or len(account) > 128 or len(name) > 128:
            raise HTTPException(409, "成员账号或显示名不符合后台开户要求")
        result[row["account_id"]] = (account, name)
    return result


@router.post("", status_code=201, summary="批量任命本端管理员", responses={
    404: {"description": "批次包含不存在的成员"}, 409: {"description": "成员绑定或登录名冲突"},
})
def appoint(body: AppointmentRequest, request: Request, admin: Admin) -> AppointmentResult:
    """为每位选中的成员创建普通管理员账号，批次整体提交。

    Args:
        body: 成员主键和开户口令列表。
        request: 提供认证与成员查询配置的请求。
        admin: 当前后台身份。

    Returns:
        不包含任何凭据的新建账号结果。
    """
    access = write_access(request, admin)
    ids = [item.member_account_id for item in body.items]
    names = member_names(request, admin, ids)
    if not _hash_slot.acquire(blocking=False):
        raise unavailable()
    try:
        hashes = [password_hasher.hash(item.initial_password.get_secret_value()) for item in body.items]
    finally:
        _hash_slot.release()
    results = []
    with write_connection(access) as connection:
        for member_id, stored_hash in zip(ids, hashes, strict=True):
            account_id = uuid4()
            account, name = names[member_id]
            connection.execute(text("""
                INSERT INTO admin_auth.admin_account (admin_account_id, member_account_id, account, name,
                                                      password_hash, role)
                VALUES (:id, :member_id, :account, :name, :password_hash, 'admin')
            """), {"id": account_id, "member_id": member_id, "account": account, "name": name,
                   "password_hash": stored_hash})
            results.append(AdminAccountDetail(admin_account_id=str(account_id), member_account_id=member_id,
                                              account=account, name=name, role="admin"))
    return AppointmentResult(items=results)


@router.delete("/{admin_account_id}", summary="撤任并停用本端管理员", responses={
    404: {"description": "后台账号不存在"}, 409: {"description": "不能撤任最后一位有效超管"},
})
def revoke(admin_account_id: UUID, request: Request, admin: Admin) -> RevocationResult:
    """停用账号并清空现有会话，保留账号和成员绑定。

    Args:
        admin_account_id: 要撤任的本端后台账号 UUID。
        request: 携带会话和可信浏览器来源的请求。
        admin: 当前后台身份。

    Returns:
        停用状态及操作结果。
    """
    with write_connection(write_access(request, admin)) as connection:
        target = connection.execute(text("""
            SELECT role, disabled_at FROM admin_auth.admin_account WHERE admin_account_id = :id
        """), {"id": admin_account_id}).mappings().one_or_none()
        if target is None:
            raise HTTPException(404, "后台管理员账号不存在")
        if target["disabled_at"] is not None:
            return RevocationResult(admin_account_id=admin_account_id, result="unchanged")
        if target["role"] == "super_admin" and not connection.scalar(text("""
            SELECT EXISTS (SELECT 1 FROM admin_auth.admin_account
                WHERE role = 'super_admin' AND disabled_at IS NULL AND admin_account_id <> :id)
        """), {"id": admin_account_id}):
            raise HTTPException(409, "不能撤任最后一位有效超管")
        connection.execute(text("""
            UPDATE admin_auth.admin_account SET disabled_at = CURRENT_TIMESTAMP, session_id = NULL
            WHERE admin_account_id = :id
        """), {"id": admin_account_id})
    return RevocationResult(admin_account_id=admin_account_id, result="revoked")
