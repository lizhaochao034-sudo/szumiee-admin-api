"""读取共享库中已被学习模块使用的成员档案。"""

from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError

from app.learning.common import MAX_OFFSET
from app.members.affiliation import CAMP_DEPARTMENTS, DEPARTMENT, IDENTITIES
from app.members.schemas import MemberDetail, MemberPage, MemberQuery, MemberSummary

# 复用既有成员目录的数据来源，避免用后台账号或培养登录账号推断成员身份。
_PROFILE = f"""
    SELECT a.account_id, a.username, COALESCE(NULLIF(a.name, ''), a.username) AS name,
           COALESCE(NULLIF(m.school, ''), NULLIF(p.profile->>'school', '')) AS school,
           NULLIF(p.profile->>'grade', '') AS grade,
           {DEPARTMENT} AS department, {CAMP_DEPARTMENTS} AS camp_departments,
           {IDENTITIES} AS roles,
           CASE p.profile->>'training_status'
               WHEN '训练中' THEN 'active' WHEN '培训中' THEN 'active' WHEN '正在培训' THEN 'active'
               WHEN '退出培训' THEN 'withdrawn' WHEN '退出训练' THEN 'withdrawn'
           END AS training_status,
           COALESCE(ast.status, CASE WHEN cardinality(a.camp_periods)>0
               THEN 'non_association' ELSE 'in_association' END) AS association_status
"""
_FROM = """
    FROM zg.account a
    CROSS JOIN LATERAL (SELECT to_jsonb(a.personal) AS profile) p
    JOIN zg.member_identity m ON m.account_id = a.account_id
    LEFT JOIN zg.admin_association_membership ast ON ast.account_id=a.account_id
"""
_MATCHED = "WITH members AS (" + _PROFILE + _FROM + """
    ), matched AS (SELECT * FROM members
    WHERE (:q = '' OR strpos(lower(name), lower(:q)) > 0 OR strpos(lower(username), lower(:q)) > 0)
      AND (CAST(:school AS text) IS NULL OR school = :school)
      AND (CAST(:identity AS text) IS NULL OR :identity = ANY(roles))
      AND (CAST(:training_status AS text) IS NULL OR training_status = :training_status)
      AND (CAST(:association_status AS text) IS NULL OR association_status = :association_status)
      AND (CAST(:grade AS text) IS NULL OR grade = :grade)
      AND (CAST(:department AS text) IS NULL OR department = :department OR :department = ANY(camp_departments))
    )
"""
_COUNT = text(_MATCHED + "SELECT count(*) FROM matched")
_LIST = text(_MATCHED + "SELECT * FROM matched ORDER BY username, account_id LIMIT :fetch OFFSET :offset")
_DETAIL = text(_PROFILE + """
    , a.xmin::text AS revision, NULLIF(p.profile->>'major', '') AS major,
      NULLIF(p.profile->>'student_number', '') AS student_number,
      NULLIF(p.profile->>'avatar', '') AS avatar_url,
      COALESCE(NULLIF(m.engineer_level, ''), NULLIF(p.profile->>'engineer_level', '')) AS engineer_level,
      ARRAY(SELECT DISTINCT concat_ws(' · ', t.department_at_start, t.title)
            FROM zg.account_term t WHERE t.account_id = a.account_id AND t.ended_at IS NULL
              AND t.kind IN ('department_head', 'department_officer') AND t.department_at_start IS NOT NULL
            ORDER BY 1) AS department_duties,
      NULL::integer[] AS camp_years
""" + _FROM + " WHERE a.account_id = :account_id")


def list_members(connection: Connection, query: MemberQuery) -> MemberPage:
    """按固定顺序返回满足组合条件的成员。

    Args:
        connection: 当前请求的共享库只读事务连接。
        query: 筛选和分页条件。

    Returns:
        成员摘要和可用的下一页偏移量。
    """
    params = query.model_dump(exclude={"limit"})
    matched_count = connection.execute(_COUNT, params).scalar_one()
    rows = connection.execute(_LIST, {**params, "fetch": query.limit + 1}).mappings().all()
    next_offset = query.offset + query.limit
    return MemberPage(
        matched_count=matched_count,
        items=[MemberSummary.model_validate(row) for row in rows[:query.limit]],
        next_offset=next_offset if len(rows) > query.limit and next_offset <= MAX_OFFSET else None,
    )


def get_member(connection: Connection, account_id: str) -> MemberDetail | None:
    """按业务账号 ID 查询成员详情。

    Args:
        connection: 当前请求的共享库只读事务连接。
        account_id: 成员档案在共享业务库的文本主键。

    Returns:
        对应成员档案，找不到时为 None。
    """
    row = connection.execute(_DETAIL, {"account_id": account_id}).mappings().one_or_none()
    if row is None:
        return None
    member = MemberDetail.model_validate(row)
    _add_learning_context(connection, member)
    return member


def update_association_status(connection: Connection, account_id: str, status: str,
                              expected_revision: str, actor_id: str) -> MemberDetail:
    """保存协会关系状态，并在写事务内读取完整成员详情。"""
    # 协会状态存于关联表。原值写回推进成员的 xmin，两个入口共享同一版本校验。
    updated = connection.scalar(text("""
        UPDATE zg.account SET personal = personal
        WHERE account_id=:account_id AND xmin::text=:revision
        RETURNING account_id
    """), {"account_id": account_id, "revision": expected_revision})
    if updated is None:
        if get_member(connection, account_id) is None:
            from fastapi import HTTPException
            raise HTTPException(404, "成员不存在")
        from fastapi import HTTPException
        raise HTTPException(409, "成员档案已变化，请重新读取")
    connection.execute(text("""
        INSERT INTO zg.admin_association_membership (account_id, status, updated_by)
        VALUES (:account_id, :status, :actor_id)
        ON CONFLICT (account_id) DO UPDATE SET status=EXCLUDED.status,
            updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()
    """), {"account_id": account_id, "status": status, "actor_id": actor_id})
    member = get_member(connection, account_id)
    assert member is not None
    return member


def _add_learning_context(connection: Connection, member: MemberDetail) -> None:
    params = {'account_id': member.account_id}
    # 扩展来源未授权或旧库缺表时保留基本档案。
    optional = {'42P01', '42703', '42501'}
    try:
        with connection.begin_nested():
            member.camp_years = connection.scalar(text("""
                SELECT ARRAY(SELECT DISTINCT y FROM unnest(a.camp_periods) AS y
                    WHERE y BETWEEN 1900 AND 9999 ORDER BY y DESC)
                FROM zg.account a WHERE a.account_id=:account_id
            """), params)
    except DBAPIError as error:
        if error.connection_invalidated or getattr(error.orig, 'sqlstate', None) not in optional:
            raise
    try:
        with connection.begin_nested():
            member.current_course = connection.scalar(text("""
                WITH courses AS (
                    SELECT c.name, e.completed FROM zg.enrollment_data e JOIN zg.course c USING (course_id)
                    WHERE e.account_id=:account_id
                ), candidates AS (
                    SELECT name FROM courses WHERE completed IS FALSE OR (SELECT count(*) FROM courses)=1
                ) SELECT CASE WHEN count(*)=1 THEN min(name) END FROM candidates
            """), params)
    except DBAPIError as error:
        if error.connection_invalidated or getattr(error.orig, 'sqlstate', None) not in optional:
            raise
    try:
        with connection.begin_nested():
            member.camp_groups = [dict(row) for row in connection.execute(text("""
                SELECT gm.camp_year AS year, g.name, COALESCE(g.leader_account_id=gm.account_id, false) AS is_leader
                FROM zg.admin_camp_group_member gm JOIN zg.admin_camp_group g USING (camp_year, group_id)
                WHERE gm.account_id=:account_id ORDER BY gm.camp_year DESC, g.name
            """), params).mappings()]
    except DBAPIError as error:
        if error.connection_invalidated or getattr(error.orig, 'sqlstate', None) not in optional:
            raise
