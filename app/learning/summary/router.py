"""提供管理端课程完成情况汇总。"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request
from pydantic import AfterValidator, BaseModel, StringConstraints

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.learning.common import MAX_OFFSET, Limit, Offset, Page, reject_invalid_text
from app.learning.summary.repository import summarize
from app.learning.dependencies import learning_connection
from app.learning.progress.router import Counts

router = APIRouter(prefix=PREFIX + '/progress', tags=['learning'], route_class=AuthRoute)
FilterText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256),
                       AfterValidator(reject_invalid_text)]


class CourseSummaryItem(BaseModel):
    """一门课程在同一报名版本上的完成计数。"""

    course_id: str
    version_id: UUID | None
    version_number: int | None
    name: str
    enrolled: int
    completed: int
    completion_percent: int | None


class CourseSummaryPage(Page[CourseSummaryItem]):
    """一页课程汇总和统计数据源缺失提示。"""

    unavailable: list[Literal['camp_periods', 'enrollment_version']]


@router.get('/course-summary', summary='按课程和报名版本汇总完成情况')
def course_summary(request: Request, admin: Admin, school: FilterText | None = None,
                   route_id: FilterText | None = None, version_id: UUID | None = None,
                   camp_year: Annotated[int | None, Query(ge=1900, le=9999)] = None,
                   offset: Offset = 0, limit: Limit = 20) -> CourseSummaryPage:
    """用现存报名和其完成标记计算每个课程版本的完成率。

    Args:
        request: 提供共享库连接配置。
        admin: 已认证的管理员。
        school: 选填的学校精确匹配值。
        route_id: 选填的当前学员路线 ID。
        version_id: 选填的报名绑定课程版本 ID。
        camp_year: 选填的参营年份。
        offset: 跳过的汇总行数。
        limit: 一页最多返回的汇总行数。

    Returns:
        按课程和版本分页的完成计数及来源缺失标识。
    """
    with learning_connection(request, admin) as connection:
        rows, unavailable = summarize(connection, school=school, route_id=route_id, version_id=version_id,
                                      camp_year=camp_year, offset=offset, limit=limit + 1)
    items = [CourseSummaryItem(**row, completion_percent=Counts(
        done=row['completed'], count=row['enrolled']).percentage()) for row in rows[:limit]]
    next_offset = offset + limit
    return CourseSummaryPage(items=items, unavailable=unavailable,
                             next_offset=next_offset if len(rows) > limit and next_offset <= MAX_OFFSET else None)
