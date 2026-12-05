"""为路线详情、草稿和发布提供共享路线查询。"""

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.learning.route_schemas import RouteCourse, RouteDetail, RouteStage


ROUTES = """
    SELECT r.route_id, r.name, r.description, r.period, r.status, r.updated_at,
           (SELECT count(*) FROM zg.route_course rc
            WHERE rc.route_id = r.route_id AND rc.period = r.period) AS course_count
    FROM zg.route r
"""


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
    rows = connection.execute(text("""
        SELECT s.stage_id, s.level, c.course_id, c.name, rc.stage_pos AS pos
        FROM zg.route_stage s
        LEFT JOIN zg.route_course rc USING (route_id, period, stage_id)
        LEFT JOIN zg.course c ON c.course_id = rc.course_id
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
