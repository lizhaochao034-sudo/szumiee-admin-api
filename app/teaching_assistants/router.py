"""提供管理员助教目录及任期状态统计。"""
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from sqlalchemy import text

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning.common import Limit, MAX_OFFSET, Offset
from app.learning.dependencies import learning_connection
from app.teaching_assistants.repository import assignment_source_available, page, scope_source_available, statistics
from app.seating.repository import camp_years
from app.teaching_assistants.schemas import Assistant, Counts, Directory, Identifier, Search, Statistics, TutorOptions
from app.teaching_assistants.scopes import read_scopes

router = APIRouter(prefix="/api/auth/teaching-assistants", tags=["teaching-assistants"], route_class=AuthRoute)


@router.get('/options', summary='读取新增分配的可选项', responses={503: {'description': '共享数据暂不可用'}})
def get_options(request: Request, admin: Admin) -> TutorOptions:
    """读取负责年级、正式已发布课程及训练营年度与教室。

    Args:
        request: 当前 API 请求。
        admin: 已认证的后台管理员。

    Returns:
        年级列表、课程编号到名称的映射，以及年度到教室映射的字典。
    """
    with learning_connection(request, admin) as db:
        grades = list(db.scalars(text('''
            SELECT DISTINCT (personal).grade FROM zg.account
            WHERE (personal).grade IS NOT NULL ORDER BY 1
        ''')))
        courses = dict(db.execute(text('''
            SELECT c.course_id, c.name FROM zg.course c
            WHERE c.status <> 'archived' AND EXISTS (
                SELECT 1 FROM zg.admin_course_version v
                WHERE v.course_id = c.course_id AND v.status = 'published')
            ORDER BY c.name, c.course_id
        ''')).all())
        rooms = list(db.execute(text(
            'SELECT classroom_id, name FROM zg.classroom ORDER BY name, classroom_id')).all())
        years = camp_years(db).years
    return TutorOptions(grades=[grade for grade in grades if grade.strip()],
                        courses=courses, rooms={str(year): dict(rooms) for year in years})


@router.get("", summary="查询助教任期目录", responses={503: {"description": "共享数据暂不可用"}})
def get_directory(request: Request, admin: Admin, state: Literal["active", "ended", "all"] = "active",
                  q: Search = "", account_id: Identifier | None = None, assistant_id: Identifier | None = None,
                  course_id: Identifier | None = None, offset: Offset = 0, limit: Limit = 20,
                  school: Identifier | None = None, type: Literal['association', 'camp'] | None = None,
                  year: Annotated[int | None, Query(ge=1900, le=9999)] = None,
                  assignment_type: Literal['association', 'camp'] | None = None,
                  classroom_id: Identifier | None = None, grade: Identifier | None = None) -> Directory:
    """按任期、成员或课程读取目录，并返回当前分工版本。

    Args:
        request: 当前 API 请求。
        admin: 已认证的后台管理员。
        state: 任期状态筛选。
        q: 姓名或账号搜索词。
        account_id: 成员账号筛选。
        assistant_id: 助教任期筛选。
        course_id: 现行课程筛选。
        offset: 分页起点。
        limit: 分页大小。
        school: 学校精确筛选。
        type: 已登记的任命类别。
        year: 已登记的训练营任命年度。
        assignment_type: 按实际现行课程或教室分工筛选。
        classroom_id: 按在任助教最新分工快照的教室 ID 精确筛选。
        grade: 按在任助教最新分工快照的负责年级筛选。

    Returns:
        助教分页及不受状态筛选影响的任期计数。
    """
    filters = {"state": state, "q": q.strip(), "account_id": account_id,
               "assistant_id": assistant_id, "course_id": course_id, "school": school, "type": type, "year": year}
    filters.update(assignment_type=assignment_type, classroom_id=classroom_id, grade=grade)
    with learning_connection(request, admin) as db:
        camp_available = assignment_source_available(db, 'camp')
        if classroom_id is not None and not camp_available:
            raise HTTPException(503, '助教教室分工暂不可用')
        if grade is not None and not scope_source_available(db):
            raise HTTPException(503, '助教年级分工暂不可用')
        if assignment_type and not assignment_source_available(db, assignment_type):
            raise HTTPException(503, '该类助教分工暂不可用')
        rows, counts = page(db, filters, limit, offset)
        totals = statistics(db)
        if camp_available:
            current = {row["assistant_id"]: row["active_course_ids"] for row in rows[:limit]
                       if row["ended_at"] is None}
            scope_rows = read_scopes(db, current)
            for row in rows[:limit]:
                if row["assistant_id"] in current:
                    row["assignments"] = scope_rows[row["assistant_id"]][1]
    next_offset = offset + limit if len(rows) > limit and offset + limit <= MAX_OFFSET else None
    return Directory(items=[Assistant.model_validate(row) for row in rows[:limit]], next_offset=next_offset,
                     counts=Counts.model_validate(counts), statistics=Statistics.model_validate(totals))
