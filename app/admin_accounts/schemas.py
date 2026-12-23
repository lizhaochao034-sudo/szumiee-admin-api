"""定义后台管理员目录的查询条件和公开字段。"""

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, StringConstraints

from app.learning.common import MAX_OFFSET, reject_invalid_text

AdminRole = Literal["admin", "super_admin"]
SearchText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=128), AfterValidator(reject_invalid_text)]


class AdminAccountQuery(BaseModel):
    """描述按账号、显示名、角色或状态查询的分页参数。"""

    q: SearchText = ""
    role: AdminRole | None = None
    status: Literal["active", "disabled"] | None = None
    offset: int = Field(0, ge=0, le=MAX_OFFSET)
    limit: int = Field(20, ge=1, le=100)


class AdminAccountSummary(BaseModel):
    """已登记的后台账号摘要。"""

    admin_account_id: str
    account: str
    name: str
    role: AdminRole
    status: Literal["active", "disabled"] = "active"


class AdminAccountDetail(AdminAccountSummary):
    """后台账号详情，未绑定业务成员的账号返回空值。"""

    member_account_id: str | None = None
    role_version: int | None = None
    must_change_password: bool | None = None
