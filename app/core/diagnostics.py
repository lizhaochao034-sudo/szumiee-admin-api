"""在 ASGI 边界关联请求和故障日志，不读取请求正文或动态路径。"""

import logging
from time import monotonic
from uuid import uuid4

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger(__name__)
_CATEGORIES = {
    400: "input",
    401: "identity",
    403: "permission",
    404: "missing",
    409: "conflict",
    413: "size",
    415: "format",
    422: "validation",
    503: "unavailable",
}


class RequestDiagnostics:
    """透传请求和流式响应，记录固定路由标识、结果和耗时。"""

    def __init__(self, app: ASGIApp):
        """保存下游应用，不跨请求保存运行状态。"""
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """错误响应沿用 X-Request-ID，不改变已有状态码、正文及异常传播。"""
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = monotonic()
        state = scope.setdefault("state", {})
        identifier = state["request_id"] = uuid4().hex
        status = None

        async def forward(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                if status >= 400:
                    MutableHeaders(scope=message).setdefault("X-Request-ID", identifier)
            await send(message)

        category = "interrupted"
        try:
            await self.app(scope, receive, forward)
            if status is not None:
                category = _CATEGORIES.get(status, "ok" if status < 400 else "error")
        except Exception:
            category = "unknown"
            raise
        finally:
            endpoint = scope.get("endpoint")
            logger.info(
                "http request_id=%s module=%s operation=%s status=%s category=%s elapsed_ms=%.1f "
                "transaction=%s batch_size=%s",
                identifier,
                getattr(endpoint, "__module__", "-"),
                getattr(scope.get("route"), "name", "-"),
                status if status is not None else "-",
                state.get("error_category", category),
                (monotonic() - started) * 1000,
                state.get("transaction_result", "-"),
                state.get("batch_size", "-"),
            )
