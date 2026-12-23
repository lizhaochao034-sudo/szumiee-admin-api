"""通知发送、历史与回执的请求和响应模型。"""

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import Name, reject_invalid_text
from app.notifications.shared import Key, Pagination, SafeID

Kind = Literal["notification", "ta_message", "ta_task"]
HistoryKind = Literal["notification", "ta_message", "ta_task", "legacy"]
Status = Literal["sent", "partially_sent", "no_recipients"]
MAX_RECIPIENTS = 5000


class Audience(BaseModel):
    """指定成员账号或按当前任职角色和院系组合圈选。"""

    model_config = ConfigDict(extra="forbid")
    account_ids: list[SafeID] = Field(default_factory=list, max_length=500)
    roles: list[SafeID] = Field(default_factory=list, max_length=20)
    department: Name | None = None

    @model_validator(mode="after")
    def require_selection(self) -> Audience:
        """要求调用方显式指定选人条件。"""
        if not (self.account_ids or self.roles or self.department):
            raise ValueError("至少选择一个成员或分组条件")
        return self


class Recipient(BaseModel):
    """表示能从成员目录定位的一个接收者。"""

    account_id: str
    name: str


class Preview(BaseModel):
    """返回去重受众、不可达成员和受众总数。"""

    recipients: list[Recipient]
    recipient_count: int
    unreachable_account_ids: list[str]


class NotificationQuery(Pagination):
    """筛选已发送的通知和助教任务。"""

    kind: HistoryKind | None = None
    status: Status | None = None


class ReceiptQuery(Pagination):
    """向回执分页语句绑定路径中的消息标识。"""

    message_id: SafeID


class Send(BaseModel):
    """发送即时消息，或附带截止时间的助教任务。"""

    model_config = ConfigDict(extra="forbid")
    kind: Kind
    title: Name
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10000),
                       AfterValidator(reject_invalid_text)]
    audience: Audience
    deadline_at: int | None = Field(None, strict=True, ge=0, le=253402300799999)
    idempotency_key: Key

    @model_validator(mode="after")
    def validate_deadline(self) -> Send:
        """仅助教任务接受且必须提供截止时间。"""
        if (self.kind == "ta_task") != (self.deadline_at is not None):
            raise ValueError("仅助教任务必须设置截止时间")
        return self


class Notification(BaseModel):
    """后台历史中的消息快照和当前回执计数，时间为 Unix 毫秒。"""

    id: str
    kind: HistoryKind
    status: Status
    title: str
    content: str
    sender_id: str
    sent_at: int
    deadline_at: int | None
    recipient_count: int
    read_count: int
    deleted_count: int
    unreachable_count: int


class NotificationHistoryItem(Notification):
    """历史条目可附共享管理员的当前显示名。"""

    sender_name: str | None = None


class RecipientReceipt(Recipient):
    """按当前回执保存的接收人及阅读状态。"""

    is_read: bool
    is_deleted: bool


class SendResult(BaseModel):
    """返回发送时的消息和受众快照。"""

    notification: Notification
    unreachable_account_ids: list[str]


__all__ = [
    "Audience", "HistoryKind", "Kind", "MAX_RECIPIENTS", "Notification", "NotificationHistoryItem",
    "NotificationQuery", "Preview", "ReceiptQuery", "Recipient", "RecipientReceipt", "Send", "SendResult",
    "Status",
]
