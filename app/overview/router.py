"""提供协会概览的管理员只读入口。"""

from typing import Annotated

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning.common import Name
from app.learning.dependencies import learning_connection
from app.overview.repository import summarize


class CourseActivity(BaseModel):
    """一门已发布课程中学习进度严格介于零和百分之百的学员人数。"""

    course_id: str
    name: str
    learners: int


class SchoolStudents(BaseModel):
    """一所学校在当前范围内的在训人数。"""

    school: str
    students: int


class GradeStudents(BaseModel):
    """同一在训范围内一个年级的学员数。"""

    grade: str
    students: int


class Overview(BaseModel):
    """记录筛选范围、指标及缺少可靠数据来源的项目。"""

    school: str | None
    camp_year: int | None
    members: int | None = None
    schools: int | None = None
    active_students: int | None = None
    camp_participants: int | None = None
    camp_active_students: int | None = None
    school_students: list[SchoolStudents] | None = None
    grade_students: list[GradeStudents] | None = None
    certification_pending: int | None = None
    active_assistants: int | None = None
    active_association_assistants: int | None = None
    active_camp_assistants: int | None = None
    certifications: dict[str, int] | None = None
    courses: list[CourseActivity] | None = None
    unavailable: list[str]


router = APIRouter(prefix="/api/auth", tags=["overview"], route_class=AuthRoute)


@router.get("/overview", summary="读取协会概览", responses={
    401: {"description": "请先登录"}, 403: {"description": "无权读取统计"},
    503: {"description": "共享数据或认证暂不可用"},
})
def overview(request: Request, response: Response, admin: Admin,
             school: Annotated[Name | None, Query()] = None,
             camp_year: Annotated[int | None, Query(ge=1000, le=9999)] = None) -> Overview:
    """返回当前成员及学习活动的聚合指标。

    Args:
        request: 提供共享库配置的请求。
        response: 用于禁止缓存统计结果的响应。
        admin: 已认证的后台管理员。
        school: 可选的院校名称。
        camp_year: 可选的四位参营年度。

    Returns:
        统一成员范围内的统计，缺少数据来源的指标为 None。
    """
    with learning_connection(request, admin) as connection:
        result = summarize(connection, school, camp_year)
    response.headers["Cache-Control"] = "no-store"
    return Overview(school=school, camp_year=camp_year, **result)
