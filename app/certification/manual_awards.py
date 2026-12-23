"""登记最高等级人工授予及证书，不参与普通申请审批。"""

import json
from collections.abc import Iterator
from contextlib import contextmanager
from time import monotonic
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.certification.issuer_artifacts import verify_certificate
from app.core.config import ManualAwardSettings
from app.core.database import ROLES, pooled_engine
from app.learning.common import reject_invalid_text
from app.learning.diagnostics import database_unavailable
from app.notifications.shared import SafeID

_write_engine = pooled_engine
Level = Literal["卓越"]


class ManualAwardRequest(BaseModel):
    """人工授级申请参数及受管证书 UUID。"""

    model_config = ConfigDict(extra="forbid")
    account_id: SafeID
    level: Level
    evidence: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
                        AfterValidator(reject_invalid_text)]
    idempotency_key: UUID
    certificate_id: UUID


class AwardReceipt(BaseModel):
    """已经提交的授级回执，支持按原操作重放。"""

    certificate_id: UUID
    account_id: str
    level: Level
    status: Literal["passed"] = "passed"
    operator_id: str
    operator_name: str
    awarded_at_ms: int


@contextmanager
def _award_connection(request: Request, admin: Identity) -> Iterator[Connection]:
    """校验共享管理员身份并打开独立人工授级事务。

    Args:
        request: 提供认证模式与诊断上下文的 HTTP 请求。
        admin: 已完成后台会话验证的操作者。

    Yields:
        已完成目标写库身份匹配的事务连接。
    """
    startup = request.app.state.settings
    if startup.auth_mode != "shared" or admin.role not in ROLES:
        raise HTTPException(403, "人工授级需要共享后台管理员身份")
    started = monotonic()
    try:
        settings = startup if startup.production_strict else ManualAwardSettings()
        dsn = settings.certification_manual_award_database_url
        if not settings.certification_manual_award_write_enabled or not dsn or not dsn.get_secret_value():
            raise database_unavailable(request, "certification.manual_award", started, "人工授级写入尚未启用")
        with _write_engine(dsn.get_secret_value()).begin() as connection:
            connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            target = connection.execute(text("""
                SELECT name, role FROM zg.admin_account WHERE admin_account_id = :id
            """), {"id": admin.id}).one_or_none()
            if target is None or target.role != admin.role or target.name != admin.name or not target.name.strip():
                raise HTTPException(403, "目标共享库无法确认后台管理员身份")
            yield connection
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, "certification.manual_award", started, "人工授级暂不可用", error) from None


def _register_award(connection: Connection, admin: Identity, body: ManualAwardRequest) -> AwardReceipt:
    """登记单笔人工授级并原子回写认证和人员档案。

    Args:
        connection: 已验证写入权限的事务连接。
        admin: 写入审计用的后台身份快照。
        body: 已验证的授级请求。

    Returns:
        本次正式授级或成功重放的回执。
    """
    values = body.model_dump(mode="json") | {"operator_id": admin.id, "operator_name": admin.name}
    scope = json.dumps([admin.id, str(body.idempotency_key)], ensure_ascii=True)
    connection.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:scope, 3434))"), {"scope": scope})
    previous = connection.execute(text("""
        SELECT certificate_id, account_id, level, evidence, operator_id, operator_name, awarded_at_ms
          FROM zg.admin_manual_certification_award WHERE operator_id = :operator_id
           AND idempotency_key = CAST(:idempotency_key AS uuid)
    """), values).mappings().one_or_none()
    if previous is not None:
        if any(previous[key] != values[key] for key in ("certificate_id", "account_id", "level", "evidence")):
            raise HTTPException(409, "幂等键已用于其他授级请求")
        return AwardReceipt.model_validate(previous)

    member = connection.execute(text("""
        SELECT (a.personal).engineer_level AS current_level
          FROM zg.account a WHERE a.account_id = :account_id FOR NO KEY UPDATE
    """), values).one_or_none()
    if member is None:
        raise HTTPException(404, "学员不存在")
    eligible = connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM zg.account_term WHERE account_id = :account_id
                        AND kind = 'student' AND ended_at IS NULL)
    """), values)
    if not eligible:
        raise HTTPException(409, "该成员没有有效学员任期")
    already_awarded = connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM zg.certification WHERE student_id = :account_id
                       AND level = :level AND status = 'passed')
    """), values)
    if member.current_level == body.level or already_awarded:
        raise HTTPException(409, "该学员已获得最高等级")
    values["cert_url"] = verify_certificate(body.certificate_id, account_id=body.account_id, level=body.level)
    values["awarded_at_ms"] = connection.scalar(text("""
        SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
    """))
    inserted = connection.scalar(text("""
        INSERT INTO zg.certification (certification_id, student_id, level, admin_id, admin_name,
                                       admin_at, cert_url, status)
        VALUES (:certificate_id, :account_id, :level, :operator_id, :operator_name, :awarded_at_ms, :cert_url, 'passed')
        ON CONFLICT (certification_id) DO NOTHING RETURNING certification_id
    """), values)
    if inserted is None:
        raise HTTPException(409, "证书编号已使用")
    connection.execute(text("""
        UPDATE zg.account a SET personal.engineer_level = :level,
            achievements.certifications = array_append(
                COALESCE((a.achievements).certifications, ARRAY[]::zg.acct_certification_ref[]),
                ROW(:certificate_id, :level, true, to_timestamp(:awarded_at_ms / 1000.0),
                    :operator_name, :cert_url)::zg.acct_certification_ref)
         WHERE a.account_id = :account_id
    """), values)
    connection.execute(text("""
        INSERT INTO zg.admin_manual_certification_award
            (certificate_id, account_id, level, evidence, operator_id, operator_name, idempotency_key, awarded_at_ms)
        VALUES (:certificate_id, :account_id, :level, :evidence, :operator_id,
                :operator_name, CAST(:idempotency_key AS uuid), :awarded_at_ms)
    """), values)
    return AwardReceipt.model_validate(values)


router = APIRouter(prefix="/api/auth/certification", tags=["certification"], route_class=AuthRoute,
                   dependencies=[Depends(check_origin)])


@router.post("/manual-awards", summary="独立登记最高等级人工授予", responses={
    401: {"description": "请先登录"},
    403: {"description": "来源或共享后台身份不符合要求"},
    404: {"description": "学员不存在"},
    409: {"description": "学员状态、证书或幂等键冲突"},
    413: {"description": "证书文件超过大小限制"},
    503: {"description": "人工授级写入或受管目录暂不可用"},
})
def create_manual_award(request: Request, admin: Admin, body: ManualAwardRequest) -> AwardReceipt:
    """从受管证书登记一笔独立的最高等级授予。

    Args:
        request: 通过 Origin 校验的 HTTP 请求。
        admin: 已认证的后台管理员。
        body: 学员、等级、依据、幂等键和证书编号。

    Returns:
        与正式证书编号绑定的授级回执。
    """
    with _award_connection(request, admin) as connection:
        return _register_award(connection, admin, body)
