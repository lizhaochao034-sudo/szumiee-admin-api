"""认证及受保护接口共用的 HTTP 响应策略。"""

from collections.abc import Callable

from fastapi import HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from starlette.responses import JSONResponse
from pydantic import BaseModel


class ReadError(BaseModel):
    """只读接口返回的简短错误说明。"""

    detail: str


def protected_read_errors(*, not_found: str | None = None) -> dict[int, dict]:
    """为受保护的共享数据 GET 声明已有鉴权与依赖错误。"""
    responses = {
        401: {"model": ReadError, "description": "未登录或会话失效"},
        403: {"model": ReadError, "description": "角色无权读取共享数据"},
        503: {"model": ReadError, "description": "认证或共享数据源暂不可用"},
    }
    if not_found is not None:
        responses[404] = {"model": ReadError, "description": not_found}
    return responses


class AuthRoute(APIRoute):
    """统一禁止缓存认证响应，并避免回显验证失败的凭据。"""

    def get_route_handler(self) -> Callable:
        """包装认证路由的响应及常见输入错误。

        Returns:
            接收 HTTP 请求并返回禁止缓存的响应处理函数。
        """
        handler = super().get_route_handler()

        async def handle(request: Request) -> Response:
            """调用实际处理器并转换可预期的认证错误。

            Args:
                request: FastAPI 传入的 HTTP 请求。

            Returns:
                带 Cache-Control: no-store 响应头的 HTTP 响应。
            """
            try:
                response = await handler(request)
            except RequestValidationError:
                response = JSONResponse({"detail": "请求格式无效"}, status_code=422)
            except HTTPException as error:
                response = JSONResponse(
                    {"detail": error.detail}, status_code=error.status_code, headers=error.headers
                )
            response.headers["Cache-Control"] = "no-store"
            return response

        return handle
