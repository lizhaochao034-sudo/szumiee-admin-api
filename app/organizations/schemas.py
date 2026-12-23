"""组织索引、部门与训练营变更的请求和响应模型。"""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import Name, Page, reject_invalid_text
from app.members.mutations import MemberID

Kind = Literal['department', 'camp']
SafeText = Annotated[str, StringConstraints(min_length=1, max_length=256), AfterValidator(reject_invalid_text)]


class Organization(BaseModel):
    """由成员档案推导的组织摘要。"""

    organization_id: str
    kind: Kind
    name: str
    camp_year: int | None
    member_count: int


class OrganizationDirectory(BaseModel):
    """组织索引及训练营数据来源状态。"""

    items: list[Organization]
    camp_source_available: bool


class CampGroup(BaseModel):
    """设置组长所用的小组标识、当前组长和版本。"""

    group_id: UUID
    name: str
    leader_account_id: str | None
    revision: int
    leader_name: str | None = None
    leader_username: str | None = None


class OrganizationMember(BaseModel):
    """当前成员与其在目标部门的有效职务。"""

    account_id: str
    name: str | None
    school: str | None
    grade: str | None
    titles: list[str]
    username: str | None
    duties: list[str]
    training_status: Literal['active', 'withdrawn'] | None
    camp_role: Literal['leader', 'student'] | None


class OrganizationDetail(Organization):
    """组织属性与筛选后的名单页。"""

    members: Page[OrganizationMember]
    titles_available: bool
    revision: str | None
    groups: list[CampGroup] | None
    active_count: int
    school_count: int
    matched_count: int


class LeaderCandidate(BaseModel):
    """已编组且当前在训的参营成员。"""

    account_id: str
    username: str | None
    name: str
    group_id: UUID


class LeaderChange(BaseModel):
    """指定一个小组的目标组长，空值表示撤销。"""

    model_config = ConfigDict(extra='forbid')
    group_id: UUID
    expected_revision: int = Field(ge=1, le=2**63 - 1, strict=True)
    leader_account_id: MemberID | None


class LeaderBatch(BaseModel):
    """一期训练营内需要原子提交的组长调整。"""

    model_config = ConfigDict(extra='forbid')
    changes: list[LeaderChange] = Field(min_length=1, max_length=100)

    @model_validator(mode='after')
    def unique_groups(self):
        """拒绝一个批次中重复出现的小组。"""
        if len({item.group_id for item in self.changes}) != len(self.changes):
            raise ValueError('小组不能重复')
        return self


class LeaderBatchResult(BaseModel):
    """按请求顺序返回变更后的小组及新版本。"""

    camp_year: int
    groups: list[CampGroup]


class DepartmentChange(BaseModel):
    """指定成员在目标部门的最终归属与职务。"""

    model_config = ConfigDict(extra='forbid')
    account_id: MemberID
    action: Literal['add', 'remove', 'set_role']
    role: Literal['member', 'department_officer', 'department_head'] | None = None
    title: Name | None = None

    @model_validator(mode='after')
    def validate_role(self):
        """限制职务字段组合。"""
        if self.action == 'remove':
            valid = self.role is None and self.title is None
        elif self.role == 'member':
            valid = self.title is None
        else:
            valid = self.role is not None and self.title is not None
        if not valid:
            raise ValueError('请提供有效的部门操作、职务与职称组合')
        return self


class DepartmentBatch(BaseModel):
    """一批需要原子提交的部门变更。"""

    model_config = ConfigDict(extra='forbid')
    expected_revision: str = Field(pattern=r'^[0-9a-f]{64}$')
    changes: list[DepartmentChange] = Field(min_length=1, max_length=100)

    @model_validator(mode='after')
    def unique_accounts(self):
        """保证每个账号只有一个目标状态。"""
        if len({item.account_id for item in self.changes}) != len(self.changes):
            raise ValueError('成员账号不能重复')
        return self


class DepartmentBatchResult(BaseModel):
    """更新后的部门版本和按请求顺序排列的操作结果。"""

    revision: str
    updated_account_ids: list[str]
    unchanged_account_ids: list[str]