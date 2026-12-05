"""Administrator learning roster and detail in a shared read-only snapshot."""

import json
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.engine import Connection, RowMapping

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning import PREFIX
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


class Counts(BaseModel):
    done: int
    count: int

    def percentage(self) -> int | None:
        return (200 * self.done + self.count) // (2 * self.count) if self.count else None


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
    version: None = None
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


class Badge(BaseModel):
    id: str
    name: str
    imageUrl: str | None
    earnedAt: datetime | None
    description: str | None


class StudentDetail(StudentRow):
    courses: list[ProgressCourse]
    events: list[Event]
    badges: list[Badge]


class RosterPage(BaseModel):
    items: list[StudentRow]
    next_offset: int | None


_PROFILES = """
    SELECT a.account_id AS id, a.username AS account, COALESCE(NULLIF(a.name, ''), a.username) AS name,
           CASE profile->>'training_status'
             WHEN '训练中' THEN 'active' WHEN '培训中' THEN 'active' WHEN '正在培训' THEN 'active'
             WHEN '退出培训' THEN 'withdrawn' WHEN '退出训练' THEN 'withdrawn'
           END AS training,
           COALESCE(NULLIF(m.school, ''), NULLIF(profile->>'school', '')) AS school,
           NULLIF(profile->>'grade', '') AS grade, NULLIF(m.department, '') AS department,
           r.name AS route, a.route_id AS "routeId",
           CASE WHEN a.route_id IS NOT NULL THEN lr.route_id IS NOT NULL END AS "routePublished",
           NULLIF(profile->>'avatar', '') AS "avatarUrl",
           COALESCE(NULLIF(m.engineer_level, ''), NULLIF(profile->>'engineer_level', '')) AS "engineerLevel"
    FROM zg.account a
    CROSS JOIN LATERAL (SELECT to_jsonb(a.personal) AS profile) p
    LEFT JOIN zg.member_identity m ON m.account_id = a.account_id
    LEFT JOIN zg.route r ON r.route_id = a.route_id
    LEFT JOIN zg.learning_route_release lr ON lr.route_id = a.route_id
    WHERE a.roles[1] = 'student'
"""
_LIST = text(_PROFILES + """
    AND (CAST(:route_id AS text) IS NULL OR a.route_id = :route_id)
    AND (:q = '' OR strpos(lower(a.username), lower(:q)) > 0 OR strpos(lower(a.name), lower(:q)) > 0)
    ORDER BY a.username, a.account_id LIMIT :fetch OFFSET :offset
""")
_PROFILE = text(_PROFILES + " AND a.account_id = :student_id")
_COURSES = text("""
    SELECT e.account_id, e.course_id, c.name, e.completed, e.started_at, e.finished_at,
           tutor.name AS tutor, stage.level AS stage, progress.*
    FROM zg.enrollment_data e
    JOIN zg.account a ON a.account_id = e.account_id
    JOIN zg.course c ON c.course_id = e.course_id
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
        FROM zg.task t
        LEFT JOIN zg.task_progress p ON (p.account_id, p.course_id, p.chapter_id, p.task_id)
                                    = (e.account_id, t.course_id, t.chapter_id, t.task_id)
        WHERE t.course_id = e.course_id
    ) progress
    WHERE e.account_id = ANY(CAST(:ids AS text[]))
    ORDER BY e.account_id, stage.stage_pos NULLS LAST, stage.pos NULLS LAST, c.name, c.course_id
""")
_CHAPTERS = text("""
    SELECT ch.course_id, ch.chapter_id, ch.name AS chapter_name, ca.accessible,
           t.task_id, t.name AS task_name, t.requirement, t.counts_toward_progress, p.done, p.updated_at
    FROM zg.enrollment_data e
    JOIN zg.chapter ch ON ch.course_id = e.course_id
    LEFT JOIN zg.chapter_access ca ON (ca.account_id, ca.course_id, ca.chapter_id)
                                    = (e.account_id, ch.course_id, ch.chapter_id)
    LEFT JOIN zg.task t ON (t.course_id, t.chapter_id) = (ch.course_id, ch.chapter_id)
    LEFT JOIN zg.task_progress p ON (p.account_id, p.course_id, p.chapter_id, p.task_id)
                                  = (e.account_id, t.course_id, t.chapter_id, t.task_id)
    WHERE e.account_id = :student_id
    ORDER BY ch.course_id, ch.pos, ch.chapter_id, t.pos, t.task_id
""")
_BADGES = text("""
    SELECT DISTINCT ON (b.badge_id) b.badge_id AS id, b.name, b.image_url AS "imageUrl",
           b.intro AS description, ba.awarded_at
    FROM zg.badge_award ba JOIN zg.badge b USING (badge_id)
    WHERE ba.owner_id = :student_id
    ORDER BY b.badge_id, ba.awarded_at DESC NULLS LAST, ba.badge_award_id
""")


def _validate(value: str | None) -> None:
    if value is not None:
        try:
            reject_invalid_text(value)
        except ValueError:
            raise HTTPException(422, "学习情况查询参数含无效字符") from None


def _course_rows(connection: Connection, ids: list[str]) -> dict[str, list[RowMapping]]:
    grouped: dict[str, list[RowMapping]] = {student_id: [] for student_id in ids}
    if ids:
        for row in connection.execute(_COURSES, {"ids": ids}).mappings():
            grouped[row["account_id"]].append(row)
    return grouped


def _counts(row: RowMapping, kind: str) -> Counts:
    return Counts(done=row[kind + "_done"], count=row[kind + "_count"])


def _set_current(student: StudentRow, rows: list[RowMapping]) -> None:
    candidates = rows if len(rows) == 1 else [row for row in rows if row["completed"] is False]
    if len(candidates) == 1:
        row = candidates[0]
        student.currentCourse = row["name"]
        student.currentCourseId = row["course_id"]
        student.stage = row["stage"]
        student.tutor = row["tutor"]
        student.percent = _counts(row, "total").percentage()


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
    enrollments = _course_rows(connection, [student_id])[student_id]
    _set_current(profile, enrollments)
    courses: dict[str, ProgressCourse] = {}
    events: list[Event] = []
    for row in enrollments:
        course_id = row["course_id"]
        total, required = _counts(row, "total"), _counts(row, "required")
        state = "completed" if row["completed"] else "learning" if row["started_at"] or total.done else "not-started"
        courses[course_id] = ProgressCourse(
            id=course_id, name=row["name"], tutor=row["tutor"], state=state,
            percent=total.percentage(), requiredPercent=required.percentage(), total=total, required=required,
        )
        for field, action in (("started_at", "开始学习"), ("finished_at", "完成课程")):
            if row[field] is not None:
                events.append(_event(row[field], f"{action}：{row['name']}", field, course_id))

    chapters: dict[tuple[str, str], ProgressChapter] = {}
    for row in connection.execute(_CHAPTERS, params).mappings():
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
        grouped = _course_rows(connection, [item.id for item in items])
        for item in items:
            _set_current(item, grouped[item.id])
        next_offset = offset + limit if len(rows) > limit and offset + limit <= MAX_OFFSET else None
        return RosterPage(items=items, next_offset=next_offset)


@router.get("/students/{student_id}")
def student_detail(
    student_id: Annotated[str, Path(min_length=1, max_length=200)], request: Request, admin: Admin,
) -> StudentDetail:
    """按业务学员 ID 读取档案、课程任务、最近动态和徽章。"""
    _validate(student_id)
    with learning_connection(request, admin) as connection:
        return _detail(connection, student_id)
