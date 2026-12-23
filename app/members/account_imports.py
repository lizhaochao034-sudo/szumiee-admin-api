"""在共享认证部署中校验和确认成员开户名单。"""

from collections import Counter
from typing import Any, Literal
from unicodedata import category
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.core.config import Settings
from app.core.database import pooled_engine
from app.members.account_provisioning import (
    ConfirmRequest, ConfirmResult, confirm_preview, provisioning_engine, store_preview,
)

router = APIRouter(prefix="/api/auth/member-account-imports", tags=["members"], route_class=AuthRoute)
MAX_ROWS = 100
REQUIRED = ("name", "school", "major", "grade", "student_number")
FIELDS = (*REQUIRED, "username")
IssueCode = Literal[
    "invalid_field", "duplicate_username", "duplicate_student_number", "existing_username", "existing_student_number"
]


class PreviewRequest(BaseModel):
    """接收调用端已解析的名单行。"""

    model_config = ConfigDict(extra="forbid")
    rows: list[Any] = Field(min_length=1, max_length=MAX_ROWS)
    affiliation: Literal["association", "camp"] = "association"
    camp_year: int | None = Field(None, strict=True, ge=1000, le=9999)


class RowIssue(BaseModel):
    """指出一处问题，字段名由服务端限定。"""

    code: IssueCode
    field: str


class PreviewItem(BaseModel):
    """按输入顺序返回行号、登录名和问题。"""

    row_number: int
    username: str | None = None
    issues: list[RowIssue]


class PreviewResult(BaseModel):
    """返回预览标识、行校验结果及可确认状态。"""

    preview_id: UUID
    items: list[PreviewItem]
    valid: bool
    can_confirm: bool = False


CONFLICTS = text("""
    SELECT 'username' AS field, username AS value FROM zg.service_account
    WHERE username = ANY(CAST(:usernames AS text[]))
    UNION
    SELECT 'username', username FROM zg.account WHERE username = ANY(CAST(:usernames AS text[]))
    UNION
    SELECT 'student_number', (personal).student_number FROM zg.account
    WHERE (personal).student_number = ANY(CAST(:student_numbers AS text[]))
""")


def _check_access(request: Request, admin: Identity) -> Settings:
    """校验可信来源、共享认证模式及有业务权限的管理员身份。

    Args:
        request: 携带来源及应用配置的请求。
        admin: 已通过会话验证的管理员。

    Returns:
        当前应用配置。

    Raises:
        HTTPException: 请求来源、认证模式或角色不允许开户。
    """
    check_origin(request)
    settings: Settings = request.app.state.settings
    if settings.auth_mode != "shared" or not admin.business_admin:
        raise HTTPException(403, "成员开户仅向共享认证部署的有业务权限的管理员开放")
    return settings


def _read_row(number: int, payload: Any) -> tuple[PreviewItem, dict[str, str]]:
    """校验单行并保留可独立检查的登录名和学号。

    Args:
        number: 原始名单中的行号。
        payload: 待检查的任意 JSON 值。

    Returns:
        行级校验结果及通过格式检查的字段。
    """
    item = PreviewItem(row_number=number, issues=[])
    if not isinstance(payload, dict):
        item.issues.append(RowIssue(code="invalid_field", field="row"))
        return item, {}
    if payload.keys() - set(FIELDS):
        item.issues.append(RowIssue(code="invalid_field", field="row"))
    clean: dict[str, str] = {}
    for field in FIELDS:
        value = payload.get(field)
        if field == "username" and value is None:
            if "student_number" in clean:
                clean[field] = clean["student_number"]
            continue
        if isinstance(value, str):
            value = value.strip()
            if 1 <= len(value) <= 128 and not any(category(char).startswith("C") for char in value):
                clean[field] = value
                continue
        item.issues.append(RowIssue(code="invalid_field", field=field))
    item.username = clean.get("username")
    return item, clean


def _find_conflicts(connection: Connection, rows: list[dict[str, str]]) -> set[tuple[str, str]]:
    """以一条查询检查两张账号表和成员档案中的冲突。

    Args:
        connection: 当前查询或写入事务的连接。
        rows: 规范化后的名单行，可包含部分字段。

    Returns:
        已存在的冲突字段名与字段值的集合。
    """
    return {tuple(row) for row in connection.execute(CONFLICTS, {
        "usernames": sorted({row["username"] for row in rows if "username" in row}),
        "student_numbers": sorted({row["student_number"] for row in rows if "student_number" in row}),
    })}


@router.post("/preview", summary="预览成员开户名单")
def preview_accounts(request: Request, admin: Admin, body: PreviewRequest) -> PreviewResult:
    """校验逐行格式、名单内重复及现有账号冲突。

    Args:
        request: 管理后台请求与共享认证设置。
        admin: 当前管理员身份。
        body: 一至一百条已解析的名单行。

    Returns:
        本次预览的标识、名单是否通过检查和逐行问题。

    Raises:
        HTTPException: 来源、权限或共享库配置不满足要求。
    """
    settings = _check_access(request, admin)
    if (body.affiliation == "camp") != (body.camp_year is not None):
        raise HTTPException(422, "请核对成员归属和训练营年份")
    entries = [_read_row(number, payload) for number, payload in enumerate(body.rows, 1)]
    rows = [row for _, row in entries]
    try:
        # 名单查重使用业务只读连接，认证连接仅负责管理员身份。
        source = settings.learning_database_url
        if source is None:
            raise HTTPException(503, "成员账号数据暂不可读")
        with pooled_engine(source.get_secret_value()).begin() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            if body.camp_year is not None:
                from app.members.affiliation import require_camp
                require_camp(connection, body.camp_year)
            conflicts = _find_conflicts(connection, rows)
    except (ValueError, SQLAlchemyError):
        raise HTTPException(503, "成员账号数据暂不可读") from None

    for field, duplicate, existing in (
        ("username", "duplicate_username", "existing_username"),
        ("student_number", "duplicate_student_number", "existing_student_number"),
    ):
        counts = Counter(row[field] for row in rows if field in row)
        for item, row in entries:
            value = row.get(field)
            if counts[value] > 1:
                item.issues.append(RowIssue(code=duplicate, field=field))
            if (field, value) in conflicts:
                item.issues.append(RowIssue(code=existing, field=field))
    items = [item for item, _ in entries]
    result = PreviewResult(preview_id=uuid4(), items=items, valid=not any(item.issues for item in items))
    accepted = [(item.row_number, row) for item, row in entries if not item.issues]
    if accepted:
        try:
            engine = provisioning_engine(request.app.state.settings)
            if engine is not None:
                store_preview(engine, admin.id, result.preview_id, accepted, len(items) - len(accepted), body.camp_year)
                result.can_confirm = True
        except (ValueError, SQLAlchemyError):
            raise HTTPException(503, "成员开户预览暂不可保存") from None
    return result


@router.post("/confirm", summary="确认开通成员培养账号", response_model_exclude_none=True,
             responses={404: {"description": "预览不存在"}, 409: {"description": "预览过期、已确认或有新冲突"},
                        503: {"description": "成员开户暂不可用"}})
def confirm_accounts(request: Request, admin: Admin, body: ConfirmRequest) -> ConfirmResult:
    """将有效预览原子写入共享培养账号、成员档案、学员任期和身份绑定。

    Args:
        request: 携带来源及应用配置的请求。
        admin: 发起预览的共享认证管理员。
        body: 待确认的预览编号和幂等键。

    Returns:
        开户回执。初始口令仅随首次成功响应返回。

    Raises:
        HTTPException: 权限不足、预览不可用、存在冲突或写入失败。
    """
    _check_access(request, admin)
    try:
        engine = provisioning_engine(request.app.state.settings)
        if engine is None:
            raise HTTPException(403, "成员开户未启用")
        return confirm_preview(engine, admin.id, body, _find_conflicts)
    except IntegrityError as error:
        if getattr(error.orig, "sqlstate", None) == "23505":
            raise HTTPException(409, "名单存在新冲突，请重新预览") from None
        raise HTTPException(503, "成员开户未能完成") from None
    except (ValueError, SQLAlchemyError):
        raise HTTPException(503, "成员开户暂不可用") from None

