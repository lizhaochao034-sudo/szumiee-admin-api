"""将经确认的名单原子开通为培养账号、成员档案与学员任期。"""

import json
from secrets import token_urlsafe
from threading import BoundedSemaphore
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, StrictBool
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from app.core.config import ProvisioningSettings, Settings
from app.core.database import pooled_engine
from app.core.security import password_hasher

TABLE = "zg.admin_member_account_import"
_hash_slot = BoundedSemaphore(1)
_writer = pooled_engine


class ConfirmRequest(BaseModel):
    """绑定已预览的名单和本次确认的幂等键。"""

    model_config = ConfigDict(extra="forbid")
    preview_id: UUID
    idempotency_key: UUID
    skip_invalid: StrictBool = False


class ProvisionedAccount(BaseModel):
    """描述按原名单顺序开通的培养及业务账号。"""

    row_number: int
    username: str
    member_account_id: str
    service_account_id: UUID
    initial_password: str | None = None


class ConfirmResult(BaseModel):
    """返回批次回执和仅首次响应包含的初始凭据。"""

    batch_id: UUID
    result: Literal["created", "replayed"]
    items: list[ProvisionedAccount]


def provisioning_engine(settings: Settings) -> Engine | None:
    """按成员开户配置取得专用数据库引擎。

    Args:
        settings: 当前应用启动时加载的配置。

    Returns:
        可用于成员开户的引擎。功能关闭时返回 None。

    Raises:
        HTTPException: 功能已启用但未配置写入地址。
    """
    config = settings if settings.production_strict else ProvisioningSettings()
    if not config.admin_member_account_import_enabled:
        return None
    url = config.admin_member_account_import_database_url
    if url is None:
        raise HTTPException(503, "成员开户写库未配置")
    return _writer(url.get_secret_value())


def store_preview(
    engine: Engine, operator: str, preview_id: UUID, rows: list[tuple[int, dict[str, str]]], skipped: int,
    camp_year: int | None = None,
) -> None:
    """保存有效名单 20 分钟，供同一管理员确认。

    Args:
        engine: 成员开户专用数据库引擎。
        operator: 发起预览的管理员编号。
        preview_id: 待保存的预览编号。
        rows: 原始行号及通过验证的名单行。
        skipped: 未通过验证的行数。
    """
    payload = {"accepted": rows, "skipped": skipped, "camp_year": camp_year}
    with engine.begin() as connection:
        connection.execute(text("SET LOCAL statement_timeout = '5s'"))
        connection.execute(text(f"DELETE FROM {TABLE} WHERE confirmed_at IS NULL AND expires_at <= now()"))
        connection.execute(text(f"""
            INSERT INTO {TABLE} (preview_id, operator, rows, expires_at)
            VALUES (:id, :operator, CAST(:rows AS jsonb), now() + interval '20 minutes')
        """), {"id": preview_id, "operator": operator, "rows": json.dumps(payload)})


def _create_account(connection: Connection, row: dict[str, str], number: int,
                    camp_year: int | None = None) -> ProvisionedAccount:
    """在调用者持有的事务内开户并生成一次性回执。

    Args:
        connection: 当前批次的写入事务连接。
        row: 规范化后的成员资料及登录名。
        number: 回执中的原始行号。

    Returns:
        新账号标识及一次性初始口令。
    """
    item = ProvisionedAccount(row_number=number, username=row["username"], member_account_id=str(uuid4()),
                              service_account_id=uuid4(), initial_password=token_urlsafe(24))
    data = {**row, "member": item.member_account_id, "service": item.service_account_id, "term": str(uuid4()),
            "hash": password_hasher.hash(item.initial_password), "legacy_hash": password_hasher.hash(token_urlsafe(32))}
    data["periods"] = [camp_year] if camp_year else []
    connection.execute(text("""
        INSERT INTO zg.account (account_id, login, personal, settings, camp_periods)
        VALUES (:member, ROW(:username, :legacy_hash)::zg.acct_login,
                ROW(:name, NULL, :school, :major, :grade, :student_number, '训练中', '未认定')::zg.acct_personal,
                ROW('light', 'standard', ROW(false, false, false, false)::zg.acct_notification_prefs)::zg.acct_settings,
                CAST(:periods AS integer[]))
    """), data)
    connection.execute(text("""
        INSERT INTO zg.service_account (account_id, username, name, password_hash, roles)
        VALUES (:service, :username, :name, :hash, ARRAY['student'])
    """), data)
    connection.execute(text("""
        INSERT INTO zg.account_term (term_id, account_id, kind, started_at, legacy_start_unknown)
        VALUES (:term, :member, 'student', clock_timestamp(), false)
    """), data)
    connection.execute(text("""
        INSERT INTO zg.learning_student_identity (service_account_id, student_id) VALUES (:service, :member)
    """), data)
    return item


def confirm_preview(engine: Engine, operator: str, body: ConfirmRequest, conflicts_query) -> ConfirmResult:
    """原子确认一批待开户名单，重放时取回不含凭据的回执。

    Args:
        engine: 与共享账号同库的独立写引擎。
        operator: 从后台会话获取的管理员 ID。
        body: 预览标识及幂等键。
        conflicts_query: 在写事务内重查名单冲突的函数。

    Returns:
        首次成功返回初始凭据，幂等重放时省略凭据。
    """
    if not _hash_slot.acquire(blocking=False):
        raise HTTPException(503, "成员开户正忙，请稍后重试")
    values = {"id": body.preview_id, "operator": operator, "key": body.idempotency_key}
    try:
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            connection.execute(text("SET LOCAL lock_timeout = '3s'"))
            # 锁住同库的开户事务，让冲突复查和实际创建按顺序执行。
            connection.execute(text("SELECT pg_advisory_xact_lock(191576, 8)"))
            draft = connection.execute(text(f"""
                SELECT rows, receipt, idempotency_key, expires_at > clock_timestamp() AS fresh
                FROM {TABLE} WHERE preview_id = :id AND operator = :operator FOR UPDATE
            """), values).mappings().one_or_none()
            if draft is None:
                raise HTTPException(404, "开户预览不存在")
            if draft["receipt"] is not None:
                if draft["idempotency_key"] != body.idempotency_key:
                    raise HTTPException(409, "开户名单已确认")
                return ConfirmResult(batch_id=body.preview_id, result="replayed", items=draft["receipt"])
            if not draft["fresh"]:
                raise HTTPException(409, "开户预览已过期")
            prior = connection.execute(text(f"SELECT 1 FROM {TABLE} WHERE operator = :operator AND idempotency_key = :key"), values)
            if prior.scalar_one_or_none() is not None:
                raise HTTPException(409, "幂等键已用于其他开户名单")
            payload = draft["rows"]
            if isinstance(payload, list):
                accepted = list(enumerate(payload, 1))
            else:
                if payload["skipped"] and not body.skip_invalid:
                    raise HTTPException(409, "请明确确认仅生成通过校验的账号")
                accepted = payload["accepted"]
            if conflicts_query(connection, [row for _, row in accepted]):
                raise HTTPException(409, "名单存在新冲突，请重新预览")
            year = payload.get("camp_year") if isinstance(payload, dict) else None
            if year is not None:
                from app.members.affiliation import require_camp
                require_camp(connection, year)
            items = [_create_account(connection, row, number, year) for number, row in accepted]
            receipt = [item.model_dump(mode="json", exclude={"initial_password"}) for item in items]
            connection.execute(text(f"""
                UPDATE {TABLE} SET rows = NULL, receipt = CAST(:receipt AS jsonb),
                    idempotency_key = :key, confirmed_at = now()
                WHERE preview_id = :id AND operator = :operator
            """), {**values, "receipt": json.dumps(receipt)})
        return ConfirmResult(batch_id=body.preview_id, result="created", items=items)
    finally:
        _hash_slot.release()

