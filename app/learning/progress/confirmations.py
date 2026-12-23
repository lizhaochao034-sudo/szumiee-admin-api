"""由授课教师通过后台会话确认报名完成并保留操作依据。"""

from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.core.config import ConfirmationSettings
from app.learning import PREFIX
from app.learning.common import reject_invalid_text
from app.learning.version.schemas import BusinessId
from app.learning.dependencies import learning_engine

router = APIRouter(prefix=PREFIX, tags=['learning'], route_class=AuthRoute)
Evidence = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
                     AfterValidator(reject_invalid_text)]


class Confirmation(BaseModel):
    """指定课程、发布版本、报名学员和确认依据。"""

    model_config = ConfigDict(extra='forbid')
    course_id: BusinessId
    version_id: UUID
    account_ids: list[BusinessId] = Field(min_length=1, max_length=100)
    evidence: Evidence
    idempotency_key: str = Field(pattern=r'^[a-zA-Z0-9._:-]{1,128}$')

    @model_validator(mode='after')
    def unique_accounts(self):
        """拒绝同一批次内的重复学员标识。"""
        if len(self.account_ids) != len(set(self.account_ids)):
            raise ValueError('学员账号不能重复')
        return self


class ConfirmationItem(BaseModel):
    """返回单个学员的确认结果。"""

    account_id: str
    result: Literal['confirmed', 'already_completed', 'not_enrolled', 'version_mismatch']


class ConfirmationResult(BaseModel):
    """保存整批流水标识与按请求顺序排列的逐项结果。"""

    confirmation_id: UUID
    items: list[ConfirmationItem]


def lockTeachingCourse(connection: Connection, course_id: str, teacher_id: str) -> str:
    """锁定课程并核对授课人。本地锁函数避免为确认角色授予课程修改权限。"""
    helper = connection.scalar(text("SELECT to_regprocedure('zg.zg5175_lock_teaching_course(text)') IS NOT NULL"))
    sql = (
        "SELECT teacher_id, status FROM zg.zg5175_lock_teaching_course(:course_id)"
        if helper else
        "SELECT teacher_id, status FROM zg.course WHERE course_id=:course_id FOR SHARE"
    )
    course = connection.execute(text(sql), {'course_id': course_id}).one_or_none()
    if course is None or course.teacher_id != teacher_id:
        raise HTTPException(403, '该课程不在教师授课范围内')
    return course.status


def confirm(connection: Connection, auth_mode: str, admin_id: str,
            teacher_id: str, body: Confirmation) -> ConfirmationResult:
    """校验授课关系并在同一事务更新报名、留存批次流水。

    Args:
        connection: 开启读写事务的专用连接。
        auth_mode: 后台账号所属的认证模式。
        admin_id: 已认证的后台账号标识。
        teacher_id: 通过部署配置映射的教师档案标识。
        body: 课程版本、学员名单、依据及幂等键。

    Returns:
        新批次结果或同键同参的原结果。

    Raises:
        HTTPException: 教师无权确认、课程版本不存在、幂等冲突或迁移缺失。
    """
    if not connection.scalar(text("SELECT to_regclass('zg.admin_course_confirmation') IS NOT NULL")):
        raise HTTPException(503, '课程确认数据源暂不可用')
    params = {**body.model_dump(), 'auth_mode': auth_mode, 'admin_id': admin_id, 'teacher_id': teacher_id,
              'confirmation_id': uuid4(), 'fingerprint': sha256(body.model_dump_json().encode()).hexdigest()}
    status = lockTeachingCourse(connection, body.course_id, teacher_id)
    original = connection.execute(text("""
        SELECT fingerprint, result FROM zg.admin_course_confirmation
        WHERE auth_mode=:auth_mode AND admin_id=:admin_id AND request_key=:idempotency_key
    """), params).one_or_none()
    if original is not None:
        return replay(original, params['fingerprint'])
    if status == 'archived':
        raise HTTPException(409, '课程已归档')
    if connection.scalar(text("""
        SELECT 1 FROM zg.admin_course_version WHERE course_id=:course_id AND version_id=:version_id
    """), params) is None:
        raise HTTPException(404, '课程发布版本不存在')
    claimed = connection.scalar(text("""
        INSERT INTO zg.admin_course_confirmation (confirmation_id, auth_mode, admin_id, teacher_id, request_key,
                                                 course_id, version_id, evidence, fingerprint)
        VALUES (:confirmation_id,:auth_mode,:admin_id,:teacher_id,:idempotency_key,
                :course_id,:version_id,:evidence,:fingerprint)
        ON CONFLICT (auth_mode, admin_id, request_key) DO NOTHING RETURNING confirmation_id
    """), params)
    if claimed is None:
        original = connection.execute(text("""
            SELECT fingerprint, result FROM zg.admin_course_confirmation
            WHERE auth_mode=:auth_mode AND admin_id=:admin_id AND request_key=:idempotency_key
        """), params).one()
        return replay(original, params['fingerprint'])
    enrollments = {row.account_id: row for row in connection.execute(text("""
        SELECT account_id, admin_course_version_id, completed FROM zg.enrollment_data
        WHERE course_id=:course_id AND account_id=ANY(:account_ids) ORDER BY account_id FOR UPDATE
    """), params)}
    items = []
    for key in body.account_ids:
        row = enrollments.get(key)
        if row is None:
            outcome = 'not_enrolled'
        elif row.admin_course_version_id != body.version_id:
            outcome = 'version_mismatch'
        elif row.completed:
            outcome = 'already_completed'
        else:
            outcome = 'confirmed'
        items.append(ConfirmationItem(account_id=key, result=outcome))
    confirmed = [item.account_id for item in items if item.result == 'confirmed']
    if confirmed:
        connection.execute(text("""
            UPDATE zg.enrollment_data SET completed=true, finished_at=COALESCE(finished_at, clock_timestamp())
            WHERE course_id=:course_id AND account_id=ANY(:confirmed)
        """), {**params, 'confirmed': confirmed})
    result = ConfirmationResult(confirmation_id=claimed, items=items)
    connection.execute(text("""
        UPDATE zg.admin_course_confirmation SET result=CAST(:result AS jsonb) WHERE confirmation_id=:confirmation_id
    """), {**params, 'result': result.model_dump_json()})
    return result


def replay(original, fingerprint: str) -> ConfirmationResult:
    """返回同键同参的历史响应，并拒绝同键异参。"""
    if original.fingerprint != fingerprint:
        raise HTTPException(409, '幂等键已用于其他请求')
    return ConfirmationResult.model_validate(original.result)


@router.post('/course-confirmations', summary='教师批量确认课程完成', responses={
    403: {'description': '来源、写入权限或教师授课范围不符'}, 404: {'description': '课程版本不存在'},
    409: {'description': '课程归档或幂等键冲突'}, 503: {'description': '课程确认暂不可用'},
})
def confirm_course(request: Request, admin: Admin, body: Confirmation) -> ConfirmationResult:
    """使用教师的后台会话提交单个课程版本的批量确认。

    Args:
        request: 当前请求，包含来源及认证模式。
        admin: 已认证的后台管理员。
        body: 确认范围、依据与幂等键。

    Returns:
        批次流水标识及逐项结果。
    """
    check_origin(request)
    try:
        settings = request.app.state.settings
        config = settings if settings.production_strict else ConfirmationSettings()
        url = config.learning_course_confirmation_write_database_url
        if not config.learning_course_confirmation_write_enabled or url is None:
            raise HTTPException(503, '课程确认写入尚未启用')
        mode = settings.auth_mode
        teacher_id = config.learning_course_confirmation_teacher_map.get(mode, {}).get(admin.id)
        if not teacher_id or not teacher_id.strip():
            raise HTTPException(403, '后台账号未绑定教师档案')
        with learning_engine(url.get_secret_value()).begin() as connection:
            connection.execute(text('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE'))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            return confirm(connection, mode, admin.id, teacher_id, body)
    except (SQLAlchemyError, ValueError):
        raise HTTPException(503, '课程确认暂不可用') from None
