"""管理学习路线的归档与错配反馈。"""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Request
from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, StringConstraints
from sqlalchemy import text

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.learning.common import reject_invalid_text
from app.learning.route.distribution import distribution_write
from app.learning.permissions import creatorSettings

router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)
Identifier = Annotated[str, StringConstraints(min_length=1, max_length=256), AfterValidator(reject_invalid_text)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
                   AfterValidator(reject_invalid_text)]


class ArchiveRequest(BaseModel):
    """路线版本及归档原因。"""

    model_config = ConfigDict(extra="forbid")
    expected_updated_at: AwareDatetime
    reason: Reason


class ArchiveResult(BaseModel):
    """归档后的状态与版本。"""

    route_id: str
    status: Literal["archived"]
    updated_at: datetime
    archived_at: datetime


class FeedbackRequest(BaseModel):
    """错配路线、学员和人工说明。"""

    model_config = ConfigDict(extra="forbid")
    route_id: Identifier
    student_id: Identifier
    reason: Reason


class FeedbackResult(BaseModel):
    """反馈的记录编号和创建时间。"""

    feedback_id: str
    created_at: datetime


@router.post("/routes/{route_id:path}/archive", summary="归档学习路线", responses={
    404: {"description": "路线不存在"}, 409: {"description": "路线已修改或不可归档"},
    503: {"description": "路线归档暂不可用"},
})
def archive_route(request: Request, admin: Admin, body: ArchiveRequest,
                  route_id: Annotated[Identifier, Path()]) -> ArchiveResult:
    """按预期版本归档路线，保留分发名单和发布快照。

    Args:
        request: 提供请求来源和共享库配置。
        admin: 已认证的管理员。
        body: 预期版本与归档原因。
        route_id: 路线业务编号。

    Returns:
        归档状态及时间。
    """
    with distribution_write(request, admin) as connection:
        row = connection.execute(text("""
            SELECT status, updated_at FROM zg.route WHERE route_id = :id FOR UPDATE
        """), {"id": route_id}).one_or_none()
        if row is None:
            raise HTTPException(404, "路线不存在")
        if row.updated_at != body.expected_updated_at or row.status not in {"draft", "active", "published"}:
            raise HTTPException(409, "路线已修改或当前状态不可归档")
        updated = connection.execute(text("""
            UPDATE zg.route SET status = 'archived', updated_at = clock_timestamp()
            WHERE route_id = :id RETURNING updated_at
        """), {"id": route_id}).scalar_one()
        connection.execute(text("""
            INSERT INTO zg.admin_route_archive(route_id, reason, operator_account_id, archived_at)
            VALUES (:id, :reason, :operator, :updated)
        """), {"id": route_id, "reason": body.reason, "updated": updated,
                 "operator": creatorSettings(request).learning_course_creator_map[admin.id]})
        return ArchiveResult(route_id=route_id, status="archived", updated_at=updated, archived_at=updated)


@router.post("/route-match-feedback", status_code=201, summary="登记路线错配反馈", responses={
    404: {"description": "路线或学员不存在"}, 503: {"description": "错配反馈暂不可用"},
})
def report_mismatch(request: Request, admin: Admin, body: FeedbackRequest) -> FeedbackResult:
    """登记反馈供后续人工调整名单。

    Args:
        request: 提供请求来源和共享库配置。
        admin: 已认证的管理员。
        body: 路线、学员与反馈原因。

    Returns:
        反馈编号及时间。
    """
    with distribution_write(request, admin) as connection:
        saved = connection.execute(text("""
            INSERT INTO zg.admin_route_match_feedback(route_id, student_id, reason, operator_account_id)
            SELECT r.route_id, a.account_id, :reason, :operator
            FROM zg.route r CROSS JOIN zg.account a
            WHERE r.route_id = :route_id AND a.account_id = :student_id
              AND EXISTS (SELECT 1 FROM zg.account_term t WHERE t.account_id = a.account_id AND t.kind = 'student')
            RETURNING CAST(feedback_id AS text) AS feedback_id, created_at
        """), body.model_dump() | {"operator": creatorSettings(request).learning_course_creator_map[admin.id]}
        ).mappings().one_or_none()
        if saved is None:
            raise HTTPException(404, "路线或学员不存在")
        return FeedbackResult.model_validate(saved)
