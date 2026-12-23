"""查询共享账号中的助教任期和有效的课程分工。"""
from sqlalchemy import text
from sqlalchemy.engine import Connection


def _available(db: Connection, name: str) -> bool:
    return bool(db.scalar(text("SELECT has_table_privilege(to_regclass(:name), 'SELECT')"), {'name': name}))


def _available_column(db: Connection, table: str, column: str) -> bool:
    return bool(db.scalar(text("""
        SELECT EXISTS (
            SELECT FROM pg_attribute
            WHERE attrelid=to_regclass(:table) AND attname=:column
              AND NOT attisdropped AND has_column_privilege(attrelid, attnum, 'SELECT')
        )
    """), {'table': table, 'column': column}))


_LATEST_CLASSROOMS = """(SELECT classroom_ids FROM zg.admin_assistant_scope_revision s
    WHERE s.term_id=t.term_id ORDER BY revision DESC LIMIT 1)"""
_LATEST_GRADES = """(SELECT grades FROM zg.admin_assistant_scope_revision s
    WHERE s.term_id=t.term_id ORDER BY revision DESC LIMIT 1)"""
_CAMP = f'cardinality({_LATEST_CLASSROOMS}) > 0'


def _assignment_predicates(db: Connection) -> dict[str, str | None]:
    association = []
    if _available(db, 'zg.teaching_assignment'):
        association.append("EXISTS (SELECT FROM zg.teaching_assignment x "
                           "WHERE x.term_id=t.term_id AND x.ended_at IS NULL)")
    if _available_column(db, 'zg.admin_assistant_scope_revision', 'grades'):
        association.append(f'cardinality({_LATEST_GRADES}) > 0')
    return {
        'association': '(' + ' OR '.join(association) + ')' if association else None,
        'camp': _CAMP if _available_column(db, 'zg.admin_assistant_scope_revision', 'classroom_ids') else None,
    }


def statistics(db: Connection, school: str | None = None, camp_year: int | None = None) -> dict:
    """按有效任期去重统计人员、现行分工类别和学校，可限定院校和参营年度。"""
    predicates = _assignment_predicates(db)
    appointments = _available(db, 'zg.admin_assistant_appointment')
    if appointments:
        predicates = {
            name: f"EXISTS (SELECT FROM zg.admin_assistant_appointment ap "
                  f"WHERE ap.term_id=t.term_id AND ap.assistant_type='{name}')"
            for name in ('association', 'camp')
        }
    categories = {name: f'count(DISTINCT t.account_id) FILTER (WHERE {predicate})' if predicate else 'NULL::bigint'
                  for name, predicate in predicates.items()}
    # 年度列由概览确认可用后才带入；该条件表示成员参营范围。
    year_filter = 'AND :camp_year = ANY(a.camp_periods)' if camp_year is not None else ''
    school_name = "NULLIF(btrim(to_jsonb(a.personal)->>'school'), '')"
    return dict(db.execute(text(f"""
        SELECT count(DISTINCT t.account_id) AS total,
               {categories['association']} AS association, {categories['camp']} AS camp,
               COALESCE(array_agg(DISTINCT {school_name}) FILTER (WHERE {school_name} IS NOT NULL),
                        ARRAY[]::text[]) AS schools
        FROM zg.account_term t JOIN zg.account a USING (account_id)
        WHERE t.kind='ta' AND t.ended_at IS NULL
          AND (CAST(:school AS text) IS NULL OR {school_name}=:school) {year_filter}
    """), {'school': school, 'camp_year': camp_year}).mappings().one())


def assignment_source_available(db: Connection, category: str) -> bool:
    """检查所选分工分类的读取来源，避免将缺失误报成零。"""
    return _assignment_predicates(db)[category] is not None


def scope_source_available(db: Connection) -> bool:
    """检查助教分工快照是否可读。"""
    return _available(db, 'zg.admin_assistant_scope_revision')


def page(db: Connection, filters: dict, limit: int, offset: int) -> tuple[list[dict], dict]:
    """在同一只读快照内查询助教分页和任期计数。

    Args:
        db: 只读事务连接。
        filters: 任期、成员及课程标识，姓名搜索词与任期状态。
        limit: 分页大小，额外读取一条用于判断下一页。
        offset: 分页起点。

    Returns:
        助教任期记录和各状态计数。
    """
    filters = {"school": None, "type": None, "year": None, "grade": None, **filters}
    selected_assignment = filters.get('assignment_type')
    assignment_filter = ''
    if selected_assignment:
        predicate = _assignment_predicates(db)[selected_assignment] or 'false'
        assignment_filter = f'AND t.ended_at IS NULL AND ({predicate})'
    classroom_filter = ''
    if filters.get('classroom_id') is not None:
        classroom_filter = f'''
            AND t.ended_at IS NULL AND array_position({_LATEST_CLASSROOMS}, CAST(:classroom_id AS text)) IS NOT NULL
        '''
    grade_filter = ''
    if filters.get('grade') is not None:
        grade_filter = f'''
            AND t.ended_at IS NULL AND array_position({_LATEST_GRADES}, CAST(:grade AS text)) IS NOT NULL
        '''
    appointments = _available(db, 'zg.admin_assistant_appointment')
    appointment_join = 'LEFT JOIN zg.admin_assistant_appointment ap USING (term_id)' if appointments else ''
    category = "CASE t.title WHEN '协会助教' THEN 'association' WHEN '训练营助教' THEN 'camp' END"
    category = f'COALESCE(ap.assistant_type, {category})' if appointments else category
    year = 'ap.camp_year' if appointments else 'NULL::integer'
    has_department = db.scalar(text("""
        SELECT COALESCE((SELECT has_column_privilege(attrelid, attnum, 'SELECT') FROM pg_attribute
            WHERE attrelid='zg.account'::regclass AND attname='职务' AND NOT attisdropped), false)
    """))
    department = '(a."职务").department' if has_department else "NULL::text"
    scope = f"""
        SELECT t.term_id AS assistant_id, t.account_id, COALESCE(a.name, a.username, a.account_id) AS name,
               a.username, (a.personal).school AS school, t.title, t.started_at, t.ended_at,
               NULLIF(to_jsonb(a.personal)->>'grade', '') AS grade,
               NULLIF({department}, '') AS department,
               {category} AS assistant_type, {year} AS camp_year
        FROM zg.account_term t JOIN zg.account a ON a.account_id=t.account_id {appointment_join}
        WHERE t.kind='ta' {assignment_filter} {classroom_filter} {grade_filter}
          AND (CAST(:school AS text) IS NULL OR NULLIF(btrim((a.personal).school), '')=:school)
          AND (CAST(:type AS text) IS NULL OR ({category})=:type)
          AND (CAST(:year AS integer) IS NULL OR {year}=:year)
          AND (CAST(:account_id AS text) IS NULL OR t.account_id=:account_id)
          AND (CAST(:assistant_id AS text) IS NULL OR t.term_id=:assistant_id)
          AND (:q='' OR strpos(lower(COALESCE(a.name,'')),lower(:q))>0
                     OR strpos(lower(COALESCE(a.username,'')),lower(:q))>0)
          AND (CAST(:course_id AS text) IS NULL OR EXISTS (
              SELECT FROM zg.teaching_assignment x WHERE x.term_id=t.term_id
                  AND x.course_id=:course_id AND x.ended_at IS NULL AND t.ended_at IS NULL))
    """
    counts = db.execute(text(f"""
        SELECT count(*) FILTER (WHERE ended_at IS NULL) AS active,
               count(*) FILTER (WHERE ended_at IS NOT NULL) AS ended FROM ({scope}) selected
    """), filters).mappings().one()
    records = db.execute(text(f"""
        SELECT selected.*, ARRAY(SELECT x.course_id FROM zg.teaching_assignment x
           WHERE x.term_id=selected.assistant_id AND x.ended_at IS NULL AND selected.ended_at IS NULL
           ORDER BY x.course_id) AS active_course_ids
        FROM ({scope}) selected
        WHERE :state='all' OR (:state='active' AND ended_at IS NULL) OR (:state='ended' AND ended_at IS NOT NULL)
        ORDER BY started_at DESC NULLS LAST, assistant_id LIMIT :fetch OFFSET :offset
    """), {**filters, "fetch": limit + 1, "offset": offset}).mappings().all()
    return [dict(row) for row in records], dict(counts)
