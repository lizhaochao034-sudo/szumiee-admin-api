"""共享课程目录、详情与创建。"""

from collections import defaultdict

from fastapi import APIRouter, HTTPException, Request
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.auth.dependencies import Admin, check_origin
from app.learning.dependencies import learning_connection, learning_engine
from app.core.learning_courses import CreatorMissing, insert_course
from app.learning.common import Limit, Offset, Page, page
from app.learning.course_schemas import Chapter, Course, CourseCreate, CourseCreated, CourseDetail, Material, Task
from app.learning.permissions import course_write_settings


router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)


COURSE_FIELDS = """
    c.course_id, c.name, c.description, c.status, c.updated_at,
    (SELECT count(*) FROM zg.chapter ch WHERE ch.course_id = c.course_id) AS chapter_count
"""
COURSES = f"SELECT {COURSE_FIELDS} FROM zg.course c"
COURSE_DETAIL = f"SELECT {COURSE_FIELDS}, c.level FROM zg.course c WHERE c.course_id = :id"


@router.get("/courses")
def list_courses(request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 30) -> Page[Course]:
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
        return page(connection, COURSES + " ORDER BY c.course_id", Course, offset, limit)


@router.post("/courses", status_code=201)
def create_course(body: CourseCreate, request: Request, admin: Admin) -> CourseCreated:
    """创建课程与章节，仅向配置了创建人映射的超级管理员开放。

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
    if admin.role != "super_admin":
        raise HTTPException(status_code=403, detail="无权创建共享课程")
    url = request.app.state.settings.learning_database_url
    try:
        creator_map = course_write_settings().learning_course_creator_map
        if url is None or not creator_map:
            raise HTTPException(status_code=503, detail="共享课程写入尚未配置")
        creator = creator_map.get(admin.id)
        if not creator:
            raise HTTPException(status_code=403, detail="当前管理员没有共享课程创建人映射")
        course_id, status, updated_at, chapters = insert_course(
            learning_engine(url.get_secret_value()), creator=creator,
            name=body.name, description=body.description, level=body.level, period=body.period,
            chapter_names=[chapter.name for chapter in body.chapters],
        )
    except CreatorMissing:
        raise HTTPException(status_code=503, detail="共享课程创建人映射无效") from None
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
def get_course(request: Request, admin: Admin, course_id: str) -> CourseDetail:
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
    params = {"id": course_id}
    with learning_connection(request, admin) as connection:
        course = connection.execute(text(COURSE_DETAIL), params).mappings().one_or_none()
        if course is None:
            raise HTTPException(status_code=404, detail="课程不存在")
        periods = connection.scalars(text("""
            SELECT cohort_id FROM zg.course_cohort WHERE course_id = :id ORDER BY pos, cohort_id
        """), params).all()
        chapters = connection.execute(text("""
            SELECT chapter_id, name, no FROM zg.chapter WHERE course_id = :id ORDER BY pos
        """), params).mappings().all()
        tasks = connection.execute(text("""
            SELECT chapter_id, task_id, name, no, description, estimated_minutes,
                   counts_toward_progress, requirement, xmin::text AS revision
            FROM zg.task WHERE course_id = :id ORDER BY chapter_id, pos
        """), params).mappings()
        # 任务按章节聚合，沿用查询给出的章内顺序。
        tasks_by_chapter: dict[str, list[Task]] = defaultdict(list)
        for row in tasks:
            tasks_by_chapter[row["chapter_id"]].append(Task.model_validate(row))
        materials = connection.execute(text("""
            SELECT name, oss_key, url FROM zg.course_material WHERE course_id = :id ORDER BY pos
        """), params).mappings()
        return CourseDetail(
            **course, periods=list(periods),
            chapters=[Chapter(**row, tasks=tasks_by_chapter[row["chapter_id"]]) for row in chapters],
            materials=[Material.model_validate(row) for row in materials],
        )
