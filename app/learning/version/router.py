"""保存课程草稿，发布并读取独立的不可变课程版本。"""

from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.learning.task.storage import lock_course_draft
from app.learning import PREFIX
from app.learning.common import Limit, MAX_OFFSET, Offset, Page
from app.learning.course.drafts import (
    appendCourseMaterial, copy_draft, draft_detail, expect_draft, read_course, save_draft, withCourseAvailability,
)
from app.learning.permissions import courseVersionWriteUrl
from app.learning.course.storage import AVAILABILITY_STATUS, AVAILABILITY_TIMESTAMP, hasCourseAvailability
from app.learning.version.schemas import (
    BusinessId, CourseAvailabilityResult, CourseAvailabilityUpdate, CourseDraftDetail, CourseDraftUpdate,
    CourseMaterialAppend, CourseVersionCreate, CourseVersionDetail, CourseVersionSummary,
)
from app.learning.dependencies import initializeRouteCourseWrite, learning_connection, learning_engine

router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权操作"},
                              404: {"description": "课程或版本不存在"}, 503: {"description": "课程版本暂不可用"}})
COURSE = "/courses/{course_id:path}"
VERSIONS = COURSE + "/versions"
CONFLICT = {409: {"description": "草稿版本过期、已发布或数据冲突"}}
VERSION_COLUMNS = "course_id, version_id, version_number, draft_revision, name, status, published_at, release_notes"


@contextmanager
def _write(request: Request, admin: Admin, course_id: str) -> Iterator[Connection]:
    """锁定课程并在统一事务内执行写入。

    Args:
        request: 用于同源校验的请求。
        admin: 当前会话管理员。
        course_id: 与逐任务接口共用写锁的课程 ID。

    Yields:
        已授权且持有课程写锁的连接。

    Raises:
        HTTPException: 权限不足、所需配置缺失、数据冲突或数据库异常。
    """
    check_origin(request)
    if not admin.business_admin:
        raise HTTPException(403, "无权编辑或发布课程")
    try:
        url = courseVersionWriteUrl(request)
        if url is None:
            raise HTTPException(503, "课程草稿和版本写入尚未启用")
        with learning_engine(url.get_secret_value()).begin() as connection:
            initializeRouteCourseWrite(connection)
            connection.execute(text("SET LOCAL row_security = off"))
            lock_course_draft(connection, course_id)
            yield connection
    except IntegrityError as error:
        if getattr(getattr(error.orig, "diag", None), "constraint_name", None) == "task_estimated_minutes_check":
            raise HTTPException(422, "当前数据库要求任务时长为正的 30 分钟倍数，请检查预计用时") from None
        raise HTTPException(409, "课程数据或发布版本已存在或被引用，请重新读取") from None
    except (SettingsError, ValueError, SQLAlchemyError):
        raise HTTPException(503, "课程草稿和版本暂无法保存") from None


@router.post(COURSE + "/copy", status_code=201, responses=CONFLICT)
def copy_course(request: Request, admin: Admin, course_id: BusinessId) -> CourseDraftDetail:
    """复制当前课程正文、期次和资料引用，生成无历史、无报名的独立草稿。"""
    with _write(request, admin, course_id) as connection:
        return copy_draft(
            connection, course_id, auth_mode=request.app.state.settings.auth_mode,
            admin_id=admin.id, admin_name=admin.name,
        )


@router.put(COURSE + "/draft", responses=CONFLICT)
def update_course_draft(
    request: Request, admin: Admin, course_id: BusinessId, body: CourseDraftUpdate,
) -> CourseDraftDetail:
    """按预期草稿版本一次保存课程、章节、任务和资料引用。"""
    with _write(request, admin, course_id) as connection:
        return withCourseAvailability(connection, save_draft(connection, course_id, body))


@router.post(COURSE + "/draft/materials", responses=CONFLICT)
def addCourseDraftMaterial(
    request: Request, admin: Admin, course_id: BusinessId, body: CourseMaterialAppend,
) -> CourseDraftDetail:
    """仅向课程草稿追加固定内容版本。"""
    with _write(request, admin, course_id) as connection:
        return withCourseAvailability(connection, appendCourseMaterial(connection, course_id, body))


@router.patch(COURSE + "/availability", responses={409: {"description": "课程已更新，请刷新后重新确认"}})
def setCourseAvailability(
    request: Request, admin: Admin, course_id: BusinessId, body: CourseAvailabilityUpdate,
) -> CourseAvailabilityResult:
    """停用或恢复课程，保留原业务状态、草稿和已发布快照。"""
    with _write(request, admin, course_id) as connection:
        if not hasCourseAvailability(connection):
            raise HTTPException(503, "课程停用存储尚未迁移")
        params = {"id": course_id, "disabled": body.disabled}
        fields = f"c.course_id, {AVAILABILITY_STATUS} AS status, {AVAILABILITY_TIMESTAMP} AS updated_at"
        current = connection.execute(text(f"""
            SELECT {fields}, c.admin_availability_disabled FROM zg.course c WHERE c.course_id = :id FOR UPDATE
        """), params).mappings().one_or_none()
        if current is None:
            raise HTTPException(404, "课程不存在")
        if current['updated_at'] != body.expected_updated_at:
            raise HTTPException(409, "课程已更新，请刷新后重新确认")
        if current['admin_availability_disabled'] == body.disabled:
            return CourseAvailabilityResult.model_validate(current)
        saved = connection.execute(text(f"""
            UPDATE zg.course c SET admin_availability_disabled = :disabled,
                admin_availability_changed_at = GREATEST(clock_timestamp(), {AVAILABILITY_TIMESTAMP}
                    + interval '1 microsecond')
            WHERE c.course_id = :id RETURNING {fields}
        """), params).mappings().one()
        return CourseAvailabilityResult.model_validate(saved)


@router.get(VERSIONS)
def list_course_versions(request: Request, admin: Admin, course_id: BusinessId,
                         offset: Offset = 0, limit: Limit = 30) -> Page[CourseVersionSummary]:
    """按版本号倒序分页列出当前课程的已发布版本。"""
    with learning_connection(request, admin) as connection:
        if connection.scalar(text("SELECT 1 FROM zg.course WHERE course_id = :course"), {"course": course_id}) is None:
            raise HTTPException(404, "课程不存在")
        rows = connection.execute(text(f"""
            SELECT {VERSION_COLUMNS} FROM zg.admin_course_version
            WHERE course_id = :course ORDER BY version_number DESC LIMIT :count OFFSET :offset
        """), {"course": course_id, "count": limit + 1, "offset": offset}).mappings().all()
    return Page[CourseVersionSummary](
        items=[CourseVersionSummary.model_validate(row) for row in rows[:limit]],
        next_offset=offset + limit if len(rows) > limit and offset + limit <= MAX_OFFSET else None,
    )


@router.post(VERSIONS, status_code=201, responses=CONFLICT)
def publish_course_version(request: Request, admin: Admin, course_id: BusinessId,
                           body: CourseVersionCreate) -> CourseVersionSummary:
    """发布预期草稿的快照，并为当前课程分配递增版本号。"""
    with _write(request, admin, course_id) as connection:
        draft = expect_draft(connection, course_id, body.expected_revision)
        if withCourseAvailability(connection, draft).status == "disabled":
            raise HTTPException(409, "课程已停用，恢复后方可发布")
        if draft.status == "draft":
            connection.execute(text("""
                UPDATE zg.course SET status = 'active', updated_at = clock_timestamp() WHERE course_id = :course
            """), {"course": course_id})
            draft = draft_detail(read_course(connection, course_id))
        row = connection.execute(text(f"""
            INSERT INTO zg.admin_course_version
                (course_id, version_id, version_number, draft_revision, name, snapshot, release_notes, published_by)
            SELECT :course, :version, COALESCE(MAX(version_number), 0) + 1, :revision, :name,
                CAST(:snapshot AS jsonb), :notes, :actor
            FROM zg.admin_course_version WHERE course_id = :course
            RETURNING {VERSION_COLUMNS}
        """), {"course": course_id, "version": uuid4(), "revision": draft.draft_revision, "name": draft.name,
               "snapshot": draft.model_dump_json(exclude={"draft_revision"}), "notes": body.release_notes,
               "actor": admin.id}).mappings().one()
        return CourseVersionSummary.model_validate(row)


@router.get(VERSIONS + "/{version_id}")
def get_course_version(request: Request, admin: Admin, course_id: BusinessId, version_id: UUID) -> CourseVersionDetail:
    """读取指定课程的发布正文及资料引用。"""
    with learning_connection(request, admin) as connection:
        row = connection.execute(text(f"""
            SELECT {VERSION_COLUMNS}, snapshot FROM zg.admin_course_version
            WHERE course_id = :course AND version_id = :version
        """), {"course": course_id, "version": version_id}).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, "课程版本不存在")
        return CourseVersionDetail.model_validate(row)
