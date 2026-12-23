"""在同一事务维护部门归属与正式任期。"""

from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.members.mutations import write_connection
from app.organizations.repository import DEPARTMENT, department_revision
from app.organizations.schemas import DepartmentBatch, DepartmentBatchResult, SafeText

router = APIRouter(prefix='/api/auth/departments', tags=['organizations'], route_class=AuthRoute)
def apply_department_changes(connection: Connection, department: str, batch: DepartmentBatch) -> DepartmentBatchResult:
    """锁定部门及目标账号后应用一整批调整。

    Args:
        connection: 部门写入事务。
        department: 既有部门名称。
        batch: 完整部门版本与变更项。

    Returns:
        写入后版本及已更新和未变化的账号。

    Raises:
        HTTPException: 部门或账号不存在，或名单版本和操作前提冲突。
    """
    params = {'department': department, 'ids': [item.account_id for item in batch.changes]}
    connection.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('admin.department:' || :department, 0))"),
                       params)
    accounts = dict(connection.execute(text(f"""
        SELECT a.account_id, {DEPARTMENT} AS department FROM zg.account a
        WHERE {DEPARTMENT} = :department OR a.account_id = ANY(CAST(:ids AS text[]))
        ORDER BY a.account_id FOR UPDATE
    """), params).tuples().all())
    if department not in accounts.values():
        raise HTTPException(404, '部门不存在')
    if department_revision(connection, department) != batch.expected_revision:
        raise HTTPException(409, '部门名单已变化，请重新读取')
    if not set(params['ids']).issubset(accounts):
        raise HTTPException(404, '提交的成员不存在')
    terms = {key: [] for key in params['ids']}
    for row in connection.execute(text("""
        SELECT term_id, account_id, kind::text AS kind, title, department_at_start AS department
        FROM zg.account_term WHERE account_id = ANY(CAST(:ids AS text[])) AND ended_at IS NULL
          AND kind IN ('department_head', 'department_officer')
        ORDER BY account_id, term_id FOR UPDATE
    """), params).mappings():
        terms[row['account_id']].append(row)
    updated, unchanged = [], []
    for change in batch.changes:
        key = change.account_id
        current = accounts[key]
        active = terms[key]
        if change.action == 'add' and current not in (None, '', department):
            raise HTTPException(409, '不能直接从其他部门转入成员')
        if change.action != 'add' and current != department:
            raise HTTPException(409, '成员不属于目标部门')
        if any(row['department'] != department for row in active):
            raise HTTPException(409, '成员存在其他部门的有效职务')
        target_department = None if change.action == 'remove' else department
        target_duty = [] if change.role in (None, 'member') else [(change.role, change.title)]
        duties_changed = [(row['kind'], row['title']) for row in active] != target_duty
        if current == target_department and not duties_changed:
            unchanged.append(key)
            continue
        if active and duties_changed:
            connection.execute(text("""
                UPDATE zg.account_term SET ended_at = clock_timestamp()
                WHERE term_id = ANY(CAST(:terms AS text[]))
            """), {'terms': [row['term_id'] for row in active]})
        if current != target_department:
            connection.execute(text('UPDATE zg.account SET "职务".department = :department WHERE account_id = :id'),
                               {'department': target_department, 'id': key})
        if target_duty and duties_changed:
            connection.execute(text("""
                INSERT INTO zg.account_term (term_id, account_id, kind, department_at_start,
                                             title, started_at, legacy_start_unknown)
                VALUES (:term, :id, CAST(:kind AS zg.acct_duty_kind), :department, :title, clock_timestamp(), false)
            """), {'term': str(uuid4()), 'id': key, 'kind': change.role, 'department': department,
                   'title': change.title})
        updated.append(key)
    return DepartmentBatchResult(revision=department_revision(connection, department),
                                 updated_account_ids=updated, unchanged_account_ids=unchanged)


@router.patch('/{department_id:path}/members', summary='批量调整部门成员和职务', responses={
    403: {'description': '权限或来源不符'}, 404: {'description': '部门或成员不存在'},
    409: {'description': '版本或成员归属冲突'}, 503: {'description': '成员写入暂不可用'},
})
def update_department_members(request: Request, admin: Admin, department_id: SafeText,
                              batch: DepartmentBatch) -> DepartmentBatchResult:
    """校验管理权限并原子提交部门成员调整。

    Args:
        request: 当前请求，含可信来源信息。
        admin: 已认证的后台管理员。
        department_id: 组织索引返回的部门 ID。
        batch: 预期版本和成员最终状态。

    Returns:
        部门的新版本和批次结果。
    """
    prefix, _, department = department_id.partition(':')
    if prefix != 'department' or not department.strip():
        raise HTTPException(404, '部门不存在')
    with write_connection(request, admin) as connection:
        return apply_department_changes(connection, department, batch)
