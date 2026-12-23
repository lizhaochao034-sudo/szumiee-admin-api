"""助教任期、分工与撤任的请求和响应模型。"""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import Query
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import reject_invalid_text
from app.members.mutations import MemberID

Identifier = Annotated[str, StringConstraints(min_length=1, max_length=256), AfterValidator(reject_invalid_text)]
Search = Annotated[str, Query(max_length=128), AfterValidator(reject_invalid_text)]
AssistantType = Literal['association', 'camp']
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
                   AfterValidator(reject_invalid_text)]


class Scope(BaseModel):
    """助教分工的完整范围。"""

    model_config = ConfigDict(extra='forbid')
    course_ids: list[MemberID] = Field(max_length=100)
    route_ids: list[MemberID] = Field(max_length=100)
    grades: list[MemberID] = Field(max_length=100)
    classroom_ids: list[MemberID] = Field(max_length=100)

    @model_validator(mode='after')
    def normalize(self):
        """拒绝重复值并固定集合的返回顺序。"""
        for name in Scope.model_fields:
            values = getattr(self, name)
            if len(values) != len(set(values)) or any(not value.strip() for value in values):
                raise ValueError('分工标识不能为空或重复')
            setattr(self, name, sorted(values))
        return self


class ScopeUpdate(Scope):
    """使用目录上次返回的版本保存完整分工，并可登记任命类别。"""

    expected_revision: str = Field(pattern=r'^[0-9a-f]{64}$')
    kind: Literal['association', 'camp'] | None = None
    camp_year: int | None = Field(default=None, ge=1900, le=9999, strict=True)

    @model_validator(mode='after')
    def validate_kind(self):
        """训练营分配必须带期次，其余类别不得带期次。"""
        if self.kind == 'camp' and self.camp_year is None:
            raise ValueError('训练营助教必须指定期次')
        if self.kind != 'camp' and self.camp_year is not None:
            raise ValueError('仅训练营助教可指定期次')
        return self


class ScopeResult(BaseModel):
    """已保存的当前分工及后续写入使用的版本。"""

    assistant_id: str
    revision: str
    course_ids: list[str]
    route_ids: list[str]
    grades: list[str]
    classroom_ids: list[str]
    course_names: dict[str, str] = Field(default_factory=dict)
    course_routes: dict[str, list[str]] = Field(default_factory=dict)
    classroom_names: dict[str, str] = Field(default_factory=dict)


class Assistant(BaseModel):
    """单条助教任期及其当前课程。"""

    assistant_id: str
    account_id: str
    name: str
    school: str | None
    title: str
    username: str | None
    grade: str | None
    department: str | None
    assistant_type: Literal['association', 'camp'] | None
    camp_year: int | None
    started_at: datetime | None
    ended_at: datetime | None
    active_course_ids: list[str]
    assignments: ScopeResult | None = None


class Counts(BaseModel):
    """应用成员、课程和搜索筛选后的任期数。"""

    active: int
    ended: int


class Statistics(BaseModel):
    """未筛选的在任人员统计。"""

    total: int
    association: int | None
    camp: int | None
    schools: list[str]


class TutorOptions(BaseModel):
    """新增分配弹窗使用的年级、已发布课程与训练营教室选项。"""

    grades: list[str]
    courses: dict[str, str]
    rooms: dict[str, dict[str, str]]


class Directory(BaseModel):
    """助教任期分页和同范围的分类计数。"""

    items: list[Assistant]
    next_offset: int | None
    counts: Counts
    statistics: Statistics


class Appointment(BaseModel):
    """任命时指定成员和助教类别，训练营助教另需指定期次。"""

    model_config = ConfigDict(extra='forbid')
    account_id: MemberID
    assistant_type: AssistantType
    camp_year: int | None = Field(default=None, ge=1900, le=9999, strict=True)

    @model_validator(mode='after')
    def validate_scope(self):
        """检查期次是否与助教类别匹配。"""
        if self.assistant_type == 'camp' and self.camp_year is None:
            raise ValueError('训练营助教必须指定期次')
        if self.assistant_type != 'camp' and self.camp_year is not None:
            raise ValueError('仅训练营助教可指定期次')
        return self


class AppointmentResult(Appointment):
    """返回已生效任期及此次提交的处理结果。"""

    assistant_id: str
    started_at: datetime
    result: Literal['appointed', 'unchanged']


class RevocationBatch(BaseModel):
    """指定唯一的助教任期和撤任原因。"""

    model_config = ConfigDict(extra='forbid')
    assistant_ids: list[MemberID] = Field(min_length=1, max_length=100)
    reason: Reason

    @model_validator(mode='after')
    def unique_ids(self):
        """校验批次内任期标识唯一。"""
        if len(set(self.assistant_ids)) != len(self.assistant_ids):
            raise ValueError('助教任期不能重复')
        return self


class RevocationItem(BaseModel):
    """一条任期的撤任结果。"""

    assistant_id: str
    result: Literal['revoked', 'already_ended', 'not_found']


class RevocationResult(BaseModel):
    """按请求顺序返回的撤任结果。"""

    items: list[RevocationItem]
