"""返回管理员学习功能的可用写入能力。"""

from fastapi import APIRouter, Request

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute, ReadError
from app.learning import PREFIX
from app.learning.permissions import LearningCapabilities, learning_capabilities

router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)


@router.get("/capabilities", responses={
    401: {"model": ReadError, "description": "未登录或会话失效"},
    503: {"model": ReadError, "description": "认证服务暂不可用"},
})
def get_capabilities(request: Request, admin: Admin) -> LearningCapabilities:
    """返回当前管理员可见的写入入口。

    \f
    GET /api/auth/learning/capabilities。

    为界面提供当前管理员可展示的编辑入口。

    Args:
        request: 提供应用配置与功能开关。
        admin: 从管理员会话解析的身份。

    Returns:
        当前会话的学习写入能力。
    """
    return learning_capabilities(request, admin, include_availability=True)
