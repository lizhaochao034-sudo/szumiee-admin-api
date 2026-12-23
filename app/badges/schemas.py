"""徽章定义的请求与响应模型。"""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, HttpUrl, StringConstraints, field_validator, \
    model_validator

from app.learning.common import Description, Name, Page, reject_invalid_text
from app.notifications.shared import Key, Pagination, SafeID

BadgeName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40),
                      AfterValidator(reject_invalid_text)]
BadgeIntro = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500),
                       AfterValidator(reject_invalid_text)]
BadgeType = Literal["activity", "project", "study"]
BadgeStatus = Literal["active", "disabled"]
EpochMs = Annotated[int, Field(ge=0, le=253402300799999)]


class BadgeQuery(Pagination):
    """按分类、状态和名称或说明关键词查询。"""

    type: BadgeType | None = None
    status: BadgeStatus | None = None
    q: Name | None = None


class Badge(BaseModel):
    """存量定义默认启用、版本 0，首次修改后递增。"""

    badge_id: str
    name: str
    type: BadgeType
    image_url: str
    icon_file_id: UUID | None = None
    icon_content_version: int | None = None
    intro: str
    status: BadgeStatus
    version: int


class BadgeListingItem(Badge):
    """定义列表同时返回该徽章的独立获颁人数。"""

    awarded_count: int


class BadgeListing(Page[BadgeListingItem]):
    """保留定义分页，并提供不受筛选影响的全局计数。"""

    badge_total: int
    award_total: int


class BadgeFields(BaseModel):
    """创建现有三种类别的徽章，图标使用稳定的 HTTPS 地址。"""

    model_config = ConfigDict(extra="forbid")
    name: BadgeName
    type: BadgeType
    intro: BadgeIntro
    image_url: HttpUrl | None = None
    icon_file_id: UUID | None = None

    @field_validator("image_url")
    @classmethod
    def require_https(cls, url: HttpUrl | None) -> HttpUrl | None:
        """拒绝非 HTTPS 地址以及带用户名或密码的地址。"""
        if url is not None and (url.scheme != "https" or url.username is not None or url.password is not None):
            raise ValueError("徽章图标必须使用不带凭据的 HTTPS 地址")
        return url


class CreateBadge(BadgeFields):
    """使用 HTTPS 地址或资料图标创建徽章。"""

    @model_validator(mode="after")
    def validate_icon(self) -> CreateBadge:
        """恰好接受一个非空图标来源。"""
        fields = self.model_fields_set & {"image_url", "icon_file_id"}
        if len(fields) != 1 or any(getattr(self, field) is None for field in fields):
            raise ValueError("请提供一种徽章图标来源")
        return self


class PatchBadge(BadgeFields):
    """保留省略字段，显式 null 不属于可写值。"""

    name: BadgeName | None = None
    type: BadgeType | None = None
    intro: BadgeIntro | None = None
    status: BadgeStatus | None = None
    expected_version: int = Field(ge=0, strict=True)

    @model_validator(mode="after")
    def validate_changes(self) -> PatchBadge:
        """要求至少更新一个属性，且更新值不能为 null。"""
        fields = self.model_fields_set - {"expected_version"}
        if {"image_url", "icon_file_id"} <= fields:
            raise ValueError("请提供一种徽章图标来源")
        if not fields or any(getattr(self, field) is None for field in fields):
            raise ValueError("至少提交一个可更新字段且值不得为空")
        return self


class AwardBody(BaseModel):
    """向成员批量颁发徽章。"""

    model_config = ConfigDict(extra="forbid")
    account_ids: list[SafeID] = Field(min_length=1, max_length=500)
    reason: Annotated[Description, Field(min_length=1)]
    idempotency_key: Key


class AwardQuery(Pagination):
    """按徽章、成员及毫秒时间区间查询流水。"""

    q: Name | None = None
    badge_id: SafeID | None = None
    account_id: SafeID | None = None
    awarded_from: EpochMs | None = None
    awarded_before: EpochMs | None = None

    @model_validator(mode="after")
    def validate_interval(self) -> AwardQuery:
        """保证左闭右开时间区间为正。"""
        if self.awarded_from is not None and self.awarded_before is not None:
            if self.awarded_from >= self.awarded_before:
                raise ValueError("起始时间必须早于结束时间")
        return self


class Award(BaseModel):
    """共享徽章颁发事实以及可用的颁发依据。"""

    badge_award_id: str
    badge_id: str
    owner_id: str
    awarded_at: int
    operator_id: str
    reason: str | None


class AwardHistoryItem(Award):
    """附带当前成员和徽章展示信息的颁发流水。"""

    owner_name: str | None = None
    username: str | None = None
    badge_name: str | None = None
    operator_name: str | None = None


class AwardResult(BaseModel):
    """分别返回本次新增与事前已颁的流水。"""

    created: list[Award]
    already_awarded: list[Award]
