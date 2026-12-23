"""共享学习路线的学员分发和发布快照。"""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from hashlib import sha256
import json
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.http import AuthRoute, protected_read_errors
from app.learning import PREFIX
from app.members.affiliation import CAMP_DEPARTMENTS, DEPARTMENT, IDENTITIES
from app.learning.course.storage import readCourseStatuses
from app.auth.dependencies import Admin, check_origin
from app.learning.dependencies import initializeRouteCourseWrite, learning_connection, learning_engine
from app.learning.diagnostics import logDatabaseUnavailable
from app.learning.permissions import learning_capabilities
from app.learning.route.repository import published_course_versions, read_route

router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)
StudentId = Annotated[str, StringConstraints(min_length=1, max_length=200)]


class Student(BaseModel):
    """返回分发候选学员、培养端绑定状态及当前路线归属。"""

    student_id: str
    account: str
    name: str
    linked: bool
    route_id: str | None
    route_name: str | None
    school: str | None = None
    grade: str | None = None
    department: str | None = None
    identities: list[str] = Field(default_factory=list)
    camp_departments: list[str] = Field(default_factory=list)


class StudentSearch(BaseModel):
    """返回与本次筛选条件匹配的分发候选学员。"""

    students: list[Student]
    next_offset: int | None = None


class Distribution(StudentSearch):
    """返回当前路线名单、名单版本及最近一次发布的时间信息。"""

    revision: str
    published_at: datetime | None
    published_updated_at: datetime | None


RosterRevision = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class RecipientsUpdate(BaseModel):
    """提交目标名单、涉及学员的预期归属和预期名单版本。"""

    model_config = ConfigDict(extra="forbid")
    student_ids: list[StudentId] = Field(max_length=500)
    expected_assignments: dict[StudentId, StudentId | None] = Field(max_length=500)
    expected_revision: RosterRevision


class PublishRequest(BaseModel):
    """通过预期草稿修改时间和名单版本检测并发变更。"""

    model_config = ConfigDict(extra="forbid")
    expected_updated_at: datetime
    expected_revision: RosterRevision


STUDENT_COLUMNS = f"""
    SELECT a.account_id AS student_id, a.username AS account, a.name,
           i.service_account_id IS NOT NULL AS linked, a.route_id, assigned.name AS route_name,
           COALESCE(NULLIF(m.school, ''), NULLIF(to_jsonb(a.personal)->>'school', '')) AS school,
           NULLIF(to_jsonb(a.personal)->>'grade', '') AS grade,
           {DEPARTMENT} AS department, {IDENTITIES} AS identities,
           {CAMP_DEPARTMENTS} AS camp_departments
    FROM zg.account a
    LEFT JOIN zg.learning_student_identity i ON i.student_id = a.account_id
    LEFT JOIN zg.route assigned ON assigned.route_id = a.route_id
    LEFT JOIN zg.member_identity m ON m.account_id = a.account_id
"""


@contextmanager
def distribution_write(request: Request, admin: Admin) -> Iterator[Connection]:
    """检查来源和分发写权限，为整个操作开启共享库写事务。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Yields:
        设置了锁超时与语句超时的连接。

    Raises:
        HTTPException: 来源或权限校验失败时返回 403，数据库事务失败时返回 503。
    """
    check_origin(request)
    if not learning_capabilities(request, admin).can_write_routes:
        raise HTTPException(403, "当前管理员无权分发或发布共享路线")
    url = request.app.state.settings.learning_write_url("route")
    if url is None:
        raise HTTPException(503, "共享路线写入尚未配置")
    started = monotonic()
    try:
        with learning_engine(url.get_secret_value()).begin() as connection:
            initializeRouteCourseWrite(connection)
            yield connection
    except SQLAlchemyError as error:
        logDatabaseUnavailable(request, "distribution.write", started, error)
        raise HTTPException(503, "共享路线分发暂不可用") from None


def route_for_update(connection: Connection, route_id: str):
    """锁定单条草稿路线，使草稿保存、分发和发布依次执行。

    Args:
        connection: 调用方的共享库写事务连接。
        route_id: 路线业务编号。

    Returns:
        包含当前状态和更新时间的锁定记录。

    Raises:
        HTTPException: 路线不存在时返回 404，状态不是草稿时返回 409。
        SQLAlchemyError: 查询或取锁失败。
    """
    route = connection.execute(text("""
        SELECT status, updated_at FROM zg.route WHERE route_id = :id FOR UPDATE
    """), {"id": route_id}).one_or_none()
    if route is None:
        raise HTTPException(404, "路线不存在")
    if route.status != "draft":
        raise HTTPException(409, "该路线状态不支持分发或发布")
    return route


def read_distribution(connection: Connection, route_id: str) -> Distribution:
    """从当前事务读取路线名单、名单版本和最近发布信息。

    Args:
        connection: 调用方的共享库事务连接。
        route_id: 路线业务编号。

    Returns:
        学员按编号排序。未曾发布时两个发布时间字段为空。

    Raises:
        HTTPException: 路线不存在时返回 404。
        SQLAlchemyError: 查询失败。
    """
    params = {"id": route_id}
    if connection.scalar(text("SELECT route_id FROM zg.route WHERE route_id = :id"), params) is None:
        raise HTTPException(404, "路线不存在")
    rows = connection.execute(text(STUDENT_COLUMNS + """
        WHERE EXISTS (
            SELECT 1 FROM zg.account_term member_term WHERE member_term.account_id = a.account_id
        ) AND a.route_id = :id ORDER BY a.account_id
    """), params).mappings().all()
    release = connection.execute(text("""
        SELECT published_at, published_updated_at FROM zg.learning_route_release WHERE route_id = :id
    """), params).one_or_none()
    # 版本只依赖有序学生编号，姓名或账号显示信息的变化不使名单失效。
    revision = sha256(json.dumps([row["student_id"] for row in rows]).encode()).hexdigest()
    return Distribution(
        students=[Student.model_validate(row) for row in rows], revision=revision,
        published_at=release.published_at if release else None,
        published_updated_at=release.published_updated_at if release else None,
    )


def lock_student_assignments(connection: Connection, ids: set[str]) -> dict[str, str | None]:
    """按固定账号顺序锁定参与分发的学生行。

    Args:
        connection: 用于加行锁的共享库写事务连接。
        ids: 当前成员与候选学生的编号集合。

    Returns:
        学生编号到当前归属路线的映射。缺失或非学生账号不出现在映射中。

    Raises:
        SQLAlchemyError: 查询或取锁失败。
    """
    return dict(connection.execute(text("""
        SELECT account_id, route_id FROM zg.account
        WHERE EXISTS (
            SELECT 1 FROM zg.account_term member_term WHERE member_term.account_id = zg.account.account_id
        ) AND account_id = ANY(CAST(:ids AS text[]))
        ORDER BY account_id FOR NO KEY UPDATE
    """), {"ids": sorted(ids)}).tuples().all())


def write_student_assignments(
    connection: Connection, route_id: str, added: set[str], removed: set[str],
) -> None:
    """在持有账号行锁的事务内写入学员归属并回读校验。

    Args:
        connection: 已锁定本次涉及账号的共享库写事务连接。
        route_id: 接收新增学员的路线编号。
        added: 加入路线的学员编号。
        removed: 清除路线归属的学员编号。

    Raises:
        HTTPException: 账号结构无法识别或回读归属不符时返回 503。
        SQLAlchemyError: 查询或写入失败。
    """
    # 仅识别旧式可写列和共享库已知的 stored 投影，避免对其他生成表达式猜测写入位置。
    column = connection.scalar(text("""
        SELECT CASE
            WHEN route.attgenerated = '' AND route.attidentity = '' THEN 'route_id'
            WHEN route.attgenerated = 's'
                 AND pg_catalog.pg_get_expr(def.adbin, def.adrelid) = '(learning).route_id'
                 AND learning_type.oid = pg_catalog.to_regtype('zg.acct_learning')
                 AND learning_relation.relkind = 'c'
                 AND courses.atttypid = pg_catalog.to_regtype('zg.acct_learning_course[]')
                 AND learning.attgenerated = ''
                 AND member.atttypid = 'pg_catalog.text'::pg_catalog.regtype
                THEN 'learning.route_id'
            END
        FROM pg_catalog.pg_class account
        JOIN pg_catalog.pg_attribute route ON route.attrelid = account.oid
            AND route.attname = 'route_id' AND route.attnum > 0 AND NOT route.attisdropped
        LEFT JOIN pg_catalog.pg_attrdef def ON def.adrelid = route.attrelid AND def.adnum = route.attnum
        LEFT JOIN pg_catalog.pg_attribute learning ON learning.attrelid = account.oid
            AND learning.attname = 'learning' AND learning.attnum > 0 AND NOT learning.attisdropped
        LEFT JOIN pg_catalog.pg_type learning_type ON learning_type.oid = learning.atttypid
        LEFT JOIN pg_catalog.pg_class learning_relation ON learning_relation.oid = learning_type.typrelid
        LEFT JOIN pg_catalog.pg_attribute courses ON courses.attrelid = learning_type.typrelid
            AND courses.attname = 'courses' AND courses.attnum > 0 AND NOT courses.attisdropped
        LEFT JOIN pg_catalog.pg_attribute member ON member.attrelid = learning_type.typrelid
            AND member.attname = 'route_id' AND member.attnum > 0 AND NOT member.attisdropped
        WHERE account.oid = pg_catalog.to_regclass('zg.account') AND account.relkind = 'r'
          AND route.atttypid = 'pg_catalog.text'::pg_catalog.regtype
    """))
    if column not in {"route_id", "learning.route_id"}:
        raise HTTPException(503, "共享路线分发暂不可用")

    changed = added | removed
    # 列名只取上述两个固定值。复合字段赋值保留其他成员，随后由共享库触发器校验并刷新派生数据。
    connection.execute(text(f"""
        UPDATE zg.account
        SET {column} = CASE WHEN account_id = ANY(CAST(:added AS text[])) THEN :id ELSE NULL END
        WHERE account_id = ANY(CAST(:changed AS text[]))
    """), {"id": route_id, "added": sorted(added), "changed": sorted(changed)})
    # 单独回读以涵盖触发器执行后的值，任何不一致都回滚整个名单变更。
    actual = dict(connection.execute(text("""
        SELECT account_id, route_id FROM zg.account
        WHERE EXISTS (
            SELECT 1 FROM zg.account_term member_term WHERE member_term.account_id = zg.account.account_id
        ) AND account_id = ANY(CAST(:changed AS text[]))
    """), {"changed": sorted(changed)}).tuples().all())
    if actual != {student_id: route_id if student_id in added else None for student_id in changed}:
        raise HTTPException(503, "共享路线分发暂不可用")

@router.get("/students", responses=protected_read_errors())
def search_students(
    request: Request, admin: Admin,
    q: Annotated[str, Query(max_length=128)] = "",
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 100,
) -> StudentSearch:
    """按账号或姓名查找共享学习库中的学员。

    \f
    GET /api/auth/learning/students。

    搜索可分发的学生账号，空关键词时返回默认候选。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        q: 可匹配账号或姓名的关键词，忽略首尾空白和大小写。

    Returns:
        按账号及成员编号排序的分页候选记录。

    Raises:
        HTTPException: 无路线写权限时返回 403，关键词含空字符时返回 422，数据库不可用时返回 503。
    """
    if not learning_capabilities(request, admin).can_write_routes:
        raise HTTPException(403, "当前管理员无权搜索学员账号")
    q = q.strip()
    if "\x00" in q:
        raise HTTPException(422, "搜索内容不能包含空字符")
    with learning_connection(request, admin) as connection:
        rows = connection.execute(text(STUDENT_COLUMNS + """
            WHERE EXISTS (
                SELECT 1 FROM zg.account_term member_term WHERE member_term.account_id = a.account_id
            )
              AND (strpos(lower(a.username), lower(:q)) > 0 OR strpos(lower(a.name), lower(:q)) > 0)
            ORDER BY a.username, a.account_id LIMIT :fetch OFFSET :offset
        """ if q else STUDENT_COLUMNS + """
            WHERE EXISTS (
                SELECT 1 FROM zg.account_term member_term WHERE member_term.account_id = a.account_id
            ) ORDER BY a.username, a.account_id LIMIT :fetch OFFSET :offset
        """), {"q": q, "fetch": limit + 1, "offset": offset} if q else {
            "fetch": limit + 1, "offset": offset,
        }).mappings().all()
        next_offset = offset + limit if len(rows) > limit and offset + limit <= 100_000 else None
        return StudentSearch(
            students=[Student.model_validate(row) for row in rows[:limit]],
            next_offset=next_offset,
        )


@router.get("/routes/{route_id}/recipients")
def list_recipients(route_id: str, request: Request, admin: Admin) -> Distribution:
    """显示当前成员路线名单及发布状态。

    \f
    GET /api/auth/learning/routes/{route_id}/recipients。

    读取分发编辑器使用的名单快照。

    Args:
        route_id: 路线业务编号。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Returns:
        当前学生列表、名单修订值及最近发布信息。

    Raises:
        HTTPException: 角色未授权时返回 403，路线不存在时返回 404，共享库不可用时返回 503。
    """
    with learning_connection(request, admin) as connection:
        return read_distribution(connection, route_id)


@router.put("/routes/{route_id}/recipients")
def update_recipients(route_id: str, body: RecipientsUpdate, request: Request, admin: Admin) -> Distribution:
    """保存范围变更，对已发布内容即时更新可见名单。

    \f
    PUT /api/auth/learning/routes/{route_id}/recipients。

    根据名单和学生归属的预期值保存分发范围。

    Args:
        route_id: 路线业务编号。
        body: 最终名单、每位新增学生的原归属和上次读取的名单版本。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Returns:
        写入后回读的名单与发布信息，名单未变化时返回当前快照。

    Raises:
        HTTPException: 无写权限时返回 403，路线不存在时返回 404，状态、版本或改派规则冲突时返回 409，请求字段无效时返回 422，数据库不可用时返回 503。
    """
    if any("\x00" in value for value in [*body.student_ids, *body.expected_assignments,
                                       *(route for route in body.expected_assignments.values() if route is not None)]):
        raise HTTPException(422, "学员或路线编号不能包含空字符")
    selected = set(body.student_ids)
    with distribution_write(request, admin) as connection:
        route_for_update(connection, route_id)
        current = read_distribution(connection, route_id)
        previous = {student.student_id for student in current.students}
        if current.revision != body.expected_revision:
            raise HTTPException(409, "适用学员已更新，请重新打开名单")
        added = selected - previous
        removed = previous - selected
        if body.expected_assignments.keys() != added:
            raise HTTPException(422, "请确认每位新增学员的当前分配后再保存")
        # 取学生行锁后复查归属，覆盖其他路线并发改派造成的变化。
        observed = previous | added
        assignments = lock_student_assignments(connection, observed)
        if assignments.keys() != observed:
            raise HTTPException(409, "学员身份已变化，请重新读取名单")
        if (any(assignments[student_id] != route_id for student_id in previous)
                or any(assignments[student_id] != body.expected_assignments[student_id] for student_id in added)):
            raise HTTPException(409, "学员当前路线已变化，请重新读取并确认")
        if current.published_at is None and any(assignments[student_id] is not None for student_id in added):
            raise HTTPException(409, "只能将已分配的学员改派到已发布路线")

        if not (added or removed):
            return current
        write_student_assignments(connection, route_id, added, removed)
        return read_distribution(connection, route_id)


@router.post("/routes/{route_id}/publish")
def publish_route(route_id: str, body: PublishRequest, request: Request, admin: Admin) -> Distribution:
    """发布保存后的路线内容，并保留原草稿的编辑入口。

    \f
    POST /api/auth/learning/routes/{route_id}/publish。

    核对编辑版本和名单后，将当前草稿内容写入发布快照。

    Args:
        route_id: 路线业务编号。
        body: 客户端核对过的草稿修改时间及名单版本。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Returns:
        当前分发名单和最新发布信息。

    Raises:
        HTTPException: 无写权限时返回 403，路线不存在时返回 404，状态或版本冲突时返回 409，无课程时返回 422，数据库或阶段结构不可用时返回 503。
    """
    with distribution_write(request, admin) as connection:
        current = route_for_update(connection, route_id)
        if current.updated_at != body.expected_updated_at:
            raise HTTPException(409, "路线已更新，请刷新后重新发布")
        if not connection.scalar(text("SELECT to_regclass('zg.route_stage') IS NOT NULL")):
            raise HTTPException(503, "共享路线阶段尚未迁移")
        distribution = read_distribution(connection, route_id)
        if distribution.revision != body.expected_revision:
            raise HTTPException(409, "适用学员已更新，请核对名单后重新发布")
        ids = {student.student_id for student in distribution.students}
        assignments = lock_student_assignments(connection, ids)
        if assignments.keys() != ids or any(assigned != route_id for assigned in assignments.values()):
            raise HTTPException(409, "适用学员已更新，请核对名单后重新发布")
        route = read_route(connection, route_id)
        if not any(stage.courses for stage in route.stages):
            raise HTTPException(422, "请至少安排一门课程后发布")
        course_ids = [course.course_id for stage in route.stages for course in stage.courses]
        if "disabled" in readCourseStatuses(connection, course_ids).values():
            raise HTTPException(409, "路线含已停用课程，请移除或恢复后重新发布")
        versions = published_course_versions(connection, course_ids)
        # 版本名称与版本编号一同固化，后续课程发布不改写本次路线快照。
        snapshot = {
            "name": route.name,
            "description": route.description or "",
            "stages": [{"name": stage.level, "courses": [
                {"course_id": course.course_id, "name": course.name} | (
                    {"course_version_id": str(course.course_version_id)} if course.course_version_id
                    else versions.get(course.course_id, {})
                )
                for course in stage.courses
            ]} for stage in route.stages],
        }
        connection.execute(text("""
            INSERT INTO zg.learning_route_release (route_id, snapshot, published_updated_at)
            VALUES (:id, CAST(:snapshot AS jsonb), :updated_at)
            ON CONFLICT (route_id) DO UPDATE SET snapshot = excluded.snapshot,
                published_at = excluded.published_at, published_updated_at = excluded.published_updated_at
        """), {"id": route_id, "snapshot": json.dumps(snapshot, ensure_ascii=False), "updated_at": current.updated_at})
        return read_distribution(connection, route_id)
