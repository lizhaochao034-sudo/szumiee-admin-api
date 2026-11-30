"""共享课程及路线接口。"""

from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime
from functools import lru_cache
from uuid import UUID
from typing import Annotated, Generic, Literal, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.api.auth import AuthRoute, Identity, check_origin, me
from app.core.database import ROLES, database_engine
from app.core.learning_courses import CourseWriteSettings, CreatorMissing, insert_course
from app.core.learning_tasks import write_task
from app.core.learning_routes import InvalidRouteCourses, RouteConflict, RouteMissing, write_route_draft

router = APIRouter(prefix="/api/auth/learning", tags=["learning"], route_class=AuthRoute)
Admin = Annotated[Identity, Depends(me)]
MAX_OFFSET = 1_000_000
Offset = Annotated[int, Query(ge=0, le=MAX_OFFSET)]
Limit = Annotated[int, Query(ge=1, le=100)]
T = TypeVar("T", bound=BaseModel)

COURSES = """
    SELECT c.course_id, c.name, c.description, c.status, c.updated_at,
           (SELECT count(*) FROM zg.chapter ch WHERE ch.course_id = c.course_id) AS chapter_count
    FROM zg.course c
"""
ROUTES = """
    SELECT r.route_id, r.name, r.description, r.period, r.status, r.updated_at,
           (SELECT count(*) FROM zg.route_course rc
            WHERE rc.route_id = r.route_id AND rc.period = r.period) AS course_count
    FROM zg.route r
"""


class Course(BaseModel):
    course_id: str
    name: str
    description: str | None
    status: str
    updated_at: datetime
    chapter_count: int


class Route(BaseModel):
    route_id: str
    name: str
    description: str | None
    period: str
    status: str
    updated_at: datetime
    course_count: int


class Page(BaseModel, Generic[T]):
    items: list[T]
    next_offset: int | None


class Task(BaseModel):
    revision: str
    task_id: str
    name: str
    no: str
    description: str | None
    estimated_minutes: int
    counts_toward_progress: bool


class Chapter(BaseModel):
    chapter_id: str
    name: str
    no: str
    tasks: list[Task]


class Material(BaseModel):
    name: str
    oss_key: str | None
    url: str | None


class CourseDetail(Course):
    level: str | None
    periods: list[str]
    chapters: list[Chapter]
    materials: list[Material]


def reject_invalid_text(value: str) -> str:
    """拒绝 PostgreSQL 文本不接受的字符。"""
    if "\x00" in value:
        raise ValueError("文本不能包含空字符")
    value.encode("utf-8")
    return value


Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(reject_invalid_text)
]
Description = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=2000), AfterValidator(reject_invalid_text)
]
Level = Literal["初阶", "中阶", "高阶"]
Period = Literal["2026-2027"]


class ChapterCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name


class CourseCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description | None = None
    level: Level
    period: Period
    chapters: list[ChapterCreate] = Field(default_factory=list, max_length=100)


class CourseCreated(CourseDetail):
    level: Level
    period: Period


class RouteCourse(BaseModel):
    course_id: str
    name: str
    pos: int


class RouteStage(BaseModel):
    stage_id: str
    level: str
    courses: list[RouteCourse]


class RouteDetail(Route):
    stages: list[RouteStage]


class RouteCourseWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    course_id: Annotated[str, StringConstraints(min_length=1, max_length=128), AfterValidator(reject_invalid_text)]
    prerequisite_id: None = None


class RouteStageWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    level: Level
    courses: list[RouteCourseWrite] = Field(default_factory=list, max_length=100)


class RouteDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description | None = None
    period: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64),
                      AfterValidator(reject_invalid_text)]
    stages: list[RouteStageWrite] = Field(default_factory=list, max_length=3)

    @model_validator(mode="after")
    def unique_stages_and_courses(self) -> "RouteDraft":
        levels = [stage.level for stage in self.stages]
        courses = [course.course_id for stage in self.stages for course in stage.courses]
        if len(set(levels)) != len(levels) or len(set(courses)) != len(courses):
            raise ValueError("路线阶段或课程重复")
        return self


class RouteDraftUpdate(RouteDraft):
    expected_updated_at: datetime


class LearningCapabilities(BaseModel):
    can_write_tasks: bool
    can_create_course: bool
    can_write_routes: bool


learning_engine = lru_cache(maxsize=1)(database_engine)
course_write_settings = lru_cache(maxsize=1)(CourseWriteSettings)


@contextmanager
def learning_connection(request: Request, admin: Identity):
    """打开独立的只读事务，保持详情的多次查询使用同一快照。"""
    if admin.role not in ROLES:
        raise HTTPException(status_code=403, detail="无权查看共享学习数据")
    url = request.app.state.settings.learning_database_url
    if url is None:
        raise HTTPException(status_code=503, detail="共享学习数据库尚未配置")
    try:
        with learning_engine(url.get_secret_value()).begin() as connection:
            connection.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            yield connection
    except (ValueError, SQLAlchemyError):
        raise HTTPException(status_code=503, detail="共享学习数据暂不可用") from None


def page(connection, query: str, model: type[T], offset: int, limit: int) -> Page[T]:
    """多取一条以判断是否还有下一页。"""
    rows = connection.execute(
        text(query + " LIMIT :fetch_count OFFSET :offset"),
        {"fetch_count": limit + 1, "offset": offset},
    ).mappings().all()
    next_offset = offset + limit
    return Page[model](
        items=[model.model_validate(row) for row in rows[:limit]],
        next_offset=next_offset if len(rows) > limit and next_offset <= MAX_OFFSET else None,
    )


@router.get("/capabilities")
def get_capabilities(request: Request, admin: Admin) -> LearningCapabilities:
    """返回当前管理员可见的写入入口。"""
    can_create_course = can_write_routes = False
    if admin.role == "super_admin" and request.app.state.settings.learning_database_url is not None:
        try:
            config = course_write_settings()
            can_create_course = bool(config.learning_course_creator_map.get(admin.id))
            can_write_routes = can_create_course and config.learning_route_write_enabled
        except (SettingsError, ValueError):
            pass
    return LearningCapabilities(
        can_create_course=can_create_course, can_write_routes=can_write_routes,
        can_write_tasks=admin.role == "super_admin" and request.app.state.settings.learning_task_write_enabled
        and request.app.state.settings.learning_database_url is not None,
    )


@router.get("/courses")
def list_courses(request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 30) -> Page[Course]:
    """按课程编号分页读取课程摘要。"""
    with learning_connection(request, admin) as connection:
        return page(connection, COURSES + " ORDER BY c.course_id", Course, offset, limit)


@router.post("/courses", status_code=201)
def create_course(body: CourseCreate, request: Request, admin: Admin) -> CourseCreated:
    """创建课程与章节，仅向配置了创建人映射的超级管理员开放。"""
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
    """读取课程、章节、任务和资料，保留库内排序。"""
    params = {"id": course_id}
    with learning_connection(request, admin) as connection:
        course = connection.execute(text(COURSES + " WHERE c.course_id = :id"), params).mappings().one_or_none()
        if course is None:
            raise HTTPException(status_code=404, detail="课程不存在")
        level = connection.scalar(text("SELECT level FROM zg.course WHERE course_id = :id"), params)
        periods = connection.scalars(text("""
            SELECT cohort_id FROM zg.course_cohort WHERE course_id = :id ORDER BY pos, cohort_id
        """), params).all()
        chapters = connection.execute(text("""
            SELECT chapter_id, name, no FROM zg.chapter WHERE course_id = :id ORDER BY pos
        """), params).mappings().all()
        tasks = connection.execute(text("""
            SELECT chapter_id, task_id, name, no, description, estimated_minutes, counts_toward_progress, xmin::text AS revision
            FROM zg.task WHERE course_id = :id ORDER BY chapter_id, pos
        """), params).mappings()
        tasks_by_chapter: dict[str, list[Task]] = defaultdict(list)
        for row in tasks:
            tasks_by_chapter[row["chapter_id"]].append(Task.model_validate(row))
        materials = connection.execute(text("""
            SELECT name, oss_key, url FROM zg.course_material WHERE course_id = :id ORDER BY pos
        """), params).mappings()
        return CourseDetail(
            **course, level=level, periods=list(periods),
            chapters=[Chapter(**row, tasks=tasks_by_chapter[row["chapter_id"]]) for row in chapters],
            materials=[Material.model_validate(row) for row in materials],
        )


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description = ""
    estimated_minutes: int = Field(gt=0, le=2147483647, multiple_of=30, strict=True)
    counts_toward_progress: bool = Field(strict=True)


class TaskCreate(TaskInput):
    task_id: UUID


class TaskDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: Annotated[str, StringConstraints(min_length=1, max_length=32)]


class TaskUpdate(TaskInput):
    expected_revision: Annotated[str, StringConstraints(min_length=1, max_length=32)]


TASK_PATH = "/courses/{course_id}/chapters/{chapter_id}/tasks"


def mutate_task(request, admin, course_id, chapter_id, task_id, body, operation):
    """校验同源会话与写入开关，再提交共享任务事务。"""
    check_origin(request)
    settings = request.app.state.settings
    if admin.role != "super_admin" or not settings.learning_task_write_enabled:
        raise HTTPException(403, "章节任务写入未开放或当前管理员无权操作")
    if settings.learning_database_url is None:
        raise HTTPException(503, "共享学习数据库尚未配置")
    try:
        with learning_engine(settings.learning_database_url.get_secret_value()).begin() as connection:
            connection.execute(text("SET LOCAL lock_timeout = '3s'"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            row = write_task(connection, course_id, chapter_id, task_id, body, operation)
            return None if row is None else Task.model_validate(row)
    except IntegrityError:
        raise HTTPException(409, "任务数据发生冲突，请重新读取") from None
    except SQLAlchemyError:
        raise HTTPException(503, "共享学习数据库暂时无法保存任务") from None


@router.post(TASK_PATH, status_code=201)
def create_chapter_task(body: TaskCreate, request: Request, admin: Admin, course_id: str, chapter_id: str) -> Task:
    """将任务追加到本章末尾。"""
    return mutate_task(request, admin, course_id, chapter_id, str(body.task_id), body, "create")


@router.put(TASK_PATH + "/{task_id}")
def update_chapter_task(body: TaskUpdate, request: Request, admin: Admin, course_id: str, chapter_id: str, task_id: str) -> Task:
    """以读取时取得的版本号更新任务。"""
    return mutate_task(request, admin, course_id, chapter_id, task_id, body, "update")


@router.delete(TASK_PATH + "/{task_id}", status_code=204)
def delete_chapter_task(body: TaskDelete, request: Request, admin: Admin, course_id: str, chapter_id: str, task_id: str) -> Response:
    """删除未被引用的任务。"""
    mutate_task(request, admin, course_id, chapter_id, task_id, body, "delete")
    return Response(status_code=204)


@router.get("/routes")
def list_routes(request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 30) -> Page[Route]:
    """按路线编号分页，并保留路线期次。"""
    with learning_connection(request, admin) as connection:
        return page(connection, ROUTES + " ORDER BY r.route_id", Route, offset, limit)


def read_route(connection: Connection, route_id: str) -> RouteDetail:
    """读取路线详情，供读写接口共用。"""
    route = connection.execute(
        text(ROUTES + " WHERE r.route_id = :id"), {"id": route_id},
    ).mappings().one_or_none()
    if route is None:
        raise HTTPException(status_code=404, detail="路线不存在")
    params = {"id": route_id, "period": route["period"]}
    migrated = connection.scalar(text("SELECT to_regclass('zg.route_stage') IS NOT NULL"))
    if not migrated:
        level = connection.scalar(text("SELECT level FROM zg.route WHERE route_id = :id"), params)
        courses = connection.execute(text("""
            SELECT c.course_id, c.name, row_number() OVER (ORDER BY rc.pos) AS pos
            FROM zg.route_course rc JOIN zg.course c ON c.course_id = rc.course_id
            WHERE rc.route_id = :id AND rc.period = :period ORDER BY rc.pos
        """), params).mappings()
        # 保留旧库的实际等级，未知值在正式迁移预检中处理。
        return RouteDetail(**route, stages=[RouteStage(stage_id="legacy", level=level,
            courses=[RouteCourse.model_validate(row) for row in courses])])
    rows = connection.execute(text("""
        SELECT s.stage_id, s.level, c.course_id, c.name, rc.stage_pos AS pos
        FROM zg.route_stage s
        LEFT JOIN zg.route_course rc USING (route_id, period, stage_id)
        LEFT JOIN zg.course c ON c.course_id = rc.course_id
        WHERE s.route_id = :id AND s.period = :period
        ORDER BY CASE s.level WHEN '初阶' THEN 1 WHEN '中阶' THEN 2 WHEN '高阶' THEN 3 END, rc.stage_pos
    """), params).mappings()
    stages: dict[str, RouteStage] = {}
    for row in rows:
        stage_id = row["stage_id"]
        if stage_id not in stages:
            stages[stage_id] = RouteStage(stage_id=stage_id, level=row["level"], courses=[])
        if row["course_id"] is not None:
            stages[stage_id].courses.append(RouteCourse.model_validate(row))
    return RouteDetail(**route, stages=list(stages.values()))


def save_route_draft(request: Request, admin: Identity, body: RouteDraft, route_id: str | None = None) -> RouteDetail:
    """验证草稿写权限，并在提交前读取新快照。"""
    check_origin(request)
    if admin.role != "super_admin":
        raise HTTPException(status_code=403, detail="无权保存共享路线")
    url = request.app.state.settings.learning_database_url
    try:
        config = course_write_settings()
        if not config.learning_route_write_enabled:
            raise HTTPException(status_code=403, detail="共享路线草稿写入未启用")
        if url is None or not config.learning_course_creator_map:
            raise HTTPException(status_code=503, detail="共享路线写入尚未配置")
        creator = config.learning_course_creator_map.get(admin.id)
        if not creator:
            raise HTTPException(status_code=403, detail="当前管理员没有共享学习数据创建人映射")
        with learning_engine(url.get_secret_value()).begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            if not connection.scalar(text("SELECT to_regclass('zg.route_stage') IS NOT NULL")):
                raise HTTPException(status_code=503, detail="共享路线阶段尚未迁移")
            saved_id = write_route_draft(
                connection, creator=creator, name=body.name, description=body.description, period=body.period,
                stages=[(stage.level, [course.course_id for course in stage.courses]) for stage in body.stages],
                route_id=route_id,
                expected_updated_at=body.expected_updated_at if isinstance(body, RouteDraftUpdate) else None,
            )
            return read_route(connection, saved_id)
    except CreatorMissing:
        raise HTTPException(status_code=503, detail="共享学习数据创建人映射无效") from None
    except RouteMissing:
        raise HTTPException(status_code=404, detail="路线不存在") from None
    except RouteConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    except InvalidRouteCourses as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except IntegrityError as error:
        if getattr(error.orig, "sqlstate", None) in {"23503", "23505"}:
            raise HTTPException(status_code=409, detail="路线数据与已有记录冲突") from None
        raise HTTPException(status_code=503, detail="共享路线暂无法保存") from None
    except (SettingsError, ValueError, SQLAlchemyError):
        raise HTTPException(status_code=503, detail="共享路线暂无法保存") from None


@router.post("/routes", status_code=201)
def create_route(body: RouteDraft, request: Request, admin: Admin) -> RouteDetail:
    """创建共享路线草稿。"""
    return save_route_draft(request, admin, body)


@router.put("/routes/{route_id:path}/draft")
def update_route_draft(body: RouteDraftUpdate, request: Request, admin: Admin, route_id: str) -> RouteDetail:
    """保存已有共享路线草稿。"""
    return save_route_draft(request, admin, body, route_id)


@router.get("/routes/{route_id:path}")
def get_route(request: Request, admin: Admin, route_id: str) -> RouteDetail:
    """按等级顺序读取阶段及各阶段课程。"""
    with learning_connection(request, admin) as connection:
        return read_route(connection, route_id)
