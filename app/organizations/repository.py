"""按成员档案和当前任期读取组织索引。"""
from sqlalchemy import text
from sqlalchemy.engine import Connection

DEPARTMENT = '(a."职务").department'


def camp_source(connection: Connection) -> bool:
    """检查账号档案是否提供训练营期次。"""
    return connection.scalar(text("""SELECT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = 'zg.account'::regclass
          AND attname = 'camp_periods' AND NOT attisdropped AND atttypid = 'integer[]'::regtype
    )"""))


def directory(connection: Connection, kind: str | None, year: int | None) -> dict:
    """列出有成员记录的部门和年份。

    Args:
        connection: 共享库只读事务连接。
        kind: 按部门或训练营类型筛选。
        year: 指定训练营期次。

    Returns:
        组织列表及训练营来源的可用性。
    """
    available = camp_source(connection)
    items = []
    if kind != 'camp' and year is None:
        rows = connection.execute(text(f"""
            SELECT {DEPARTMENT} AS name, count(*) AS member_count FROM zg.account a
            WHERE NULLIF(btrim({DEPARTMENT}), '') IS NOT NULL GROUP BY 1 ORDER BY 1
        """)).mappings()
        items.extend(dict(row, organization_id='department:' + row['name'], kind='department', camp_year=None)
                     for row in rows)
    if kind != 'department' and available:
        rows = connection.execute(text("""
            SELECT y.year, count(DISTINCT a.account_id) AS member_count
            FROM zg.account a CROSS JOIN LATERAL unnest(a.camp_periods) AS y(year)
            WHERE y.year BETWEEN 1900 AND 9999 AND (CAST(:year AS int) IS NULL OR y.year = :year)
            GROUP BY y.year ORDER BY y.year DESC
        """), {'year': year}).mappings()
        items.extend(dict(organization_id=f"camp:{row['year']}", kind='camp', camp_year=row['year'],
                          name=f"{row['year']} 年训练营", member_count=row['member_count']) for row in rows)
    return {'items': items, 'camp_source_available': available}


TRAINING = """CASE to_jsonb(a.personal)->>'training_status'
    WHEN '训练中' THEN 'active' WHEN '培训中' THEN 'active' WHEN '正在培训' THEN 'active'
    WHEN '退出培训' THEN 'withdrawn' WHEN '退出训练' THEN 'withdrawn' END"""


def members(connection: Connection, kind: str, key: str | int, filters: dict,
            offset: int, limit: int, groups_available: bool) -> tuple[dict, list[dict]]:
    """从同一组织范围读取统计和筛选后的一页成员。"""
    department = kind == 'department'
    condition = f'{DEPARTMENT} = :key' if department else ':key = ANY(a.camp_periods)'
    titles = "ARRAY[]::text[]"
    duties = "ARRAY[]::text[]"
    if department:
        titles = """ARRAY(SELECT DISTINCT t.title FROM zg.account_term t
            WHERE t.account_id = a.account_id AND t.department_at_start = :key
              AND t.ended_at IS NULL AND t.kind IN ('department_head','department_officer') ORDER BY t.title)"""
        duties = """ARRAY(SELECT DISTINCT concat_ws(' · ', t.department_at_start, t.title) FROM zg.account_term t
            WHERE t.account_id = a.account_id AND t.department_at_start <> :key
              AND t.ended_at IS NULL AND t.kind IN ('department_head','department_officer') ORDER BY 1)"""
    leader = "EXISTS (SELECT FROM zg.admin_camp_group g WHERE g.camp_year=:key AND g.leader_account_id=a.account_id)"
    role = f"CASE WHEN {leader} THEN 'leader' ELSE 'student' END" if groups_available else 'NULL::text'
    scope = f"""WITH roster AS (
        SELECT a.account_id, a.username, (a.personal).name AS name, NULLIF(btrim((a.personal).school), '') AS school,
               NULLIF(btrim(to_jsonb(a.personal)->>'grade'), '') AS grade, {titles} AS titles, {duties} AS duties,
               {TRAINING} AS training_status, {role} AS camp_role
        FROM zg.account a WHERE {condition}
    ), matched AS (SELECT * FROM roster
        WHERE (:q = '' OR strpos(lower(COALESCE(name, '')), lower(:q)) > 0
               OR strpos(lower(COALESCE(username, '')), lower(:q)) > 0 OR strpos(lower(account_id), lower(:q)) > 0)
          AND (CAST(:school AS text) IS NULL OR school = :school)
          AND (CAST(:grade AS text) IS NULL OR grade = :grade)
          AND (CAST(:training_status AS text) IS NULL OR training_status = :training_status)
          AND (CAST(:camp_role AS text) IS NULL OR camp_role = :camp_role)
    ) """
    params = {**filters, 'key': key, 'limit': limit, 'offset': offset}
    stats = connection.execute(text(scope + """
        SELECT count(*) AS member_count, count(*) FILTER (WHERE training_status='active') AS active_count,
               count(DISTINCT school) AS school_count, (SELECT count(*) FROM matched) AS matched_count FROM roster
    """), params).mappings().one()
    rows = connection.execute(text(scope + 'SELECT * FROM matched ORDER BY account_id LIMIT :limit OFFSET :offset'),
                              params).mappings()
    return dict(stats), [dict(row) for row in rows]


def department_revision(connection: Connection, department: str) -> str:
    """计算完整部门名单及有效职务的版本。

    Args:
        connection: 持有一致快照或部门写锁的连接。
        department: 档案中的部门名称。

    Returns:
        与筛选和分页无关的版本标记。
    """
    return connection.scalar(text(f"""
        SELECT encode(sha256(convert_to(COALESCE(jsonb_agg(
            jsonb_build_array(a.account_id, t.term_id, t.kind, t.title)
            ORDER BY a.account_id, t.term_id), '[]'::jsonb)::text, 'UTF8')), 'hex')
        FROM zg.account a
        LEFT JOIN zg.account_term t ON t.account_id = a.account_id
            AND t.department_at_start = :department AND t.ended_at IS NULL
            AND t.kind IN ('department_head', 'department_officer')
        WHERE {DEPARTMENT} = :department
    """), {'department': department})
