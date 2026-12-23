"""为路线详情、草稿和发布提供共享路线查询。"""

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.learning.route.storage import route_version_column
from app.learning.route.schemas import RouteCourse, RouteDetail, RouteRelease, RouteStage


ROUTES = """
    SELECT r.route_id, r.name, r.description, r.period, r.status, r.updated_at,
           (SELECT count(*) FROM zg.route_course rc
            WHERE rc.route_id = r.route_id AND rc.period = r.period) AS course_count
    FROM zg.route r
"""


def published_course_versions(connection: Connection, course_ids: list[str]) -> dict[str, dict[str, str]]:
    """读取路线发布时可绑定的最新独立课程版本。

    Args:
        connection: 当前路线发布事务的数据库连接。
        course_ids: 按草稿收集的课程业务编号。

    Returns:
        以课程编号索引的版本编号和发布名称。无版本的课程不在结果中。
    """
    if not connection.scalar(text("SELECT to_regclass('zg.admin_course_version') IS NOT NULL")):
        return {}
    rows = connection.execute(text("""
        SELECT DISTINCT ON (course_id) course_id, version_id::text AS version_id, name
        FROM zg.admin_course_version
        WHERE course_id = ANY(CAST(:ids AS text[])) AND status = 'published'
        ORDER BY course_id, version_number DESC
    """), {"ids": course_ids}).mappings()
    return {row["course_id"]: {"course_version_id": row["version_id"], "name": row["name"]} for row in rows}


def read_route_release(connection: Connection, route_id: str) -> RouteRelease:
    """读取已发布的快照，并区分路线不存在与尚未发布。"""
    row = connection.execute(text("""
        SELECT r.route_id, rel.published_at, rel.published_updated_at, rel.snapshot
        FROM zg.route r
        LEFT JOIN zg.learning_route_release rel ON rel.route_id = r.route_id
        WHERE r.route_id = :id
    """), {"id": route_id}).mappings().one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="路线不存在")
    if row["snapshot"] is None:
        raise HTTPException(status_code=404, detail="路线尚未发布")
    return RouteRelease.model_validate(row)


def read_route(connection: Connection, route_id: str) -> RouteDetail:
    """在调用方的事务中拼装详情，兼容阶段表迁移前的库结构。

    Args:
        connection: 已开启事务的共享库连接。
        route_id: 路线业务编号。

    Returns:
        包含期次、阶段和有序课程的路线详情。

    Raises:
        HTTPException: 路线不存在时返回 404。
        SQLAlchemyError: 查询失败。
        ValidationError: 库内记录不符合响应模型。
    """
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
    pinned = route_version_column(connection)
    version_fields = (
        "rc.course_version_id, v.version_number AS course_version_number, COALESCE(v.name, c.name) AS name"
        if pinned else "c.name"
    )
    version_join = "LEFT JOIN zg.admin_course_version v ON v.version_id = rc.course_version_id" if pinned else ""
    rows = connection.execute(text(f"""
        SELECT s.stage_id, s.level, c.course_id, rc.stage_pos AS pos, {version_fields}
        FROM zg.route_stage s
        LEFT JOIN zg.route_course rc USING (route_id, period, stage_id)
        LEFT JOIN zg.course c ON c.course_id = rc.course_id
        {version_join}
        WHERE s.route_id = :id AND s.period = :period
        ORDER BY CASE s.level WHEN '初阶' THEN 1 WHEN '中阶' THEN 2 WHEN '高阶' THEN 3 END, rc.stage_pos
    """), params).mappings()
    # LEFT JOIN 保留空阶段，先建立阶段再追加实际课程。
    stages: dict[str, RouteStage] = {}
    for row in rows:
        stage_id = row["stage_id"]
        if stage_id not in stages:
            stages[stage_id] = RouteStage(stage_id=stage_id, level=row["level"], courses=[])
        if row["course_id"] is not None:
            stages[stage_id].courses.append(RouteCourse.model_validate(row))
    return RouteDetail(**route, stages=list(stages.values()))
