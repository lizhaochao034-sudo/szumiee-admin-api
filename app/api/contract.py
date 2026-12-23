"""描述无法从 HTTP 处理函数签名推导的接口契约。"""

from fastapi import FastAPI

from app.core.security import COOKIE_NAME

SESSION_SCHEME = "AdminSession"
AUTH_PREFIX = "/api/auth"
VALIDATION_RESPONSE = {
    "description": "请求格式或业务字段无效",
    "content": {"application/json": {"schema": {
        "type": "object", "required": ["detail"],
        "properties": {"detail": {"type": "string"}},
    }}},
}


def document_auth(app: FastAPI) -> None:
    """标明 Cookie 要求和 AuthRoute 实际使用的校验错误格式。"""
    generate = app.openapi

    def openapi():
        if app.openapi_schema is not None:
            return app.openapi_schema
        schema = generate()
        components = schema["components"]
        components.setdefault("securitySchemes", {})[SESSION_SCHEME] = {
            "type": "apiKey", "in": "cookie", "name": COOKIE_NAME,
            "description": "由登录接口设置的管理员会话 Cookie。",
        }
        for path, operations in schema["paths"].items():
            if not path.startswith(AUTH_PREFIX + "/"):
                continue
            for operation in operations.values():
                if path == AUTH_PREFIX + "/logout":
                    operation["security"] = [{SESSION_SCHEME: []}, {}]
                elif path not in {AUTH_PREFIX + "/login", AUTH_PREFIX + "/password-change"}:
                    operation["security"] = [{SESSION_SCHEME: []}]
                responses = operation["responses"]
                if "422" in responses:
                    json_content = responses["422"].get("content", {}).get("application/json", {})
                    response_schema = json_content.get("schema", {})
                    # 显式 JSON schema 优先，通用模板补齐缺省或 FastAPI 自动声明的格式。
                    if not response_schema or response_schema.get("$ref") == "#/components/schemas/HTTPValidationError":
                        responses["422"] = VALIDATION_RESPONSE
        # 当前所有有参数校验的路由均由 AuthRoute 包装。
        for name in ("HTTPValidationError", "ValidationError"):
            components["schemas"].pop(name, None)
        return schema

    app.openapi = openapi
