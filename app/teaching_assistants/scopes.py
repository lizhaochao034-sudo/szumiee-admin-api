"""读取并原子替换助教当前分工。"""

from hashlib import sha256
from json import dumps
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.members.mutations import MemberID, write_connection
from app.organizations.repository import camp_source
from app.teaching_assistants.schemas import Scope, ScopeResult, ScopeUpdate

router = APIRouter(prefix='/api/auth/teaching-assistants', tags=['teaching-assistants'], route_class=AuthRoute)


def scopes_available(connection: Connection) -> bool:
    """判断分工扩展迁移是否已部署。"""
    return bool(connection.scalar(text("SELECT to_regclass('zg.admin_assistant_scope_revision') IS NOT NULL")))


def resolve_names(connection: Connection, course_ids: list[str], classroom_ids: list[str]) -> dict[str, dict]:
    """批量补课程名、课程所属路线名与教室名，避免逐条任期查询。

    Args:
        connection: 当前读取快照或写事务。
        course_ids: 需要命名的课程标识。
        classroom_ids: 需要命名的教室标识。

    Returns:
        以 course_names、course_routes、classroom_names 为键的命名字典。
    """
    names: dict[str, dict] = {'course_names': {}, 'course_routes': {}, 'classroom_names': {}}
    if course_ids:
        for row in connection.execute(text(
            'SELECT course_id, name FROM zg.course WHERE course_id = ANY(CAST(:ids AS text[]))'
        ), {'ids': course_ids}).mappings():
            names['course_names'][row['course_id']] = row['name']
        for row in connection.execute(text("""
            SELECT rc.course_id, r.name FROM zg.route_course rc
            JOIN zg.route r ON r.route_id = rc.route_id
            WHERE rc.course_id = ANY(CAST(:ids AS text[])) AND r.status <> 'archived'
            ORDER BY rc.course_id, rc.pos
        """), {'ids': course_ids}).mappings():
            routes = names['course_routes'].setdefault(row['course_id'], [])
            if row['name'] not in routes:
                routes.append(row['name'])
    if classroom_ids:
        for row in connection.execute(text(
            'SELECT classroom_id, name FROM zg.classroom WHERE classroom_id = ANY(CAST(:ids AS text[]))'
        ), {'ids': classroom_ids}).mappings():
            names['classroom_names'][row['classroom_id']] = row['name']
    return names


def read_scopes(connection: Connection, course_ids_by_term: dict[str, list[str]]) -> dict[str, tuple[int, ScopeResult]]:
    """批量组合课程分工、非课程范围及版本。

    Args:
        connection: 当前读取快照或写事务。
        course_ids_by_term: 在任助教任期和现行课程 ID。

    Returns:
        按任期标识索引的存储序号及对外分工结果。
    """
    if not course_ids_by_term:
        return {}
    latest = connection.execute(text("""
        SELECT DISTINCT ON (term_id) term_id, revision, route_ids, grades, classroom_ids
        FROM zg.admin_assistant_scope_revision WHERE term_id = ANY(CAST(:terms AS text[]))
        ORDER BY term_id, revision DESC
    """), {'terms': list(course_ids_by_term)}).mappings()
    saved = {row['term_id']: row for row in latest}
    courses = sorted({course for values in course_ids_by_term.values() for course in values})
    classrooms = sorted({room for row in saved.values() for room in (row['classroom_ids'] or [])})
    names = resolve_names(connection, courses, classrooms)
    results = {}
    for term, course_ids in course_ids_by_term.items():
        row = saved.get(term)
        generation = row['revision'] if row else 0
        scope = {name: sorted(row[name]) if row else [] for name in ('route_ids', 'grades', 'classroom_ids')}
        scope['course_ids'] = sorted(course_ids)
        token = sha256(dumps([term, generation, scope], sort_keys=True).encode()).hexdigest()
        results[term] = generation, ScopeResult(assistant_id=term, revision=token, **scope, **names)
    return results


def validate_targets(connection: Connection, scope: Scope) -> None:
    """检查分工对象是否存在，课程和路线必须尚未归档。

    Args:
        connection: 成员专用写事务。
        scope: 待保存的完整分工。

    Raises:
        HTTPException: 指定分工对象不存在或已归档。
    """
    # 只在函数缺失时沿用旧锁。执行失败必须回滚，避免绕过拆分后的权限。
    locks = connection.execute(text("""
        SELECT to_regprocedure('zg.zg5175_lock_scope_courses(text[])') IS NOT NULL AS courses,
               to_regprocedure('zg.zg5175_lock_scope_routes(text[])') IS NOT NULL AS routes,
               to_regprocedure('zg.zg5175_lock_scope_classrooms(text[])') IS NOT NULL AS classrooms
    """)).one()
    checks = (
        (
            scope.course_ids,
            'SELECT * FROM zg.zg5175_lock_scope_courses(CAST(:ids AS text[]))' if locks.courses else (
                "SELECT course_id FROM zg.course WHERE course_id = ANY(:ids) AND status <> 'archived' "
                "ORDER BY course_id FOR SHARE"
            ),
            '课程',
        ),
        (
            scope.route_ids,
            'SELECT * FROM zg.zg5175_lock_scope_routes(CAST(:ids AS text[]))' if locks.routes else (
                "SELECT route_id FROM zg.route WHERE route_id = ANY(:ids) AND status <> 'archived' "
                "ORDER BY route_id FOR SHARE"
            ),
            '路线',
        ),
        (
            scope.classroom_ids,
            'SELECT * FROM zg.zg5175_lock_scope_classrooms(CAST(:ids AS text[]))' if locks.classrooms else (
                'SELECT classroom_id FROM zg.classroom WHERE classroom_id = ANY(:ids) '
                'ORDER BY classroom_id FOR KEY SHARE'
            ),
            '教室',
        ),
        (scope.grades, 'SELECT DISTINCT (personal).grade FROM zg.account WHERE (personal).grade = ANY(:ids)', '年级'),
    )
    for ids, query, label in checks:
        if ids and set(connection.scalars(text(query), {'ids': ids})) != set(ids):
            raise HTTPException(409, f'{label}范围无效，请刷新可选项')


def register_kind(connection: Connection, term_id: str, account_id: str, actor: str,
                  update: ScopeUpdate) -> bool:
    """登记或切换任命类别，并清空与新类别不兼容的分工范围。

    Args:
        connection: 成员专用写事务。
        term_id: 助教任期标识。
        account_id: 成员账号。
        actor: 发起变更的管理员标识。
        update: 携带类别与期次的保存请求；切换类别时就地清空旧类别范围。

    Returns:
        是否新增或改变了任命类别或训练营期次。

    Raises:
        HTTPException: 任命缺失、类别资格不足或成员不符合该类别要求。
    """
    if update.kind is None:
        return False
    if not connection.scalar(text("SELECT to_regclass('zg.admin_assistant_appointment') IS NOT NULL")):
        raise HTTPException(503, '助教任命数据源暂不可用')
    row = connection.execute(text("""
        SELECT assistant_type, camp_year FROM zg.admin_assistant_appointment
        WHERE term_id = :term FOR UPDATE
    """), {'term': term_id}).mappings().one_or_none()
    current_kind = row['assistant_type'] if row else None
    current_year = row['camp_year'] if row else None
    year = None
    if update.kind == 'camp':
        year = update.camp_year if update.camp_year is not None else current_year
        if year is None:
            raise HTTPException(409, '训练营助教必须指定期次')
        if not camp_source(connection):
            raise HTTPException(503, '训练营成员期次来源暂不可用')
        if not connection.scalar(text("""
            SELECT :year = ANY(a.camp_periods) FROM zg.account a WHERE a.account_id = :account
        """), {'year': year, 'account': account_id}):
            raise HTTPException(409, '助教不在指定训练营期次名单内')
    else:
        department = connection.scalar(text("""
            SELECT NULLIF(btrim((a."职务").department), '') FROM zg.account a WHERE a.account_id = :account
        """), {'account': account_id})
        if department is None:
            raise HTTPException(409, '助教没有当前协会部门归属')
    if current_kind is not None and current_kind != update.kind:
        # 切换类别时清空旧类别专属范围，避免协会课程与训练营教室同时残留。
        if update.kind == 'camp':
            update.course_ids = []
            update.route_ids = []
            update.grades = []
        else:
            update.classroom_ids = []
            update.camp_year = None
    if row is None:
        connection.execute(text("""
            INSERT INTO zg.admin_assistant_appointment (term_id, assistant_type, camp_year, admin_id)
            VALUES (:term, :kind, :year, :actor)
        """), {'term': term_id, 'kind': update.kind, 'year': year, 'actor': actor})
        return True
    if current_kind != update.kind or current_year != year:
        connection.execute(text("""
            UPDATE zg.admin_assistant_appointment SET assistant_type = :kind, camp_year = :year
            WHERE term_id = :term
        """), {'kind': update.kind, 'year': year, 'term': term_id})
        return True
    return False


def replace_scope(connection: Connection, assistant_id: str, actor: str, update: ScopeUpdate) -> ScopeResult:
    """锁定成员和任期，校验版本后原子替换分工。

    Args:
        connection: 成员专用写事务。
        assistant_id: 助教任期标识。
        actor: 发起变更的管理员标识。
        update: 完整目标范围和预期版本。

    Returns:
        已保存的当前分工。

    Raises:
        HTTPException: 缺迁移、任期不存在、任期已结束或版本失效。
    """
    if not scopes_available(connection):
        raise HTTPException(503, '助教分工数据源暂不可用')
    params = {'term': assistant_id}
    account = connection.scalar(text("""
        SELECT a.account_id FROM zg.account a JOIN zg.account_term t USING (account_id)
        WHERE t.term_id=:term AND t.kind='ta' FOR UPDATE OF a
    """), params)
    if account is None:
        raise HTTPException(404, '助教任期不存在')
    term = connection.execute(text("""
        SELECT ended_at FROM zg.account_term WHERE term_id=:term FOR UPDATE
    """), params).one()
    if term.ended_at is not None:
        raise HTTPException(409, '助教任期已结束')
    current_ids = list(connection.scalars(text("""
        SELECT course_id FROM zg.teaching_assignment WHERE term_id=:term AND ended_at IS NULL
        ORDER BY course_id FOR UPDATE
    """), params))
    generation, current = read_scopes(connection, {assistant_id: current_ids})[assistant_id]
    if current.revision != update.expected_revision:
        raise HTTPException(409, '助教分工已变化，请刷新后再提交')
    changed_kind = register_kind(connection, assistant_id, account, actor, update)
    target = Scope.model_validate(update.model_dump(exclude={'expected_revision', 'kind', 'camp_year'}))
    if not changed_kind and target.model_dump() == current.model_dump(include=set(Scope.model_fields)):
        return current
    validate_targets(connection, target)
    new_ids = sorted(set(target.course_ids) - set(current_ids))
    dropped = sorted(set(current_ids) - set(target.course_ids))
    clock = connection.scalar(text('SELECT clock_timestamp()'))
    if dropped:
        connection.execute(text("""
            UPDATE zg.teaching_assignment SET ended_at=:clock
            WHERE term_id=:term AND course_id=ANY(:ids) AND ended_at IS NULL
        """), {**params, 'ids': dropped, 'clock': clock})
    if new_ids:
        connection.execute(text("""
            INSERT INTO zg.teaching_assignment (teaching_assignment_id, term_id, account_id, course_id,
                                                kind, started_at, legacy_start_unknown)
            VALUES (:id,:term,:account,:course,'ta',:clock,false)
        """), [{**params, 'id': str(uuid4()), 'account': account, 'course': course, 'clock': clock}
               for course in new_ids])
    connection.execute(text("""
        INSERT INTO zg.admin_assistant_scope_revision (term_id, revision, route_ids, grades, classroom_ids, admin_id)
        VALUES (:term,:generation,:route_ids,:grades,:classroom_ids,:actor)
    """), {**params, **target.model_dump(), 'generation': generation + 1, 'actor': actor})
    return read_scopes(connection, {assistant_id: target.course_ids})[assistant_id][1]


@router.put('/{assistant_id:path}/assignments', summary='整体保存助教分工', responses={
    403: {'description': '权限、请求来源或写开关不符'}, 404: {'description': '助教任期不存在'},
    409: {'description': '任期结束、版本失效或目标无效'}, 503: {'description': '分工数据源暂不可用'},
})
def update_scope(request: Request, admin: Admin, assistant_id: MemberID, body: ScopeUpdate) -> ScopeResult:
    """保存指定助教任期的最新分工。

    Args:
        request: 提供可信来源校验信息的请求。
        admin: 已认证的管理员。
        assistant_id: 助教目录返回的任期标识。
        body: 预期版本、四类完整范围及可选的任命类别。

    Returns:
        保存后的分工及最新版本。
    """
    with write_connection(request, admin) as connection:
        return replace_scope(connection, assistant_id, admin.id, body)
