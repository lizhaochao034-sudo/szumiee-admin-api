"""在同一事务内写入共享学习路线草稿及阶段课程。"""

from collections.abc import Sequence
from datetime import datetime
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.learning.course.storage import CreatorMissing, readCourseStatuses

STAGE_LEVELS = ("初阶", "中阶", "高阶")
PreparedStage = tuple[str, str, Sequence[str]]


class RouteMissing(Exception):
    """路线不存在。"""


class RouteConflict(Exception):
    """路线版本、状态或期次发生冲突。"""


class RouteVersionStorageMissing(Exception):
    """路线草稿固定版本尚未迁移。"""


class InvalidRouteCourses(Exception):
    """课程不符合期次或状态要求。"""


def write_route_draft(
    connection: Connection, *, creator: str, name: str, description: str | None,
    period: str, stages: Sequence[tuple[str, Sequence[str]]], route_id: str | None = None,
    expected_updated_at: datetime | None = None, stage_ids: Sequence[str | None] | None = None,
    course_versions: dict[str, str] | None = None,
) -> str:
    """校验创建人、草稿版本及课程期次，并在调用者的事务中保存。

    Args:
        connection: 调用方已开启事务的共享库连接。
        creator: 创建人账号 ID。
        name: 路线名称。
        description: 可为空的路线说明。
        period: 路线适用期次。
        stages: 各阶段等级及按顺序排列的课程 ID。
        route_id: 要更新的草稿 ID，新增时传 None。
        expected_updated_at: 编辑时客户端看到的草稿更新时间。
        stage_ids: 与阶段数组对应的既有 ID，空项表示新增。

    Returns:
        保存后的路线 ID。

    Raises:
        CreatorMissing: 创建人账号不存在。
        RouteMissing: 要更新的路线不存在。
        RouteConflict: 版本、期次、状态或阶段归属不符。
        InvalidRouteCourses: 课程不满足期次或可用状态要求。
    """
    if connection.scalar(text("SELECT account_id FROM zg.account WHERE account_id = :creator"),
                         {"creator": creator}) is None:
        raise CreatorMissing

    existing_stages = (
        _lock_draft(connection, route_id, period, expected_updated_at) if route_id is not None else {}
    )

    existing_levels = {stage_id: level for level, stage_id in existing_stages.items()}
    # 旧客户端省略阶段 ID，沿用按等级匹配的行为。新客户端用 null 表示新增阶段。
    requested_ids = [existing_stages.get(level) for level, _ in stages] if stage_ids is None else stage_ids
    retained = [stage_id for stage_id in requested_ids if stage_id is not None]
    if len(set(retained)) != len(retained) or not set(retained) <= existing_levels.keys():
        raise RouteConflict("阶段不属于当前路线，或阶段数据已更新。请刷新后重试。")
    sorted_stages = sorted(
        ((level, stage_id or uuid4().hex, courses) for (level, courses), stage_id in zip(stages, requested_ids, strict=True)),
        key=lambda stage: STAGE_LEVELS.index(stage[0]),
    )
    _validate_courses(connection, route_id, period, sorted_stages, course_versions or {})
    pins = _prepare_versions(connection, route_id, course_versions or {})

    if route_id is None:
        route_id = uuid4().hex
        connection.execute(text("""
            INSERT INTO zg.route (route_id, name, description, level, period, status, created_by, created_at, updated_at)
            VALUES (:id, :name, :description, :level, :period, 'draft', :creator, now(), now())
        """), {"id": route_id, "name": name, "description": description, "period": period,
               "level": sorted_stages[0][0] if sorted_stages else STAGE_LEVELS[0], "creator": creator})
    else:
        connection.execute(text("""
            UPDATE zg.route SET name = :name, description = :description, level = :level,
                updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
            WHERE route_id = :id AND period = :period
        """), {"id": route_id, "period": period, "name": name, "description": description,
               "level": sorted_stages[0][0] if sorted_stages else STAGE_LEVELS[0]})
        connection.execute(text("""
            DELETE FROM zg.route_course WHERE route_id = :id AND period = :period
        """), {"id": route_id, "period": period})

    _replace_stages(connection, route_id, period, sorted_stages, existing_levels, retained, pins)
    return route_id


def route_version_column(connection: Connection) -> bool:
    """检查草稿固定版本列是否已迁移。"""
    return bool(connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('zg.route_course')
                       AND attname = 'course_version_id' AND NOT attisdropped)
    """)))


def _prepare_versions(
    connection: Connection, route_id: str | None, requested: dict[str, str],
) -> dict[str, str]:
    """验证新选择的已发布版本，保留旧客户端未提供的固定版本。"""
    if not route_version_column(connection):
        if requested:
            raise RouteVersionStorageMissing
        return {}
    if requested:
        rows = connection.execute(text("""
            SELECT course_id, version_id::text FROM zg.admin_course_version
            WHERE version_id = ANY(CAST(:ids AS uuid[])) AND status = 'published'
        """), {"ids": list(requested.values())}).tuples()
        if set(requested.items()) - set(rows):
            raise InvalidRouteCourses("只能选择属于该课程的已发布版本")
    current = dict(connection.execute(text("""
        SELECT course_id, course_version_id::text FROM zg.route_course
        WHERE route_id = :id AND course_version_id IS NOT NULL
    """), {"id": route_id}).tuples().all()) if route_id is not None else {}
    return current | requested


def _lock_draft(
    connection: Connection, route_id: str, period: str, expected_updated_at: datetime | None,
) -> dict[str, str]:
    """锁定路线并校验草稿版本，返回按等级索引的现有阶段。

    Args:
        connection: 写事务的共享库连接。
        route_id: 需要锁定的路线 ID。
        period: 请求中的路线期次。
        expected_updated_at: 客户端提交的草稿版本时间。

    Returns:
        以阶段等级为键、阶段 ID 为值的映射。

    Raises:
        RouteMissing: 路线不存在。
        RouteConflict: 期次、状态或版本不符。
    """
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
    return dict(connection.execute(text("""
        SELECT level, stage_id FROM zg.route_stage WHERE route_id = :id AND period = :period
    """), {"id": route_id, "period": period}).tuples().all())


def _validate_courses(
    connection: Connection, route_id: str | None, period: str, sorted_stages: Sequence[PreparedStage],
    requested_pins: dict[str, str],
) -> None:
    """校验课程适用期次，并允许不可用课程保留在原阶段。

    Args:
        connection: 当前写事务的数据库连接。
        route_id: 既有路线 ID，新增时为 None。
        period: 路线期次。
        sorted_stages: 已排序的阶段等级、阶段 ID 与课程组合。

    Returns:
        校验成功时返回 None。

    Raises:
        InvalidRouteCourses: 课程无效，或新加入的课程未处于可用状态。
    """
    course_ids = {course_id for _, _, courses in sorted_stages for course_id in courses}
    if course_ids:
        course_statuses = readCourseStatuses(connection, sorted(course_ids))
        applicable = set(connection.scalars(text("""
            SELECT course_id FROM zg.course_cohort
            WHERE cohort_id = :period AND course_id = ANY(CAST(:course_ids AS text[]))
        """), {"period": period, "course_ids": sorted(course_ids)}))
        if course_statuses.keys() != course_ids or applicable != course_ids:
            raise InvalidRouteCourses("课程不存在或不适用于路线期次")

        inactive = {(stage_id, course_id) for _, stage_id, courses in sorted_stages for course_id in courses
                    if course_statuses[course_id] != "active"}
        if inactive:
            existing_references = set(connection.execute(text("""
                SELECT rc.stage_id, rc.course_id FROM zg.route_course rc
                WHERE rc.route_id = :id AND rc.period = :period
            """), {"id": route_id, "period": period}).tuples())
            if not inactive <= existing_references:
                raise InvalidRouteCourses("新增或移到其他阶段的课程必须处于可用状态")

        changed_disabled = {course: pin for course, pin in requested_pins.items()
                            if course_statuses.get(course) == 'disabled'}
        if changed_disabled and route_version_column(connection):
            existing_pins = dict(connection.execute(text("""
                SELECT course_id, course_version_id::text FROM zg.route_course
                WHERE route_id = :id AND period = :period
            """), {"id": route_id, "period": period}).tuples().all())
            if any(existing_pins.get(course) != pin for course, pin in changed_disabled.items()):
                raise InvalidRouteCourses("停用课程只可保留原有固定版本")


def _replace_stages(
    connection: Connection, route_id: str, period: str, sorted_stages: Sequence[PreparedStage],
    existing_levels: dict[str, str], retained: Sequence[str], pins: dict[str, str],
) -> None:
    """保存阶段变更，再按展示顺序写入阶段与课程的关联。

    Args:
        connection: 当前写事务的数据库连接。
        route_id: 要保存的路线 ID。
        period: 路线期次。
        sorted_stages: 目标阶段及课程，按最终展示顺序排列。
        existing_levels: 既有阶段 ID 到等级的映射。
        retained: 目标阶段中仍保留的既有 ID。

    Returns:
        返回 None，变更由调用方事务提交。
    """
    removed = list(existing_levels.keys() - set(retained))
    if removed:
        connection.execute(text("""
            DELETE FROM zg.route_stage
            WHERE route_id = :id AND period = :period AND stage_id = ANY(CAST(:removed AS text[]))
        """), {"id": route_id, "period": period, "removed": removed})

    new_stages = []
    assignments = []
    changed_stages = []
    for level, stage_id, courses in sorted_stages:
        parameters = {"id": route_id, "period": period, "stage_id": stage_id, "level": level}
        if stage_id not in existing_levels:
            new_stages.append(parameters)
        elif existing_levels[stage_id] != level:
            changed_stages.append(parameters)
        for stage_pos, course_id in enumerate(courses, start=1):
            assignments.append({"id": route_id, "period": period, "stage_id": stage_id,
                                "stage_pos": stage_pos, "course_id": course_id, "pos": len(assignments) + 1})
    if changed_stages:
        connection.execute(text("SET CONSTRAINTS zg.route_stage_level_key DEFERRED"))
        connection.execute(text("""
            UPDATE zg.route_stage SET level = :level
            WHERE route_id = :id AND period = :period AND stage_id = :stage_id
        """), changed_stages)
        connection.execute(text("SET CONSTRAINTS zg.route_stage_level_key IMMEDIATE"))
    if new_stages:
        connection.execute(text("""
            INSERT INTO zg.route_stage (route_id, period, stage_id, level)
            VALUES (:id, :period, :stage_id, :level)
        """), new_stages)
    if pins and assignments:
        for assignment in assignments:
            assignment["version_id"] = pins.get(assignment["course_id"])
        connection.execute(text("""
            INSERT INTO zg.route_course (route_id, period, pos, course_id, stage_id, stage_pos, course_version_id)
            VALUES (:id, :period, :pos, :course_id, :stage_id, :stage_pos, CAST(:version_id AS uuid))
        """), assignments)
    elif assignments:
        connection.execute(text("""
            INSERT INTO zg.route_course (route_id, period, pos, course_id, stage_id, stage_pos)
            VALUES (:id, :period, :pos, :course_id, :stage_id, :stage_pos)
        """), assignments)
