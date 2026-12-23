"""提供可独立于业务数据库访问的进程健康检查。"""

from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.readiness import isReady

router = APIRouter(tags=["健康检查"])


@router.get("/health", summary="检查服务进程状态")
async def health() -> dict[str, str]:
    """返回服务进程的存活状态。

    Returns:
        当前 API 进程的存活标记。
    """
    return {"status": "ok"}


class ReadyStatus(BaseModel):
    """依赖就绪时的公开标记。"""

    status: Literal['ready']


class NotReadyStatus(BaseModel):
    """依赖未就绪时的公开标记，不包含诊断详情。"""

    status: Literal['not_ready']


@router.get(
    '/ready',
    summary='检查服务就绪状态',
    response_model=ReadyStatus,
    responses={503: {'model': NotReadyStatus, 'description': '依赖未就绪'}},
)
def ready(request: Request) -> JSONResponse:
    """返回就绪标记，不向客户端提供数据库或配置细节。"""
    available = isReady(request.app.state.settings)
    return JSONResponse(
        {'status': 'ready' if available else 'not_ready'},
        status_code=200 if available else 503,
        headers={'Cache-Control': 'no-store'},
    )
