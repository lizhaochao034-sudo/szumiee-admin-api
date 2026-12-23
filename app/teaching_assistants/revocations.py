"""记录助教撤任原因并保留历史任期与课程分工。"""

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.members.mutations import write_connection
from app.teaching_assistants.schemas import RevocationBatch, RevocationItem, RevocationResult

router = APIRouter(prefix='/api/auth', tags=['teaching-assistants'], route_class=AuthRoute)
def revoke(connection: Connection, admin_id: str, batch: RevocationBatch) -> RevocationResult:
    """在同一事务内结束现行分工和助教任期，并记录原因。

    Args:
        connection: 成员专用写事务。
        admin_id: 发起撤任的后台管理员标识。
        batch: 任期标识列表和撤任原因。

    Returns:
        按提交顺序排列的逐项结果。

    Raises:
        HTTPException: 当前环境缺少撤任审计表。
    """
    if not connection.scalar(text("SELECT to_regclass('zg.admin_assistant_revocation') IS NOT NULL")):
        raise HTTPException(503, '助教撤任数据源暂不可用')
    params = {'ids': batch.assistant_ids}
    connection.execute(text("""
        SELECT a.account_id FROM zg.account a WHERE EXISTS (
            SELECT FROM zg.account_term t WHERE t.account_id = a.account_id
              AND t.term_id = ANY(CAST(:ids AS text[])) AND t.kind = 'ta')
        ORDER BY a.account_id FOR UPDATE
    """), params).all()
    terms = dict(connection.execute(text("""
        SELECT term_id, ended_at FROM zg.account_term
        WHERE term_id = ANY(CAST(:ids AS text[])) AND kind = 'ta'
        ORDER BY term_id FOR UPDATE
    """), params).tuples().all())
    open_ids = [key for key, ended in terms.items() if ended is None]
    if open_ids:
        ended_at = connection.scalar(text('SELECT clock_timestamp()'))
        values = {'ids': open_ids, 'at': ended_at, 'actor': admin_id, 'reason': batch.reason}
        connection.execute(text("""
            UPDATE zg.teaching_assignment SET ended_at = :at
            WHERE term_id = ANY(CAST(:ids AS text[])) AND ended_at IS NULL
        """), values)
        connection.execute(text("""
            UPDATE zg.account_term SET ended_at = :at WHERE term_id = ANY(CAST(:ids AS text[]))
        """), values)
        connection.execute(text("""
            INSERT INTO zg.admin_assistant_revocation (term_id, admin_id, reason, revoked_at)
            SELECT t.term_id, :actor, :reason, :at FROM zg.account_term t WHERE t.term_id = ANY(CAST(:ids AS text[]))
        """), values)
    return RevocationResult(items=[RevocationItem(assistant_id=key, result=(
        'not_found' if key not in terms else 'already_ended' if terms[key] is not None else 'revoked'
    )) for key in batch.assistant_ids])


@router.post('/teaching-assistant-revocations', summary='批量撤销现行助教任期', responses={
    403: {'description': '权限或来源不符'}, 503: {'description': '助教撤任暂不可用'},
})
def revoke_assistants(request: Request, admin: Admin, batch: RevocationBatch) -> RevocationResult:
    """通过成员写连接撤销指定助教任期。

    Args:
        request: 含可信来源的请求。
        admin: 已认证的管理员。
        batch: 撤任的任期标识和原因。

    Returns:
        按请求顺序排列的结果。
    """
    with write_connection(request, admin) as connection:
        return revoke(connection, admin.id, batch)
