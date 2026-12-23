"""在共享只读快照上汇总管理员学习名单与明细。"""

import json
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.engine import Connection, RowMapping

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute, protected_read_errors
from app.learning import PREFIX
from app.learning.progress import Badge, Counts
from app.members.affiliation import CAMP_DEPARTMENTS, DEPARTMENT, IDENTITIES
from app.learning.common import Limit, MAX_OFFSET, Offset, reject_invalid_text
from app.learning.dependencies import learning_connection

router = APIRouter(prefix=PREFIX + "/progress", tags=["learning"], route_class=AuthRoute)


class StudentRow(BaseModel):
    id: str
    name: str
    account: str
    training: Literal["active", "withdrawn"] | None
    school: str | None
    grade: str | None
    department: str | None
    identities: list[str] = Field(default_factory=list)
    camp_departments: list[str] = Field(default_factory=list)
    route: str | None
    routeId: str | None
    routePublished: bool | None
    avatarUrl: str | None
    engineerLevel: str | None
    stage: str | None = None
    currentCourse: str | None = None
    currentCourseId: str | None = None
    tutor: str | None = None
    percent: int | None = None


class ProgressTask(BaseModel):
    id: str
    name: str
    done: bool | None
    requirement: Literal["required", "optional"] | None
    counts: bool


class ProgressChapter(BaseModel):
    id: str
    name: str
    accessible: bool | None
    percent: int | None = None
    tasks: list[ProgressTask] = Field(default_factory=list)


class ProgressCourse(BaseModel):
    id: str
    name: str
    version: int | None = None
    versionId: UUID | None = None
    tutor: str | None
    state: Literal["completed", "learning", "not-started"]
    percent: int | None
    requiredPercent: int | None
    total: Counts
    required: Counts
    chapters: list[ProgressChapter] = Field(default_factory=list)


class Event(BaseModel):
    id: str
    at: datetime
    label: str
    actor: str | None = None


class StudentDetail(StudentRow):
    courses: list[ProgressCourse]
    events: list[Event]
    badges: list[Badge]


class RosterPage(BaseModel):
    items: list[StudentRow]
    next_offset: int | None


_PROFILES = f"""
    SELECT a.account_id AS id, a.username AS account, COALESCE(NULLIF(a.name, ''), a.username) AS name,
           CASE profile->>'training_status'
             WHEN '训练中' THEN 'active' WHEN '培训中' THEN 'active' WHEN '正在培训' THEN 'active'
             WHEN '退出培训' THEN 'withdrawn' WHEN '退出训练' THEN 'withdrawn'
           END AS training,
           COALESCE(NULLIF(m.school, ''), NULLIF(profile->>'school', '')) AS school,
           NULLIF(profile->>'grade', '') AS grade, {DEPARTMENT} AS department,
           {IDENTITIES} AS identities, {CAMP_DEPARTMENTS} AS camp_departments,
           r.name AS route, a.route_id AS "routeId",
           CASE WHEN a.route_id IS NOT NULL THEN lr.route_id IS NOT NULL END AS "routePublished",
           NULLIF(profile->>'avatar', '') AS "avatarUrl",
           COALESCE(NULLIF(m.engineer_level, ''), NULLIF(profile->>'engineer_level', '')) AS "engineerLevel"
    FROM zg.account a
    CROSS JOIN LATERAL (SELECT to_jsonb(a.personal) AS profile) p
    LEFT JOIN zg.member_identity m ON m.account_id = a.account_id
    LEFT JOIN zg.route r ON r.route_id = a.route_id
    LEFT JOIN zg.learning_route_release lr ON lr.route_id = a.route_id
    WHERE EXISTS (SELECT 1 FROM zg.account_term member_term WHERE member_term.account_id = a.account_id)
"""
_LIST = text(_PROFILES + """
    AND (CAST(:route_id AS text) IS NULL OR a.route_id = :route_id)
    AND (:q = '' OR strpos(lower(a.username), lower(:q)) > 0 OR strpos(lower(a.name), lower(:q)) > 0)
    ORDER BY a.username, a.account_id LIMIT :fetch OFFSET :offset
""")
_PROFILE = text(_PROFILES + " AND a.account_id = :student_id")
_ROUTE_STARTS = text("""
    SELECT DISTINCT ON (r.route_id)
           r.route_id, stage.value->>'name' AS stage,
           course.value->>'course_id' AS course_id,
           course.value->>'name' AS course_name
    FROM zg.learning_route_release r
    CROSS JOIN LATERAL jsonb_array_elements(r.snapshot->'stages')
         WITH ORDINALITY AS stage(value, stage_pos)
    CROSS JOIN LATERAL jsonb_array_elements(stage.value->'courses')
         WITH ORDINALITY AS course(value, course_pos)
    WHERE r.route_id = ANY(CAST(:route_ids AS text[]))
    ORDER BY r.route_id, stage.stage_pos, course.course_pos
""")
_COURSES = """
    SELECT e.account_id, e.course_id, c.name, e.completed, e.started_at, e.finished_at,
           tutor.name AS tutor, stage.level AS stage, progress.*,
           {version_columns}
    FROM zg.enrollment_data e
    JOIN zg.account a ON a.account_id = e.account_id
    JOIN zg.course c ON c.course_id = e.course_id
    {version_join}
    LEFT JOIN LATERAL (
        SELECT COALESCE(NULLIF(ta.name, ''), ta.username) AS name
        FROM zg.current_tutors ct JOIN zg.account ta ON ta.account_id = ct.tutor_account_id
        WHERE (ct.student_account_id, ct.course_id) = (e.account_id, e.course_id)
        ORDER BY ct.tutor_account_id LIMIT 1
    ) tutor ON true
    LEFT JOIN LATERAL (
        SELECT rs.level, rc.stage_pos, rc.pos
        FROM zg.route_course rc JOIN zg.route_stage rs USING (route_id, period, stage_id)
        WHERE (rc.route_id, rc.course_id) = (a.route_id, e.course_id)
        ORDER BY rc.stage_pos, rc.pos, rc.stage_id LIMIT 1
    ) stage ON true
    CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE t.counts_toward_progress) AS total_count,
               count(*) FILTER (WHERE t.counts_toward_progress AND p.done) AS total_done,
               count(*) FILTER (WHERE t.counts_toward_progress AND t.requirement = 'required') AS required_count,
               count(*) FILTER (WHERE t.counts_toward_progress AND t.requirement = 'required' AND p.done) AS required_done
        FROM ({tasks}) t
        LEFT JOIN zg.task_progress p ON (p.account_id, p.course_id, p.chapter_id, p.task_id)
                                    = (e.account_id, t.course_id, t.chapter_id, t.task_id)
        WHERE t.course_id = e.course_id
    ) progress
    WHERE e.account_id = ANY(CAST(:ids AS text[]))
    ORDER BY e.account_id, stage.stage_pos NULLS LAST, stage.pos NULLS LAST, c.name, c.course_id
"""
_CHAPTERS = """
    SELECT ch.course_id, ch.chapter_id, ch.name AS chapter_name, ca.accessible,
           t.task_id, t.name AS task_name, t.requirement, t.counts_toward_progress, p.done, p.updated_at
    FROM zg.enrollment_data e
    {version_join}
    JOIN LATERAL ({chapters}) ch ON true
    LEFT JOIN zg.chapter_access ca ON (ca.account_id, ca.course_id, ca.chapter_id)
                                    = (e.account_id, ch.course_id, ch.chapter_id)
    LEFT JOIN LATERAL ({tasks}) t ON t.chapter_id = ch.chapter_id
    LEFT JOIN zg.task_progress p ON (p.account_id, p.course_id, p.chapter_id, p.task_id)
                                  = (e.account_id, t.course_id, t.chapter_id, t.task_id)
    WHERE e.account_id = :student_id
    ORDER BY ch.course_id, ch.pos, ch.chapter_id, t.pos, t.task_id
"""
_BADGES = text("""
    SELECT DISTINCT ON (b.badge_id) b.badge_id AS id, b.name, b.image_url AS "imageUrl",
           b.intro AS description, ba.awarded_at
    FROM zg.badge_award ba JOIN zg.badge b USING (badge_id)
    WHERE ba.owner_id = :student_id
    ORDER BY b.badge_id, ba.awarded_at DESC NULLS LAST, ba.badge_award_id
""")


def _has_enrollment_versions(connection: Connection) -> bool:
    """判断共享库是否已部署报名版本关联。"""
    return bool(connection.scalar(text("""
        SELECT to_regclass('zg.admin_course_version') IS NOT NULL AND EXISTS (
            SELECT FROM pg_attribute WHERE attrelid = 'zg.enrollment_data'::regclass
              AND attname = 'admin_course_version_id' AND NOT attisdropped
        )
    """)))


def _course_query(query: str, versioned: bool):
    """关联固定版本的章节任务，旧报名继续使用共享课程任务。"""
    join = ""
    columns = "NULL::uuid AS version_id, NULL::bigint AS version_number, NULL::text AS version_name"
    live_guard = ""
    task_snapshot = ""
    chapter_snapshot = ""
    if versioned:
        join = """LEFT JOIN zg.admin_course_version v
                  ON (v.course_id, v.version_id) = (e.course_id, e.admin_course_version_id)"""
        columns = "v.version_id, v.version_number, v.name AS version_name"
        live_guard = "AND v.version_id IS NULL"
        chapter_snapshot = """
            UNION ALL
            SELECT e.course_id, ch->>'chapter_id', ch->>'name', ord
            FROM jsonb_array_elements(v.snapshot->'chapters') WITH ORDINALITY AS entries(ch, ord)
        """
        task_snapshot = """
            UNION ALL
            SELECT e.course_id, ch->>'chapter_id', task->>'task_id', task->>'name',
                   task->>'requirement', (task->>'counts_toward_progress')::boolean, ord
            FROM jsonb_array_elements(v.snapshot->'chapters') AS chapters(ch)
            CROSS JOIN LATERAL jsonb_array_elements(ch->'tasks') WITH ORDINALITY AS tasks(task, ord)
        """
    chapters = f"""
        SELECT course_id, chapter_id, name, pos FROM zg.chapter
        WHERE course_id = e.course_id {live_guard} {chapter_snapshot}
    """
    tasks = f"""
        SELECT course_id, chapter_id, task_id, name, requirement::text, counts_toward_progress, pos
        FROM zg.task WHERE course_id = e.course_id {live_guard} {task_snapshot}
    """
    return text(query.format(version_join=join, version_columns=columns, chapters=chapters, tasks=tasks))


def _validate(value: str | None) -> None:
    if value is not None:
        try:
            reject_invalid_text(value)
        except ValueError:
            raise HTTPException(422, "学习情况查询参数含无效字符") from None


def _course_rows(connection: Connection, ids: list[str], *, versioned: bool = False) -> dict[str, list[RowMapping]]:
    grouped: dict[str, list[RowMapping]] = {student_id: [] for student_id in ids}
    if ids:
        for row in connection.execute(_course_query(_COURSES, versioned), {"ids": ids}).mappings():
            grouped[row["account_id"]].append(row)
    return grouped


def _counts(row: RowMapping, kind: str) -> Counts:
    return Counts(done=row[kind + "_done"], count=row[kind + "_count"])


def _route_starts(connection: Connection, rows: list[StudentRow]) -> dict[str, RowMapping]:
    route_ids = sorted({row.routeId for row in rows if row.routeId})
    if not route_ids:
        return {}
    starts = connection.execute(_ROUTE_STARTS, {"route_ids": route_ids}).mappings()
    return {row["route_id"]: row for row in starts}


def _set_current(
    student: StudentRow, rows: list[RowMapping], route_starts: dict[str, RowMapping],
) -> None:
    candidates = rows if len(rows) == 1 else [row for row in rows if row["completed"] is False]
    if rows and not candidates and all(row["completed"] is True for row in rows):
        row = rows[-1]
        student.currentCourse = row["name"]
        student.currentCourseId = row["course_id"]
        student.stage = row["stage"] or (
            route_starts[student.routeId]["stage"] if student.routeId in route_starts else None
        )
        student.tutor = row["tutor"]
        student.percent = 100
        return
    if len(candidates) == 1:
        row = candidates[0]
        student.currentCourse = row["name"]
        student.currentCourseId = row["course_id"]
        student.stage = row["stage"]
        student.tutor = row["tutor"]
        student.percent = 100 if row["completed"] else (_counts(row, "total").percentage() or 0)
        if student.stage is None and student.routeId in route_starts:
            student.stage = route_starts[student.routeId]["stage"]
    elif not rows and student.routeId in route_starts:
        start = route_starts[student.routeId]
        student.currentCourse = start["course_name"]
        student.currentCourseId = start["course_id"]
        student.stage = start["stage"]
        student.percent = 0


def _event(at: datetime, label: str, *key: str) -> Event:
    return Event(id=json.dumps(key, ensure_ascii=False), at=at, label=label)


def _badge(row: RowMapping) -> Badge:
    millis = row["awarded_at"]
    earned = datetime.fromtimestamp(millis / 1000, timezone.utc) if millis and 0 < millis < 253402300799999 else None
    return Badge(**row, earnedAt=earned)


def _detail(connection: Connection, student_id: str) -> StudentDetail:
    params = {"student_id": student_id}
    profile_row = connection.execute(_PROFILE, params).mappings().one_or_none()
    if profile_row is None:
        raise HTTPException(404, "学员不存在")
    profile = StudentRow.model_validate(profile_row)
    versioned = _has_enrollment_versions(connection)
    enrollments = _course_rows(connection, [student_id], versioned=versioned)[student_id]
    route_starts = _route_starts(connection, [profile])
    _set_current(profile, enrollments, route_starts)
    courses: dict[str, ProgressCourse] = {}
    if not enrollments and profile.routeId in route_starts:
        start = route_starts[profile.routeId]
        courses[start["course_id"]] = ProgressCourse(
            id=start["course_id"], name=start["course_name"], tutor=None, state="not-started",
            percent=0, requiredPercent=None, total=Counts(done=0, count=0),
            required=Counts(done=0, count=0),
        )
    events: list[Event] = []
    for row in enrollments:
        course_id = row["course_id"]
        total, required = _counts(row, "total"), _counts(row, "required")
        state = "completed" if row["completed"] else "learning" if row["started_at"] or total.done else "not-started"
        courses[course_id] = ProgressCourse(
            id=course_id, name=row["version_name"] or row["name"], tutor=row["tutor"], state=state,
            version=row["version_number"], versionId=row["version_id"],
            percent=100 if row["completed"] else (total.percentage() or 0),
            requiredPercent=required.percentage(), total=total, required=required,
        )
        for field, action in (("started_at", "开始学习"), ("finished_at", "完成课程")):
            if row[field] is not None:
                events.append(_event(row[field], f"{action}：{row['name']}", field, course_id))

    chapters: dict[tuple[str, str], ProgressChapter] = {}
    for row in connection.execute(_course_query(_CHAPTERS, versioned), params).mappings():
        key = (row["course_id"], row["chapter_id"])
        if key not in chapters:
            chapter = ProgressChapter(id=key[1], name=row["chapter_name"], accessible=row["accessible"])
            chapters[key] = chapter
            courses[key[0]].chapters.append(chapter)
        if row["task_id"] is None:
            continue
        requirement = row["requirement"]
        task = ProgressTask(id=row["task_id"], name=row["task_name"], done=row["done"],
                    requirement=requirement if requirement in {"required", "optional"} else None,
                    counts=row["counts_toward_progress"] is True)
        chapters[key].tasks.append(task)
        if row["updated_at"] is not None:
            events.append(_event(row["updated_at"], f"任务进度更新：{task.name}", "task", *key, task.id))
    for chapter in chapters.values():
        counted = [task for task in chapter.tasks if task.counts]
        chapter.percent = Counts(done=sum(task.done is True for task in counted), count=len(counted)).percentage()

    events.sort(key=lambda event: (event.at, event.id), reverse=True)
    badges = [_badge(row) for row in connection.execute(_BADGES, params).mappings()]
    return StudentDetail(**profile.model_dump(), courses=list(courses.values()), events=events[:30], badges=badges)


@router.get("/students")
def list_students(
    request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 50,
    q: Annotated[str, Query(max_length=128)] = "",
    route_id: Annotated[str | None, Query(min_length=1, max_length=200)] = None,
) -> RosterPage:
    """读取管理员学习名单，支持姓名或账号搜索、路线筛选及分页。"""
    _validate(q)
    _validate(route_id)
    with learning_connection(request, admin) as connection:
        params = {"q": q.strip(), "route_id": route_id, "fetch": limit + 1, "offset": offset}
        rows = connection.execute(_LIST, params).mappings().all()
        items = [StudentRow.model_validate(row) for row in rows[:limit]]
        grouped = _course_rows(connection, [item.id for item in items],
                               versioned=bool(items) and _has_enrollment_versions(connection))
        route_starts = _route_starts(connection, items)
        for item in items:
            _set_current(item, grouped[item.id], route_starts)
        next_offset = offset + limit if len(rows) > limit and offset + limit <= MAX_OFFSET else None
        return RosterPage(items=items, next_offset=next_offset)


@router.get("/students/{student_id}", responses={404: {"description": "学员不存在"}})
def student_detail(
    student_id: Annotated[str, Path(min_length=1, max_length=200)], request: Request, admin: Admin,
) -> StudentDetail:
    """按业务学员 ID 读取档案、课程任务、最近动态和徽章。"""
    _validate(student_id)
    with learning_connection(request, admin) as connection:
        return _detail(connection, student_id)


class ReleasedCourseCount(BaseModel):
    """路线发布版本中的课程统计。"""

    route_id: str
    route_name: str
    stage: str
    course_id: str
    name: str
    version_id: UUID | None
    expected: int
    learning: int | None
    completed: int | None
    completion_percent: int | None


class ReleasedCourseStats(BaseModel):
    """院校只影响课程明细，成员总数按路线范围去重。"""

    learning: int | None
    courses: list[ReleasedCourseCount]


_RELEASED_SCOPE = """
    WITH courses AS (
        SELECT r.route_id, r.snapshot->>'name' AS route_name, s.stage->>'name' AS stage,
               c.course->>'course_id' AS course_id, c.course->>'name' AS name,
               CAST(c.course->>'course_version_id' AS uuid) AS version_id, s.seq, c.pos
        FROM zg.learning_route_release r
        CROSS JOIN LATERAL jsonb_array_elements(r.snapshot->'stages') WITH ORDINALITY AS s(stage, seq)
        CROSS JOIN LATERAL jsonb_array_elements(s.stage->'courses') WITH ORDINALITY AS c(course, pos)
        WHERE (CAST(:route AS text) IS NULL OR r.route_id = :route) {course_filter}
    ), trainees AS (
        SELECT a.account_id, a.route_id, a.name, a.username,
               to_jsonb(a.personal)->>'training_status' AS training,
               COALESCE(NULLIF(m.school, ''), NULLIF(to_jsonb(a.personal)->>'school', '')) AS school
        FROM zg.account a LEFT JOIN zg.member_identity m ON m.account_id = a.account_id
        WHERE EXISTS (
            SELECT 1 FROM zg.account_term member_term
            WHERE member_term.account_id = a.account_id
              AND (member_term.ended_at IS NULL OR :include_history)
        )
          AND (to_jsonb(a.personal)->>'training_status' IN ('训练中', '培训中', '正在培训')
               OR (:include_history AND to_jsonb(a.personal)->>'training_status' IN ('退出培训', '退出训练')))
    ), scoped AS (
        SELECT c.*, t.account_id, t.name AS person_name, t.username,
               t.training IN ('训练中', '培训中', '正在培训') AS active,
               e.account_id IS NOT NULL AS matched, tasks.done, tasks.total,
               (CAST(:school AS text) IS NULL OR t.school = :school) AS school_match,
               {available} AS available,
               e.completed IS TRUE OR (tasks.total > 0 AND tasks.done = tasks.total) AS passed,
               e.completed IS NOT TRUE AND tasks.done > 0 AND tasks.done < tasks.total AS learning
        FROM courses c
        LEFT JOIN trainees t ON t.route_id = c.route_id
        LEFT JOIN zg.enrollment_data e ON (e.account_id, e.course_id) = (t.account_id, c.course_id)
                                     AND {version_match}
        {version_join}
        LEFT JOIN LATERAL (
            SELECT count(*) AS total, count(*) FILTER (WHERE p.done) AS done
            FROM jsonb_array_elements(v.snapshot->'chapters') AS ch(value)
            CROSS JOIN LATERAL jsonb_array_elements(ch.value->'tasks') AS task(value)
            LEFT JOIN zg.task_progress p
                ON (p.account_id, p.course_id, p.chapter_id, p.task_id) =
                   (e.account_id, c.course_id, ch.value->>'chapter_id', task.value->>'task_id')
            WHERE e.account_id IS NOT NULL AND (task.value->>'counts_toward_progress')::boolean
        ) tasks ON true
    )
"""

_RELEASED_TOTALS = """
    , counted AS (
        SELECT route_id, route_name, stage, course_id, name, version_id, seq, pos, available,
               count(DISTINCT account_id) FILTER (WHERE school_match) AS expected,
               count(DISTINCT account_id) FILTER (WHERE school_match AND learning) AS learning,
               count(DISTINCT account_id) FILTER (WHERE school_match AND passed) AS completed
        FROM scoped GROUP BY route_id, route_name, stage, course_id, name, version_id, seq, pos, available
    )
    SELECT (SELECT count(DISTINCT account_id) FROM scoped WHERE learning) AS learning,
           COALESCE((SELECT bool_and(available) FROM counted), true) AS available,
           COALESCE((SELECT jsonb_agg(to_jsonb(counted) ORDER BY route_id, seq, pos) FROM counted), '[]') AS courses
"""


@router.get('/released-course-stats', summary='按已发布路线统计课程进度', responses=protected_read_errors())
def released_course_stats(request: Request, admin: Admin,
                          route_id: Annotated[str | None, Query(max_length=128)] = None,
                          school: Annotated[str | None, Query(max_length=256)] = None) -> ReleasedCourseStats:
    """以当前在训且已分配路线的学员为分母，汇入匹配发布版本的进度。"""
    _validate(route_id)
    _validate(school)
    with learning_connection(request, admin) as connection:
        query = _released_scope(connection) + _RELEASED_TOTALS
        result = connection.execute(text(query), {
            'route': route_id, 'school': school, 'include_history': False,
        }).mappings().one()
    items = []
    for item in result['courses']:
        if item['available']:
            item['completion_percent'] = Counts(done=item['completed'], count=item['expected']).percentage()
        else:
            item.update(learning=None, completed=None, completion_percent=None)
        items.append(ReleasedCourseCount.model_validate(item))
    return ReleasedCourseStats(courses=items, learning=result['learning'] if result['available'] else None)


class CourseAuditPerson(BaseModel):
    """一位学员在发布课程版本中的核对信息。"""

    account_id: str
    name: str | None
    username: str | None
    percent: int | None


class CourseAuditGroups(BaseModel):
    """六组名单。数据不可用时返回 null。"""

    expected: list[CourseAuditPerson]
    learning: list[CourseAuditPerson] | None
    completed: list[CourseAuditPerson] | None
    not_started: list[CourseAuditPerson] | None
    unknown: list[CourseAuditPerson]
    history: list[CourseAuditPerson] | None


class ReleasedCourseAudit(BaseModel):
    """同一事务计算人数、完成比例及可核对名单。"""

    expected: int
    learning: int | None
    completed: int | None
    completion_percent: int | None
    groups: CourseAuditGroups


def _released_scope(connection: Connection, *, audit: bool = False) -> str:
    versioned = _has_enrollment_versions(connection)
    return _RELEASED_SCOPE.format(
        available='v.version_id IS NOT NULL' if versioned else 'false',
        version_match='e.admin_course_version_id = c.version_id' if versioned else 'false',
        version_join=('LEFT JOIN zg.admin_course_version v '
                      'ON (v.course_id, v.version_id) = (c.course_id, c.version_id)'
                      if versioned else 'CROSS JOIN (SELECT NULL::jsonb AS snapshot) v'),
        course_filter=("AND c.course->>'course_id' = :course AND c.course->>'course_version_id' = :version"
                       if audit else ''),
    )


_RELEASED_AUDIT_ROWS = """
    SELECT *, CASE WHEN available AND NOT matched AND account_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM zg.enrollment_data AS other
        WHERE (other.account_id, other.course_id) = (scoped.account_id, scoped.course_id)
    ) ELSE false END AS unmatched_enrollment
    FROM scoped
    ORDER BY account_id, passed DESC, learning DESC, matched DESC, done DESC, total DESC
"""


@router.get(
    '/released-course-audit',
    summary='核对发布课程人数与名单',
    responses=protected_read_errors(not_found='发布课程版本不存在'),
)
def released_course_audit(
    request: Request,
    admin: Admin,
    route_id: Annotated[str, Query(min_length=1, max_length=128)],
    course_id: Annotated[str, Query(min_length=1, max_length=128)],
    version_id: UUID,
    school: Annotated[str | None, Query(max_length=256)] = None,
) -> ReleasedCourseAudit:
    """按路线、发布版本及院校核对课程统计和退出历史。"""
    for value in (route_id, course_id, school):
        _validate(value)
    with learning_connection(request, admin) as connection:
        query = _released_scope(connection, audit=True) + _RELEASED_AUDIT_ROWS
        rows = connection.execute(text(query), {
            'route': route_id, 'course': course_id, 'version': str(version_id),
            'school': school, 'include_history': True,
        }).mappings().all()
    if not rows:
        raise HTTPException(status_code=404, detail='发布课程版本不存在')

    available = rows[0]['available']
    groups: dict[str, list[CourseAuditPerson]] = {
        key: [] for key in ('expected', 'learning', 'completed', 'not_started', 'unknown', 'history')
    }
    seen = set()
    for row in rows:
        account_id = row['account_id']
        if account_id is None or not row['school_match'] or account_id in seen:
            continue
        seen.add(account_id)
        state, percent = _audit_progress(row)
        person = CourseAuditPerson(
            account_id=account_id, name=row['person_name'], username=row['username'], percent=percent,
        )
        if row['active']:
            groups['expected'].append(person)
            groups[state].append(person)
        elif available and row['matched']:
            groups['history'].append(person)

    expected = len(groups['expected'])
    done = len(groups['completed'])
    return ReleasedCourseAudit(
        expected=expected,
        learning=len(groups['learning']) if available else None,
        completed=done if available else None,
        completion_percent=Counts(done=done, count=expected).percentage() if available else None,
        groups=CourseAuditGroups.model_validate({
            key: entries if available or key in ('expected', 'unknown') else None
            for key, entries in groups.items()
        }),
    )


def _audit_progress(row: RowMapping) -> tuple[str, int | None]:
    if not row['available']:
        return 'unknown', None
    if row['passed']:
        return 'completed', 100
    if row['learning']:
        percent = Counts(done=row['done'], count=row['total']).percentage()
        return 'learning', min(99, max(1, percent or 0))
    if row['unmatched_enrollment'] or (row['matched'] and row['total'] == 0):
        return 'unknown', None
    return 'not_started', 0
