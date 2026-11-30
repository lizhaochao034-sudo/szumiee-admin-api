"""在同一事务内写入共享学习路线草稿及阶段课程。"""

from collections.abc import Sequence
from datetime import datetime
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.core.learning_courses import CreatorMissing

STAGE_LEVELS = ("初阶", "中阶", "高阶")


class RouteMissing(Exception):
    """路线不存在。"""


class RouteConflict(Exception):
    """路线版本、状态或期次发生冲突。"""


class InvalidRouteCourses(Exception):
    """课程不符合期次或状态要求。"""


def write_route_draft(
    connection: Connection, *, creator: str, name: str, description: str | None,
    period: str, stages: Sequence[tuple[str, Sequence[str]]], route_id: str | None = None,
    expected_updated_at: datetime | None = None,
) -> str:
    """校验创建人、草稿版本及课程期次，并在调用者的事务中保存。"""
    if connection.scalar(text("SELECT account_id FROM zg.account WHERE account_id = :creator"),
                         {"creator": creator}) is None:
        raise CreatorMissing

    existing_stages: dict[str, str] = {}
    if route_id is not None:
        current = connection.execute(text("""
            SELECT period, status, updated_at FROM zg.route WHERE route_id = :id FOR UPDATE
        """), {"id": route_id}).one_or_none()
        if current is None:
            raise RouteMissing
        if current.period != period:
            raise RouteConflict("草稿的适用期次不可修改。")
        if current.status != "draft":
            raise RouteConflict("只有草稿路线可以保存修改。")
        if current.updated_at != expected_updated_at:
            raise RouteConflict("路线已更新，请刷新后重试。")
        existing_stages = dict(connection.execute(text("""
            SELECT level, stage_id FROM zg.route_stage WHERE route_id = :id AND period = :period
        """), {"id": route_id, "period": period}).tuples().all())

    sorted_stages = sorted(stages, key=lambda stage: STAGE_LEVELS.index(stage[0]))
    course_ids = {course_id for _, courses in sorted_stages for course_id in courses}
    if course_ids:
        course_statuses = dict(connection.execute(text("""
            SELECT c.course_id, c.status FROM zg.course c
            JOIN zg.course_cohort cc ON cc.course_id = c.course_id
            WHERE cc.cohort_id = :period AND c.course_id = ANY(CAST(:course_ids AS text[]))
        """), {"period": period, "course_ids": sorted(course_ids)}).tuples().all())
        if course_statuses.keys() != course_ids:
            raise InvalidRouteCourses("课程不存在或不适用于路线期次")

        inactive = {(level, course_id) for level, courses in sorted_stages for course_id in courses
                    if course_statuses[course_id] != "active"}
        if inactive:
            existing_references = set(connection.execute(text("""
                SELECT s.level, rc.course_id FROM zg.route_course rc
                JOIN zg.route_stage s USING (route_id, period, stage_id)
                WHERE rc.route_id = :id AND rc.period = :period
            """), {"id": route_id, "period": period}).tuples())
            if not inactive <= existing_references:
                raise InvalidRouteCourses("新增或移到其他阶段的课程必须处于可用状态")

    if route_id is None:
        route_id = uuid4().hex
        connection.execute(text("""
            INSERT INTO zg.route (route_id, name, description, level, period, status, created_by, created_at, updated_at)
            VALUES (:id, :name, :description, :level, :period, 'draft', :creator, now(), now())
        """), {"id": route_id, "name": name, "description": description, "period": period,
               "level": sorted_stages[0][0] if sorted_stages else STAGE_LEVELS[0], "creator": creator})
    else:
        connection.execute(text("""
            UPDATE zg.route SET name = :name, description = :description,
                updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
            WHERE route_id = :id AND period = :period
        """), {"id": route_id, "period": period, "name": name, "description": description})
        connection.execute(text("""
            DELETE FROM zg.route_course WHERE route_id = :id AND period = :period
        """), {"id": route_id, "period": period})

    stage_levels = {level for level, _ in sorted_stages}
    removed = [stage_id for level, stage_id in existing_stages.items() if level not in stage_levels]
    if removed:
        connection.execute(text("""
            DELETE FROM zg.route_stage
            WHERE route_id = :id AND period = :period AND stage_id = ANY(CAST(:removed AS text[]))
        """), {"id": route_id, "period": period, "removed": removed})

    new_stages = []
    assignments = []
    for level, courses in sorted_stages:
        stage_id = existing_stages.get(level)
        if stage_id is None:
            stage_id = uuid4().hex
            new_stages.append({"id": route_id, "period": period, "stage_id": stage_id, "level": level})
        for stage_pos, course_id in enumerate(courses, start=1):
            assignments.append({"id": route_id, "period": period, "stage_id": stage_id,
                                "stage_pos": stage_pos, "course_id": course_id, "pos": len(assignments) + 1})
    if new_stages:
        connection.execute(text("""
            INSERT INTO zg.route_stage (route_id, period, stage_id, level)
            VALUES (:id, :period, :stage_id, :level)
        """), new_stages)
    if assignments:
        connection.execute(text("""
            INSERT INTO zg.route_course (route_id, period, pos, course_id, stage_id, stage_pos)
            VALUES (:id, :period, :pos, :course_id, :stage_id, :stage_pos)
        """), assignments)
    return route_id
