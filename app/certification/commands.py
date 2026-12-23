"""提供后台认证终审的原子写入及原操作回执。"""

import json
from collections.abc import Iterator
from contextlib import contextmanager
from time import monotonic
from typing import Annotated, Literal, Self

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.certification.schemas import ReviewAction, Status, SupplementItem
from app.core.config import CertificationWriteSettings
from app.core.database import ROLES, pooled_engine
from app.learning.common import reject_invalid_text
from app.learning.diagnostics import database_unavailable


router = APIRouter(prefix="/api/auth/certification", tags=["certification"], route_class=AuthRoute,
                   dependencies=[Depends(check_origin)], responses={
                       401: {"description": "请先登录"},
                       403: {"description": "请求来源或共享后台身份不符合要求"},
                       503: {"description": "终审写入尚未启用或暂不可用"},
                   })
ApplicationID = Annotated[str, StringConstraints(min_length=1, max_length=256),
                          AfterValidator(reject_invalid_text)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
                   AfterValidator(reject_invalid_text)]
_write_engine = pooled_engine


class ReturnRequest(BaseModel):
    """终审退回的预期阶段、状态及补充要求。"""

    model_config = ConfigDict(extra="forbid")
    stage: Literal["admin_review"]
    expected_status: Status
    reason: Reason
    supplement_items: list[SupplementItem] = Field(default_factory=list, max_length=20)


class ReviewItem(BaseModel):
    """一项后台终审决定及读取时的申请状态。"""

    model_config = ConfigDict(extra="forbid")
    application_id: ApplicationID
    stage: Literal["admin_review"]
    decision: Literal["approve", "reject"]
    expected_status: Status
    reason: Reason | None = None

    @model_validator(mode="after")
    def require_rejection_reason(self) -> Self:
        """检查驳回决定是否包含有效原因。

        Returns:
            通过校验的审核项。

        Raises:
            ValueError: 驳回未提供原因。
        """
        if self.decision == "reject" and self.reason is None:
            raise ValueError("驳回时必须提供原因")
        return self


class BatchReviewRequest(BaseModel):
    """一批互不重复的认证申请终审决定。"""

    model_config = ConfigDict(extra="forbid")
    items: list[ReviewItem] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def require_unique_applications(self) -> Self:
        """检查同一请求内的申请编号是否唯一。

        Returns:
            通过校验的批量请求。

        Raises:
            ValueError: 同一申请在批次中出现多次。
        """
        if len({item.application_id for item in self.items}) != len(self.items):
            raise ValueError("同一批次不能重复审核同一申请")
        return self


class ReviewReceipt(BaseModel):
    """已提交操作的状态及审核人历史快照。"""

    application_id: str
    action: ReviewAction
    status: Literal["processing", "rejected"]
    reviewer_id: str
    reviewer_name: str
    reviewed_at_ms: int


class ReviewFailure(BaseModel):
    """未写入的审核项及对应业务错误。"""

    application_id: str
    status_code: Literal[404, 409]
    detail: str


class BatchReviewResult(BaseModel):
    """与请求顺序一致的逐项审核回执或业务错误。"""

    items: list[ReviewReceipt | ReviewFailure]


@contextmanager
def _write_connection(request: Request, admin: Identity) -> Iterator[Connection]:
    """验证共享身份并开启认证专用写事务。

    Args:
        request: 提供会话模式和诊断路由信息的请求。
        admin: 已由 Cookie 会话及共享认证源校验的管理员。

    Yields:
        已验证同一管理员存在于目标共享库的 PostgreSQL 连接。

    Raises:
        HTTPException: 缺少共享身份时返回 403，写开关关闭或持久化失败时返回 503。
    """
    startup = request.app.state.settings
    if startup.auth_mode != "shared" or admin.role not in ROLES:
        raise HTTPException(403, "终审需要共享后台管理员身份")
    started = monotonic()
    try:
        settings = startup if startup.production_strict else CertificationWriteSettings()
        url = settings.certification_write_database_url
        # 仅未升级的开发配置可以继续使用旧变量；显式空值表示停用。
        if url is None and not startup.production_strict:
            url = settings.certification_database_url
        if not settings.certification_write_enabled or url is None or not url.get_secret_value().strip():
            raise database_unavailable(request, "certification.write", started, "认证终审写入尚未启用")
        with _write_engine(url.get_secret_value()).begin() as connection:
            connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            target = connection.execute(text("""
                SELECT name, role FROM zg.admin_account WHERE admin_account_id = :id
            """), {"id": admin.id}).one_or_none()
            if target is None or target.role != admin.role or target.name != admin.name or not target.name.strip():
                raise HTTPException(403, "目标共享库无法确认后台管理员身份")
            yield connection
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, "certification.write", started, "认证终审暂不可用", error) from None


def _record_review(connection: Connection, admin: Identity, application_id: str, expected_status: Status,
                   action: ReviewAction, reason: str | None, supplement_items: list[SupplementItem]) -> ReviewReceipt:
    """串行化单项终审，同时保存状态、审核快照及审计。

    Args:
        connection: 已校验管理员的写事务连接。
        admin: 操作人身份及当前姓名。
        application_id: 认证申请业务主键。
        expected_status: 客户端读取到的状态。
        action: 后台终审操作。
        reason: 审核说明，退回和驳回时必填。
        supplement_items: 需记录的结构化补充项。

    Returns:
        新写入或匹配原审计记录的终审回执。

    Raises:
        HTTPException: 申请不存在返回 404，状态或历史操作有冲突返回 409。
    """
    target_status: Literal["processing", "rejected"] = "processing" if action == "approve" else "rejected"
    params = {"id": application_id, "operator": admin.id, "name": admin.name, "action": action,
              "expected": expected_status, "reason": reason,
              "status": target_status}
    current_status = connection.scalar(text("""
        SELECT status FROM zg.certification WHERE certification_id = :id FOR UPDATE
    """), params)
    if current_status is None:
        raise HTTPException(404, "认证申请不存在")
    items = [item.model_dump() for item in supplement_items]
    prior = connection.execute(text("""
        SELECT action, from_status, to_status AS status, operator_admin_id AS reviewer_id,
               operator_name AS reviewer_name, reason, supplement_items, reviewed_at_ms
        FROM zg.admin_certification_audit WHERE certification_id = :id
    """), params).mappings().one_or_none()
    if prior is not None:
        if (prior["reviewer_id"], prior["action"], prior["from_status"], prior["reason"], prior["supplement_items"]) == (
            admin.id, action, expected_status, reason, items
        ):
            return ReviewReceipt.model_validate(dict(prior) | {"application_id": application_id})
        raise HTTPException(409, "该申请已保存其他后台终审操作")
    if current_status != "minister_approved" or current_status != expected_status:
        raise HTTPException(409, "预期状态已过期或当前状态不可终审")

    at_ms = connection.execute(text("""
        UPDATE zg.certification
        SET status = :status, admin_id = :operator, admin_name = :name,
            admin_at = floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint,
            reject_reason = CASE WHEN :action = 'approve' THEN NULL ELSE :reason END,
            rejected_by = CASE WHEN :action = 'approve' THEN NULL ELSE :operator END,
            rejected_at = CASE WHEN :action = 'approve' THEN NULL ELSE
                floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint END
        WHERE certification_id = :id
        RETURNING admin_at::bigint
    """), params).scalar_one()
    connection.execute(text("""
        INSERT INTO zg.admin_certification_audit (certification_id, action, operator_admin_id, operator_name,
                                                 from_status, to_status, reviewed_at_ms, reason, supplement_items)
        VALUES (:id, :action, :operator, :name, :expected, :status, :at, :reason, CAST(:items AS jsonb))
    """), params | {"at": at_ms, "items": json.dumps(items, ensure_ascii=False)})
    return ReviewReceipt(application_id=application_id, action=action, status=target_status,
                         reviewer_id=admin.id, reviewer_name=admin.name, reviewed_at_ms=at_ms)


@router.post("/applications/{application_id:path}/returns", summary="后台终审退回认证申请", responses={
    404: {"description": "认证申请不存在"}, 409: {"description": "申请状态或原终审操作冲突"},
})
def return_application(request: Request, admin: Admin, body: ReturnRequest,
                       application_id: Annotated[ApplicationID, Path()]) -> ReviewReceipt:
    """保存终审退回结果及补充要求，原认证记录进入 rejected。

    Args:
        request: 已通过来源校验的请求。
        admin: 发起终审的共享管理员。
        body: 预期阶段、状态、退回原因及补充项。
        application_id: 可含斜杠的认证申请编号。

    Returns:
        申请驳回回执。
    """
    with _write_connection(request, admin) as connection:
        return _record_review(connection, admin, application_id, body.expected_status,
                              "return", body.reason, body.supplement_items)


@router.post("/reviews", summary="批量后台终审认证申请")
def review_applications(request: Request, admin: Admin, body: BatchReviewRequest) -> BatchReviewResult:
    """批量保存后台终审决定，逐项返回不存在和状态冲突。

    Args:
        request: 已通过来源校验的请求。
        admin: 发起终审的共享管理员。
        body: 一条或多条后台终审决定。

    Returns:
        与请求顺序一致的逐项结果。

    Raises:
        HTTPException: 写入服务不可用时返回 503，并回滚本次批量写入。
    """
    results: dict[str, ReviewReceipt | ReviewFailure] = {}
    with _write_connection(request, admin) as connection:
        # 按固定顺序锁行，避免重叠批次因请求顺序不同而形成循环等待。
        for item in sorted(body.items, key=lambda item: item.application_id):
            application_id = item.application_id
            try:
                results[application_id] = _record_review(connection, admin, application_id, item.expected_status,
                                                         item.decision, item.reason, [])
            except HTTPException as error:
                if error.status_code not in (404, 409):
                    raise
                results[application_id] = ReviewFailure(application_id=application_id,
                                                        status_code=error.status_code, detail=error.detail)
    return BatchReviewResult(items=[results[item.application_id] for item in body.items])
