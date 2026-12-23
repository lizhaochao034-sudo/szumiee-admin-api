"""定义成员名单查询及档案的 HTTP 数据结构。"""

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field

from app.learning.common import MAX_OFFSET, Page, reject_invalid_text

SafeText = Annotated[str, AfterValidator(reject_invalid_text)]
TrainingStatus = Literal["active", "withdrawn"]
AssociationStatus = Literal["in_association", "withdrawn", "graduated", "non_association"]


class MemberQuery(BaseModel):
    """成员名单的组合筛选与分页参数。"""

    q: SafeText = Field(default="", max_length=120, description="姓名或登录账号的子串。")
    school: SafeText | None = Field(default=None, min_length=1, max_length=120)
    grade: SafeText | None = Field(default=None, min_length=1, max_length=120)
    department: SafeText | None = Field(default=None, min_length=1, max_length=120)
    identity: Literal["student", "ta", "lecturer", "department_officer", "department_head", "camp_leader"] | None = None
    training_status: TrainingStatus | None = None
    association_status: AssociationStatus | None = None
    offset: int = Field(default=0, ge=0, le=MAX_OFFSET)
    limit: int = Field(default=20, ge=1, le=100)


class MemberSummary(BaseModel):
    """供成员列表和选人使用的档案摘要。"""

    account_id: str
    username: str
    name: str
    school: str | None
    grade: str | None
    department: str | None
    roles: list[str]
    camp_departments: list[str] = Field(default_factory=list)
    training_status: TrainingStatus | None
    association_status: AssociationStatus


class MemberPage(Page[MemberSummary]):
    """成员名单分页及分页前的命中数。"""

    matched_count: int


class MemberCampGroup(BaseModel):
    """来自正式小组名单的参营小组。"""

    year: int
    name: str
    is_leader: bool


class MemberDetail(MemberSummary):
    """成员档案详情及当前可用的参营信息。"""

    revision: str | None = None
    major: str | None
    student_number: str | None
    avatar_url: str | None
    engineer_level: str | None
    department_duties: list[str] = Field(default_factory=list)
    current_course: str | None = None
    camp_groups: list[MemberCampGroup] | None = None
    camp_years: list[int] | None = Field(description="参营年度。来源不可用时为 null，已知无记录时为空数组。")
