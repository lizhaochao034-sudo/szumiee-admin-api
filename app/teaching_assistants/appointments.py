"""维护协会及训练营助教的正式任期和任命记录。"""

from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.members.mutations import write_connection
from app.organizations.repository import camp_source
from app.teaching_assistants.schemas import Appointment, AppointmentResult

router = APIRouter(prefix="/api/auth", tags=["teaching-assistants"], route_class=AuthRoute)
TITLES = {"association": "协会助教", "camp": "训练营助教"}


def appoint(connection: Connection, admin_id: str, body: Appointment) -> AppointmentResult:
    """按成员行串行化任命和撤任，保存任期及任命信息。

    Args:
        connection: 成员写事务连接。
        admin_id: 发起任命的后台管理员标识。
        body: 成员、类别和期次。

    Returns:
        新任期或匹配已有任命的结果。

    Raises:
        HTTPException: 成员不存在、资格不符、任期冲突或权威来源缺失。
    """
    if not connection.scalar(text("SELECT to_regclass('zg.admin_assistant_appointment') IS NOT NULL")):
        raise HTTPException(503, "助教任命数据源暂不可用")
    params = body.model_dump()
    member = connection.execute(text('''
        SELECT a.account_id, NULLIF(btrim((a."职务").department), '') AS department
        FROM zg.account a WHERE a.account_id = :account_id FOR UPDATE
    '''), params).mappings().one_or_none()
    if member is None:
        raise HTTPException(404, "成员不存在")
    active = connection.execute(text("""
        SELECT t.term_id, t.started_at, m.assistant_type, m.camp_year
        FROM zg.account_term t LEFT JOIN zg.admin_assistant_appointment m USING (term_id)
        WHERE t.account_id = :account_id AND t.kind = 'ta' AND t.ended_at IS NULL
        FOR UPDATE OF t
    """), params).mappings().all()
    if active:
        existing = active[0]
        if (len(active) == 1 and existing['assistant_type'] == body.assistant_type
                and existing['camp_year'] == body.camp_year):
            return AppointmentResult(**params, assistant_id=existing['term_id'],
                                     started_at=existing['started_at'], result="unchanged")
        raise HTTPException(409, "成员已有在任助教任期，请先核对现有任命")
    if body.assistant_type == "association":
        if member['department'] is None:
            raise HTTPException(409, "成员没有当前协会部门归属")
    elif body.assistant_type == "camp":
        if not camp_source(connection):
            raise HTTPException(503, "训练营成员期次来源暂不可用")
        if not connection.scalar(text("""
            SELECT :camp_year = ANY(a.camp_periods) FROM zg.account a WHERE a.account_id = :account_id
        """), params):
            raise HTTPException(409, "成员不在指定训练营期次名单内")
    values = {**params, "term_id": str(uuid4()), "admin_id": admin_id,
              "department": member['department'],
              "title": TITLES[body.assistant_type]}
    started_at = connection.scalar(text("""
        INSERT INTO zg.account_term (term_id, account_id, kind, department_at_start,
                                     title, started_at, legacy_start_unknown)
        VALUES (:term_id, :account_id, 'ta', :department, :title, clock_timestamp(), false)
        RETURNING started_at
    """), values)
    connection.execute(text("""
        INSERT INTO zg.admin_assistant_appointment (term_id, assistant_type, camp_year, admin_id)
        VALUES (:term_id, :assistant_type, :camp_year, :admin_id)
    """), values)
    return AppointmentResult(**params, assistant_id=values['term_id'], started_at=started_at, result="appointed")


@router.post("/teaching-assistant-appointments", summary="任命协会或训练营助教", responses={
    403: {"description": "权限、来源或写入开关不符"}, 404: {"description": "成员不存在"},
    409: {"description": "资格不符或现行任期冲突"}, 503: {"description": "任命数据源暂不可用"},
})
def appoint_assistant(request: Request, admin: Admin, body: Appointment) -> AppointmentResult:
    """通过专用成员写连接提交助教任命。

    Args:
        request: 当前请求，包含来源信息。
        admin: 已认证的后台管理员。
        body: 待任命成员和任命范围。

    Returns:
        任命结果及助教任期 ID。
    """
    with write_connection(request, admin) as connection:
        return appoint(connection, admin.id, body)
