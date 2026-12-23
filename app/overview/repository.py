"""在共享只读快照内汇总协会概览。"""

from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError

from app.teaching_assistants.repository import statistics as assistant_statistics


def summarize(connection: Connection, school: str | None, camp_year: int | None) -> dict:
    """按院校和参营年度统计同一批成员。

    Args:
        connection: 带语句超时的共享只读事务连接。
        school: 精确匹配的学校名，None 表示不限学校。
        camp_year: 参营年度，None 表示不限年度。

    Returns:
        指标和不可用原因。缺少期次来源时不以全量数据替代期次统计。
    """
    camp_available = connection.scalar(text("""
        SELECT EXISTS (SELECT FROM pg_attribute
            WHERE attrelid = 'zg.account'::regclass AND attname = 'camp_periods' AND NOT attisdropped)
    """))
    if camp_year is not None and not camp_available:
        return {"unavailable": ["camp_periods"]}

    # 两个 SQL 片段由既定表结构决定，筛选值始终通过绑定参数传递。
    camp_member = (
        "CASE WHEN CAST(:camp_year AS integer) IS NULL THEN cardinality(a.camp_periods) > 0 "
        "ELSE CAST(:camp_year AS integer) = ANY(a.camp_periods) END"
        if camp_available else "NULL::boolean"
    )
    members = f"""
        WITH members AS (
            SELECT a.account_id, NULLIF(btrim(m.school), '') AS school,
                   NULLIF(btrim(to_jsonb(a.personal)->>'grade'), '') AS grade,
                   {camp_member} AS camp_member,
                   (a.personal).training_status IN ('训练中', '培训中', '正在培训')
                   AND EXISTS (SELECT FROM zg.account_term t WHERE t.account_id = a.account_id
                               AND t.kind = 'student' AND t.ended_at IS NULL) AS active_student
            FROM zg.account a JOIN zg.member_identity m USING (account_id)
            WHERE (CAST(:school AS text) IS NULL OR NULLIF(btrim(m.school), '') = :school)
        ), scope AS (
            SELECT * FROM members WHERE CAST(:camp_year AS integer) IS NULL OR camp_member
        )
    """
    params = {"school": school, "camp_year": camp_year}
    totals = connection.execute(text(members + """
        SELECT count(*) AS members, count(DISTINCT school) AS schools,
               count(*) FILTER (WHERE active_student) AS active_students,
               count(*) FILTER (WHERE camp_member) AS camp_participants,
               count(*) FILTER (WHERE camp_member AND active_student) AS camp_active_students
        FROM scope s
    """), params).mappings().one()
    school_students = [dict(row) for row in connection.execute(text(members + """
        SELECT school, count(DISTINCT account_id) AS students
        FROM scope WHERE active_student AND school IS NOT NULL
        GROUP BY school ORDER BY students DESC, school
    """), params).mappings()]
    grade_students = [dict(row) for row in connection.execute(text(members + """
        SELECT COALESCE(grade, '未填写年级') AS grade, count(*) AS students
        FROM scope WHERE active_student
        GROUP BY 1 ORDER BY 1
    """), params).mappings()]
    certification_pending = None
    if connection.scalar(text("SELECT to_regclass('zg.certification') IS NOT NULL")):
        try:
            with connection.begin_nested():
                certification_pending = connection.scalar(text(members + """
                    SELECT count(DISTINCT c.certification_id)
                    FROM scope s JOIN zg.certification c ON c.student_id = s.account_id
                    WHERE c.status = 'minister_approved' AND c.submitted_at IS NOT NULL
                """), params)
        except DBAPIError as error:
            if error.connection_invalidated or getattr(error.orig, "sqlstate", None) != "42501":
                raise
    certifications = None
    try:
        # 单独回滚权限错误，让同一只读快照继续查询其他指标。
        with connection.begin_nested():
            certificates = connection.execute(text(members + """
                SELECT c.level, count(DISTINCT c.account_id) AS holders
                FROM scope s JOIN zg.account_certifications c USING (account_id)
                WHERE c.granted IS TRUE GROUP BY c.level
            """), params).mappings().all()
    except DBAPIError as error:
        if error.connection_invalidated or getattr(error.orig, "sqlstate", None) != "42501":
            raise
    else:
        by_level = {row["level"]: row["holders"] for row in certificates}
        certifications = {level: by_level.get(level, 0) for level in ("初阶", "中阶", "高阶", "卓越")}
    versions_available = connection.scalar(text("SELECT to_regclass('zg.admin_course_version') IS NOT NULL"))
    courses = None
    if versions_available:
        courses = [dict(row) for row in connection.execute(text(members + """
            , published AS (
                SELECT c.course_id, c.name FROM zg.course c WHERE EXISTS (
                    SELECT FROM zg.admin_course_version v WHERE v.course_id = c.course_id)
            ), in_progress AS (
                SELECT e.course_id, e.account_id
                FROM scope s JOIN zg.enrollment_data e USING (account_id)
                JOIN published c USING (course_id)
                JOIN zg.task t ON t.course_id = e.course_id AND t.counts_toward_progress
                LEFT JOIN zg.task_progress p ON (p.account_id, p.course_id, p.chapter_id, p.task_id)
                                             = (e.account_id, t.course_id, t.chapter_id, t.task_id)
                WHERE s.active_student
                GROUP BY e.course_id, e.account_id
                HAVING count(*) FILTER (WHERE p.done) BETWEEN 1 AND count(*) - 1
            )
            SELECT c.course_id, c.name, count(p.account_id) AS learners
            FROM published c LEFT JOIN in_progress p USING (course_id)
            GROUP BY c.course_id, c.name ORDER BY learners DESC, c.name, c.course_id LIMIT 100
        """), params).mappings()]
    assistants = assistant_statistics(connection, school, camp_year)
    return {
        **totals,
        'active_assistants': assistants['total'],
        'active_association_assistants': assistants['association'],
        'active_camp_assistants': assistants['camp'],
        "camp_participants": totals["camp_participants"] if camp_available else None,
        "camp_active_students": totals["camp_active_students"] if camp_available else None,
        "school_students": school_students,
        "grade_students": grade_students,
        "certification_pending": certification_pending,
        "certifications": certifications,
        "courses": courses,
        "unavailable": [name for name, available in (
            ("camp_periods", camp_available),
            ("published_courses", versions_available),
            ("certifications", certifications is not None),
            ("certification_pending", certification_pending is not None),
        ) if not available],
    }
