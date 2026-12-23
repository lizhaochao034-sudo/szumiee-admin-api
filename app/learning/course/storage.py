"""在单个事务中写入共享课程及章节。"""

from collections.abc import Sequence
from datetime import datetime
from hashlib import sha256
import json
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine


AVAILABILITY_STATUS = "CASE WHEN c.admin_availability_disabled THEN 'disabled' ELSE c.status::text END"
AVAILABILITY_TIMESTAMP = "GREATEST(c.updated_at, c.admin_availability_changed_at)"


def hasCourseAvailability(connection: Connection) -> bool:
    """检查课程停用迁移，兼容仍使用旧库的读写入口。"""
    return bool(connection.scalar(text("""
        SELECT count(*) = 2 FROM pg_attribute WHERE attrelid = to_regclass('zg.course')
          AND attname IN ('admin_availability_disabled', 'admin_availability_changed_at')
          AND attnum > 0 AND NOT attisdropped
    """)))


def readCourseStatuses(connection: Connection, course_ids: Sequence[str]) -> dict[str, str]:
    """按固定顺序锁定同库课程，再读取与停用操作互斥的有效状态。"""
    if not course_ids:
        return {}
    migrated = hasCourseAvailability(connection)
    if migrated:
        connection.execute(text("""
            SELECT pg_advisory_xact_lock(1463950018, locks.key)
            FROM (SELECT DISTINCT hashtext(id) AS key FROM unnest(CAST(:ids AS text[])) AS t(id)) locks
            ORDER BY locks.key
        """), {"ids": list(course_ids)}).all()
    status = AVAILABILITY_STATUS if migrated else "c.status"
    return dict(connection.execute(text(f"""
        SELECT c.course_id, {status} FROM zg.course c WHERE c.course_id = ANY(CAST(:ids AS text[]))
    """), {"ids": list(course_ids)}).tuples().all())


class CreatorMissing(Exception):
    """学习库不存在配置所指定的业务创建人。"""


def ensureAdminActor(
    connection: Connection, *, auth_mode: str, source_admin_id: str, display_name: str,
) -> str:
    """登记当前管理员身份，并返回业务库中的稳定操作者 ID。

    Args:
        connection: 当前课程写事务连接。
        auth_mode: 管理员认证来源，取 local 或 shared。
        source_admin_id: 当前认证来源中的管理员 ID。
        display_name: 当前认证来源返回的管理员姓名。

    Returns:
        业务库中对应的稳定管理员操作者 ID。
    """
    return connection.execute(text("""
        INSERT INTO zg.admin_actor (admin_actor_id, auth_mode, source_admin_id, display_name)
        VALUES (:actor_id, :auth_mode, :source_admin_id, :display_name)
        ON CONFLICT (auth_mode, source_admin_id)
        DO UPDATE SET display_name = EXCLUDED.display_name, last_seen_at = clock_timestamp()
        RETURNING admin_actor_id
    """), {
        "actor_id": uuid4().hex,
        "auth_mode": auth_mode,
        "source_admin_id": source_admin_id,
        "display_name": display_name,
    }).scalar_one()


class CourseRequestConflict(Exception):
    """请求键已对应其他内容，或原课程已进入后续编辑流程。"""


def _readInitialCourse(connection, course_id, actor_id, name, description, level, period, chapter_names):
    """只确认同一操作者尚未修改的首笔创建，不能将已编辑的正文当作空课。"""
    first = connection.execute(text("""
        SELECT status, updated_at, name, description, level
        FROM zg.course WHERE course_id = :id AND created_by_admin_actor_id = :actor
          AND created_at = updated_at AND status = 'active'
    """), {"id": course_id, "actor": actor_id}).one_or_none()
    if first is None or (first.name, first.description, first.level) != (name, description, level):
        raise CourseRequestConflict
    periods = connection.scalars(text("""
        SELECT cohort_id FROM zg.course_cohort WHERE course_id = :id ORDER BY pos
    """), {"id": course_id}).all()
    chapters = connection.execute(text("""
        SELECT chapter_id, name, no FROM zg.chapter WHERE course_id = :id ORDER BY pos
    """), {"id": course_id}).mappings().all()
    if periods != [period] or [item["name"] for item in chapters] != list(chapter_names):
        raise CourseRequestConflict
    return course_id, first.status, first.updated_at, [dict(item) for item in chapters]


def insert_course(
    engine: Engine, *, auth_mode: str, admin_id: str, admin_name: str, name: str,
    description: str | None, level: str, period: str, chapter_names: Sequence[str],
    client_request_id: UUID | None = None,
) -> tuple[str, str, datetime, list[dict[str, str]]]:
    """在同一事务中登记管理员并保存课程、期次和初始章节。

    Args:
        engine: 已授权的课程写连接引擎。
        auth_mode: 当前管理员认证模式。
        admin_id: 当前认证来源中的管理员 ID。
        admin_name: 当前认证来源返回的管理员姓名。
        name: 课程名称。
        description: 课程简介。
        level: 课程等级。
        period: 课程适用期次。
        chapter_names: 按页面顺序提交的初始章节名称。
        client_request_id: 前端创建意图的随机标识，仅同一身份重试可复用。

    Returns:
        课程 ID、状态、更新时间和章节数据。
    """
    # 由数据库主键裁决并发请求。旧客户端省略请求键时仍每次生成独立 ID。
    if client_request_id is None:
        course_id = uuid4().hex
    else:
        key = json.dumps(["admin-course-v1", auth_mode, admin_id, client_request_id.hex])
        course_id = sha256(key.encode()).hexdigest()[:32]
    chapters = [
        {"chapter_id": uuid4().hex, "name": chapter_name, "no": f"{pos:02d}"}
        for pos, chapter_name in enumerate(chapter_names, start=1)
    ]
    with engine.begin() as connection:
        connection.execute(text("SET LOCAL statement_timeout = '5s'"))
        actor_id = ensureAdminActor(
            connection, auth_mode=auth_mode, source_admin_id=admin_id, display_name=admin_name,
        )
        on_conflict = "ON CONFLICT (course_id) DO NOTHING" if client_request_id is not None else ""
        course = connection.execute(text(f"""
            INSERT INTO zg.course (
                course_id, name, description, level, status, created_by, created_by_admin_actor_id,
                created_at, updated_at
            )
            VALUES (:id, :name, :description, :level, 'active', NULL, :actor_id, now(), now())
            {on_conflict}
            RETURNING status, updated_at
        """), {"id": course_id, "name": name, "description": description, "level": level,
               "actor_id": actor_id}).one_or_none()
        if course is None:
            return _readInitialCourse(
                connection, course_id, actor_id, name, description, level, period, chapter_names,
            )
        connection.execute(text("""
            INSERT INTO zg.course_cohort (course_id, cohort_id, pos) VALUES (:id, :period, 1)
        """), {"id": course_id, "period": period})
        if chapters:
            connection.execute(text("""
                INSERT INTO zg.chapter (course_id, chapter_id, pos, name, no)
                VALUES (:course_id, :chapter_id, :pos, :name, :no)
            """), [dict(chapter, course_id=course_id, pos=pos) for pos, chapter in enumerate(chapters, start=1)])
    return course_id, course.status, course.updated_at, chapters
