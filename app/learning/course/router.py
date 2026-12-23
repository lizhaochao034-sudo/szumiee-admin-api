"""共享课程目录、详情与创建。"""

from fastapi import APIRouter, HTTPException, Request
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.http import AuthRoute, ReadError, protected_read_errors
from app.learning import PREFIX
from app.auth.dependencies import Admin, check_origin
from app.learning.dependencies import learning_connection, learning_engine
from app.learning.course.storage import (
    AVAILABILITY_STATUS, AVAILABILITY_TIMESTAMP, hasCourseAvailability, insert_course, CourseRequestConflict,
)
from app.learning.common import Limit, Offset, Page, page
from app.learning.course.schemas import Chapter, CourseCatalogEntry, CourseCreate, CourseCreated
from app.learning.course.drafts import COURSE_FIELDS, draft_detail, read_course, withCourseAvailability
from app.learning.version.schemas import CourseDraftDetail
from app.learning.permissions import canSaveStandaloneCourse


router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)


@router.get("/courses", responses=protected_read_errors())
def list_courses(request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 30) -> Page[CourseCatalogEntry]:
    """按课程编号分页读取课程摘要。

    \f
    GET /api/auth/learning/courses。

    为课程选择器等页面提供有序目录。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        offset: 跳过的目录记录数。
        limit: 本页最多返回的记录数。

    Returns:
        课程摘要及下一页偏移量。

    Raises:
        HTTPException: 角色未授权时返回 403，共享库不可用时返回 503。
    """
    with learning_connection(request, admin) as connection:
        has_versions = connection.scalar(text("SELECT to_regclass('zg.admin_course_version')")) is not None
        fields = COURSE_FIELDS
        if hasCourseAvailability(connection):
            fields = fields.replace("c.status, c.updated_at", f"{AVAILABILITY_STATUS} AS status, "
                                    f"{AVAILABILITY_TIMESTAMP} AS updated_at")
        if has_versions:
            fields += """, (SELECT MAX(version_number) FROM zg.admin_course_version v
                        WHERE v.course_id = c.course_id AND v.status = 'published') AS latest_version_number"""
        return page(connection, f"SELECT {fields} FROM zg.course c ORDER BY c.course_id",
                    CourseCatalogEntry, offset, limit)


@router.post("/courses", status_code=201, responses={
    401: {"model": ReadError, "description": "未登录或会话失效"},
    403: {"model": ReadError, "description": "来源、角色或建课开关不允许写入"},
    409: {"model": ReadError, "description": "课程数据冲突"},
    503: {"model": ReadError, "description": "课程创建或所需的正文写入未就绪"},
})
def create_course(body: CourseCreate, request: Request, admin: Admin) -> CourseCreated:
    """创建课程与章节，并记录已授权的管理员。

    \f
    POST /api/auth/learning/courses。

    将课程、开设期次和初始章节一并保存。

    Args:
        body: 课程名称、等级、期次及有序章节。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Returns:
        新课程的详情快照，新章节暂不包含任务。

    Raises:
        HTTPException: 来源、角色或创建人权限不符时返回 403，唯一性冲突时返回 409，配置无效或保存失败时返回 503。
    """
    check_origin(request)
    if not admin.business_admin:
        raise HTTPException(status_code=403, detail="无权创建共享课程")
    settings = request.app.state.settings
    if settings.learning_course_write_enabled is False:
        raise HTTPException(status_code=403, detail="共享课程写入未启用")
    url = settings.learning_write_url("course")
    try:
        if url is None:
            raise HTTPException(status_code=503, detail="共享课程写入尚未配置")
        # 独立编辑器先建空课再保存正文，已知后续写入不可用时不能留下空课。
        if body.require_course_version and not canSaveStandaloneCourse(request, admin):
            raise HTTPException(status_code=503, detail="课程正文写入未就绪，未创建课程")
        course_id, status, updated_at, chapters = insert_course(
            learning_engine(url.get_secret_value()), auth_mode=settings.auth_mode,
            admin_id=admin.id, admin_name=admin.name,
            name=body.name, description=body.description, level=body.level, period=body.period,
            chapter_names=[chapter.name for chapter in body.chapters], client_request_id=body.client_request_id,
        )
    except CourseRequestConflict:
        raise HTTPException(status_code=409, detail="该请求已创建课程，内容存在变化，请先核对课程库") from None
    except IntegrityError as error:
        if getattr(error.orig, "sqlstate", None) == "23505":
            raise HTTPException(status_code=409, detail="课程数据与已有记录冲突") from None
        raise HTTPException(status_code=503, detail="共享课程暂无法保存") from None
    except (SettingsError, ValueError, SQLAlchemyError):
        raise HTTPException(status_code=503, detail="共享课程暂无法保存") from None

    return CourseCreated(
        course_id=course_id, name=body.name, description=body.description, status=status,
        updated_at=updated_at, chapter_count=len(chapters),
        chapters=[Chapter(**chapter, tasks=[]) for chapter in chapters], materials=[],
        level=body.level, period=body.period, periods=[body.period],
    )


@router.get("/courses/{course_id:path}")
def get_course(request: Request, admin: Admin, course_id: str) -> CourseDraftDetail:
    """读取课程、章节、任务和资料，保留库内排序。

    \f
    GET /api/auth/learning/courses/{course_id}。

    从同一快照读取课程及其关联信息。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 课程业务编号，路由允许其中含斜杠。

    Returns:
        含期次、章节任务和资料的课程详情。

    Raises:
        HTTPException: 角色未授权时返回 403，课程不存在时返回 404，共享库不可用时返回 503。
    """
    with learning_connection(request, admin) as connection:
        return withCourseAvailability(connection, draft_detail(read_course(connection, course_id)))
