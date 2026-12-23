"""在共享库只读事务中按报名版本汇总完成情况。"""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.engine import Connection


def summarize(connection: Connection, *, school: str | None, route_id: str | None,
              version_id: UUID | None, camp_year: int | None, offset: int, limit: int) -> tuple[list[dict], list[str]]:
    """读取同一筛选范围内的报名与完成计数。

    Args:
        connection: 已开启的共享只读事务。
        school: 精确匹配的学校。
        route_id: 学员当前路线 ID。
        version_id: 报名绑定的课程版本。
        camp_year: 成员档案记录的参营期次。
        offset: 分组分页偏移。
        limit: 查询的分组上限。

    Returns:
        汇总行和缺失的数据源标识。指定的筛选来源缺失时返回空行。
    """
    sources = connection.execute(text("""
        SELECT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'zg.account'::regclass
                    AND attname = 'camp_periods' AND NOT attisdropped AND atttypid = 'integer[]'::regtype) AS camp,
               to_regclass('zg.admin_course_version') IS NOT NULL AND
               EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'zg.enrollment_data'::regclass
                    AND attname = 'admin_course_version_id' AND NOT attisdropped) AS version
    """)).mappings().one()
    unavailable = [name for name, available in (
        ('camp_periods', sources['camp']), ('enrollment_version', sources['version'])
    ) if not available]
    if (camp_year is not None and not sources['camp']) or (version_id is not None and not sources['version']):
        return [], unavailable

    camp_filter = 'AND :camp_year = ANY(a.camp_periods)' if camp_year is not None else ''
    version_filter = 'AND e.admin_course_version_id = :version_id' if version_id is not None else ''
    version_columns = 'v.version_id, v.version_number, COALESCE(v.name, c.name)' if sources['version'] else (
        'NULL::uuid AS version_id, NULL::bigint AS version_number, c.name'
    )
    version_join = ('LEFT JOIN zg.admin_course_version v ON (v.course_id, v.version_id) = '
                    '(e.course_id, e.admin_course_version_id)') if sources['version'] else ''
    rows = connection.execute(text(f"""
        SELECT e.course_id, {version_columns} AS name, count(*) AS enrolled,
               count(*) FILTER (WHERE e.completed IS TRUE) AS completed
        FROM zg.enrollment_data e
        JOIN zg.account a USING (account_id)
        JOIN zg.course c USING (course_id)
        {version_join}
        WHERE (CAST(:school AS text) IS NULL OR NULLIF(btrim((a.personal).school), '') = :school)
          AND (CAST(:route_id AS text) IS NULL OR a.route_id = :route_id)
          {camp_filter} {version_filter}
        GROUP BY 1, 2, 3, 4
        ORDER BY e.course_id, version_number DESC NULLS LAST, version_id
        LIMIT :limit OFFSET :offset
    """), dict(school=school, route_id=route_id, version_id=version_id, camp_year=camp_year,
               offset=offset, limit=limit)).mappings()
    return [dict(row) for row in rows], unavailable
