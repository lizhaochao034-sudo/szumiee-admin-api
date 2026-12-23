"""读取已建档的小组并维护同一期次的组长。"""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute, protected_read_errors
from app.learning.common import Limit, MAX_OFFSET, Offset, Page, reject_invalid_text
from app.learning.dependencies import learning_connection
from app.members.mutations import write_connection
from app.organizations.repository import TRAINING, camp_source
from app.organizations.schemas import CampGroup, LeaderBatch, LeaderBatchResult, LeaderCandidate

router = APIRouter(prefix='/api/auth/camps', tags=['organizations'], route_class=AuthRoute)
def groups_available(connection: Connection) -> bool:
    """检查当前连接是否可定位小组迁移包含的两张表。"""
    return connection.scalar(text("""
        SELECT to_regclass('zg.admin_camp_group') IS NOT NULL
           AND to_regclass('zg.admin_camp_group_member') IS NOT NULL
    """))


def list_groups(connection: Connection, camp_year: int) -> list[CampGroup] | None:
    """返回该期小组，没有安装迁移时返回空值。

    Args:
        connection: 与组织详情一致的只读快照连接。
        camp_year: 参营期次。

    Returns:
        按组名和标识稳定排序的小组列表，或来源缺失标识。
    """
    if not groups_available(connection):
        return None
    return [CampGroup.model_validate(row) for row in connection.execute(text("""
        SELECT g.group_id, g.name, g.leader_account_id, g.revision,
               (a.personal).name AS leader_name, a.username AS leader_username
        FROM zg.admin_camp_group g LEFT JOIN zg.account a ON a.account_id = g.leader_account_id
        WHERE g.camp_year = :year ORDER BY g.name, g.group_id
    """), {'year': camp_year}).mappings()]


@router.get(
    '/{camp_year}/leader-candidates',
    summary='查询同一期次的在训组长候选人',
    responses=protected_read_errors(not_found='该训练营期次不存在'),
)
def list_leader_candidates(request: Request, admin: Admin, camp_year: Annotated[int, Path(ge=1900, le=9999)],
                           q: Annotated[str, Query(max_length=120)] = '', offset: Offset = 0,
                           limit: Limit = 20) -> Page[LeaderCandidate]:
    """按姓名或登录账号搜索本期已编组且当前在训的成员。"""
    try:
        query = reject_invalid_text(q).strip().lower()
    except ValueError as error:
        raise HTTPException(422, '搜索词含无效字符') from error
    with learning_connection(request, admin) as connection:
        if not camp_source(connection) or not groups_available(connection):
            raise HTTPException(503, '训练营小组数据源暂不可用')
        params = {'year': camp_year, 'q': query, 'fetch': limit + 1, 'offset': offset}
        if not connection.scalar(text('SELECT EXISTS (SELECT FROM zg.account WHERE :year = ANY(camp_periods))'),
                                 params):
            raise HTTPException(404, '该训练营期次不存在')
        rows = connection.execute(text(f"""
            SELECT a.account_id, a.username, COALESCE(NULLIF((a.personal).name, ''), a.username, a.account_id) AS name,
                   m.group_id
            FROM zg.admin_camp_group_member m JOIN zg.account a USING (account_id)
            WHERE m.camp_year = :year AND :year = ANY(a.camp_periods) AND ({TRAINING}) = 'active'
              AND (:q = '' OR strpos(lower(COALESCE((a.personal).name, '')), :q) > 0
                   OR strpos(lower(COALESCE(a.username, '')), :q) > 0)
            ORDER BY a.username NULLS LAST, a.account_id LIMIT :fetch OFFSET :offset
        """), params).mappings().all()
    next_offset = offset + limit
    return Page[LeaderCandidate](items=[LeaderCandidate.model_validate(row) for row in rows[:limit]],
                                 next_offset=next_offset if len(rows) > limit and next_offset <= MAX_OFFSET else None)


def apply_changes(connection: Connection, camp_year: int, batch: LeaderBatch) -> LeaderBatchResult:
    """校验对应期次及小组成员，写入组长和版本。

    Args:
        connection: 独立成员写事务。
        camp_year: 目标训练营期次。
        batch: 预期小组版本及新组长。

    Returns:
        按提交顺序排列的组长与版本。

    Raises:
        HTTPException: 数据源缺失、小组不存在、版本或候选人冲突。
    """
    if not camp_source(connection) or not groups_available(connection):
        raise HTTPException(503, '训练营小组数据源暂不可用')
    keys = [item.group_id for item in batch.changes]
    rows = connection.execute(text("""
        SELECT group_id, name, leader_account_id, revision FROM zg.admin_camp_group
        WHERE camp_year = :year AND group_id = ANY(CAST(:keys AS uuid[])) ORDER BY group_id FOR UPDATE
    """), {'year': camp_year, 'keys': keys}).mappings()
    current = {row['group_id']: CampGroup.model_validate(row) for row in rows}
    if len(current) != len(keys):
        raise HTTPException(404, '该期次的小组不存在')
    if any(current[item.group_id].revision != item.expected_revision for item in batch.changes):
        raise HTTPException(409, '小组版本已变化，请重新读取')
    # 旧库仍用原查询同时锁定成员和账号。已安装函数时禁止在调用失败后降级。
    has_leader_lock = connection.scalar(text("""
        SELECT to_regprocedure('zg.zg5175_lock_camp_leader(integer,uuid,text)') IS NOT NULL
    """))
    leader_query = text("""
        SELECT zg.zg5175_lock_camp_leader(CAST(:year AS integer), CAST(:group AS uuid), CAST(:leader AS text))
    """ if has_leader_lock else f"""
        SELECT true FROM zg.admin_camp_group_member m JOIN zg.account a USING (account_id)
        WHERE m.camp_year = :year AND m.group_id = :group AND a.account_id = :leader
          AND :year = ANY(a.camp_periods) AND ({TRAINING}) = 'active' FOR SHARE OF m, a
    """)
    groups = []
    for item in batch.changes:
        group = current[item.group_id]
        params = {'year': camp_year, 'group': item.group_id, 'leader': item.leader_account_id}
        if group.leader_account_id == item.leader_account_id:
            groups.append(group)
            continue
        if item.leader_account_id is not None:
            eligible = connection.scalar(leader_query, params)
            if not eligible:
                raise HTTPException(409, '新组长必须是该期次该小组的在训成员')
        row = connection.execute(text("""
            UPDATE zg.admin_camp_group SET leader_account_id = :leader, revision = revision + 1
            WHERE camp_year = :year AND group_id = :group RETURNING group_id, name, leader_account_id, revision
        """), params).mappings().one()
        groups.append(CampGroup.model_validate(row))
    return LeaderBatchResult(camp_year=camp_year, groups=groups)


@router.post('/{camp_year}/leader-changes', summary='批量调整同一期次的小组组长', responses={
    403: {'description': '权限或来源不符'}, 404: {'description': '该期次的小组不存在'},
    409: {'description': '版本或组长资格冲突'}, 503: {'description': '训练营数据暂不可用'},
})
def change_leaders(request: Request, admin: Admin, camp_year: Annotated[int, Path(ge=1900, le=9999)],
                   batch: LeaderBatch) -> LeaderBatchResult:
    """按训练营期次提交小组组长变更。

    Args:
        request: 含可信来源的后台请求。
        admin: 已认证的后台管理员。
        camp_year: 训练营期次。
        batch: 一批小组组长变更。

    Returns:
        变更后的小组列表。
    """
    with write_connection(request, admin) as connection:
        return apply_changes(connection, camp_year, batch)
