"""提供部门与训练营的索引和成员名单。"""
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning.common import Limit, MAX_OFFSET, Offset, Page
from app.learning.dependencies import learning_connection
from app.organizations import repository
from app.organizations.camp_groups import list_groups
from app.organizations.schemas import (
    Kind, OrganizationDetail, OrganizationDirectory, OrganizationMember, SafeText,
)

router = APIRouter(prefix='/api/auth/organizations', tags=['organizations'], route_class=AuthRoute)
@router.get('', summary='查询部门和训练营索引')
def list_organizations(request: Request, admin: Admin, kind: Kind | None = None,
                       camp_year: Annotated[int | None, Query(ge=1900, le=9999)] = None) -> OrganizationDirectory:
    """按组织类别或训练营期次读取索引。

    Args:
        request: 提供共享库配置。
        admin: 已认证的后台管理员。
        kind: 可选组织类型。
        camp_year: 可选训练营年份。

    Returns:
        已有成员记录的组织和训练营数据来源状态。
    """
    with learning_connection(request, admin) as connection:
        return OrganizationDirectory.model_validate(repository.directory(connection, kind, camp_year))


@router.get('/{organization_id:path}', summary='查询组织与成员名单', responses={
    404: {'description': '组织不存在'}, 503: {'description': '组织数据暂不可用'},
})
def get_organization(request: Request, admin: Admin, organization_id: SafeText,
                     school: SafeText | None = None, offset: Offset = 0, limit: Limit = 20,
                     q: SafeText | None = None, grade: SafeText | None = None,
                     training_status: Literal['active', 'withdrawn'] | None = None,
                     camp_role: Literal['leader', 'student'] | None = None) -> OrganizationDetail:
    """按索引返回的 ID 读取组织详情及名单。

    Args:
        request: 提供共享库配置。
        admin: 已认证的后台管理员。
        organization_id: 索引返回的组织标识。
        school: 可选的学校筛选值。
        offset: 跳过的匹配成员数。
        limit: 一页的最大成员数。

    Returns:
        组织摘要与稳定排序的成员页。

    Raises:
        HTTPException: 组织不存在或缺少对应数据源。
    """
    kind, _, token = organization_id.partition(':')
    if kind == 'department' and token.strip():
        key, name, year = token, token, None
    elif kind == 'camp' and len(token) == 4 and token.isascii() and token.isdecimal() and int(token) >= 1900:
        key = year = int(token)
        name = f'{year} 年训练营'
    else:
        raise HTTPException(404, '组织不存在')
    with learning_connection(request, admin) as connection:
        if kind == 'camp' and not repository.camp_source(connection):
            raise HTTPException(503, '训练营期次数据源暂不可用')
        groups = list_groups(connection, year) if year is not None else None
        if camp_role is not None and groups is None:
            raise HTTPException(503, '训练营分组数据源暂不可用')
        filters = dict(q=q or '', school=school, grade=grade, training_status=training_status, camp_role=camp_role)
        stats, rows = repository.members(connection, kind, key, filters, offset, limit + 1, groups is not None)
        revision = repository.department_revision(connection, token) if kind == "department" else None
    if stats['member_count'] == 0:
        raise HTTPException(404, '组织不存在')
    next_offset = offset + limit
    return OrganizationDetail(organization_id=organization_id, kind=kind, name=name, camp_year=year,
                              **stats, titles_available=kind == 'department', revision=revision, groups=groups,
                              members=Page[OrganizationMember](
                                  items=[OrganizationMember.model_validate(row) for row in rows[:limit]],
                                  next_offset=next_offset if len(rows) > limit and next_offset <= MAX_OFFSET else None))
