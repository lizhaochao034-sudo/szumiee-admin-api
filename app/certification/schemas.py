"""定义认证申请和证书列表的 HTTP 契约。"""

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from app.learning.common import Limit, Offset, Page, reject_invalid_text

Level = Literal["初阶", "中阶", "高阶", "卓越"]
Status = Literal["submitted", "minister_approved", "processing", "rejected", "passed"]
Stage = Literal["department_review", "admin_review", "completed"]
ReviewAction = Literal["return", "approve", "reject"]
FilterText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256),
                       AfterValidator(reject_invalid_text)]


class ApplicationQuery(BaseModel):
    """认证申请列表的交叉筛选与偏移分页。"""

    q: FilterText | None = None
    school: FilterText | None = None
    level: Level | None = None
    stage: Stage | None = None
    status: Status | None = None
    offset: Offset = 0
    limit: Limit = 20


class Application(BaseModel):
    """一项认证申请的状态、阶段及申请人摘要。"""

    application_id: str
    account_id: str
    name: str | None
    username: str | None = None
    reviewer_name: str | None = None
    school: str | None
    level: Level
    stage: Stage
    status: Status
    submitted_at_ms: int | None


class ApplicationPage(Page[Application]):
    """申请页与采用相同筛选条件的申请总数。"""

    total: int
    pending_total: int


class ReviewSnapshot(BaseModel):
    """审核记录所保存的人员和时间快照。"""

    reviewer_id: str
    reviewer_name: str
    at_ms: int | None


class RejectionSnapshot(BaseModel):
    """已记录的驳回原因、操作者和时间。"""

    reason: str
    operator_id: str
    at_ms: int


class SupplementItem(BaseModel):
    """一项认证材料及其补充要求。"""

    model_config = ConfigDict(extra="forbid")
    field: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
                     AfterValidator(reject_invalid_text)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
                           AfterValidator(reject_invalid_text)]


class FinalReviewAudit(BaseModel):
    """后台终审已提交的决定及补充要求。"""

    action: ReviewAction
    reviewer_id: str
    reviewer_name: str
    from_status: Literal["minister_approved"]
    to_status: Literal["processing", "rejected"]
    reviewed_at_ms: int
    reason: str | None
    supplement_items: list[SupplementItem]


class ApplicationMaterialRef(BaseModel):
    """培养端为本次申请登记的课程作业引用。"""

    course_id: str
    submission_id: str


class CourseEvidence(BaseModel):
    """随指定申请留存的课程证据。"""

    course_name: str
    learning_status: str | None
    report_result: str | None
    report_reviewer: str | None
    teaching_assistant: str | None
    qualification: str | None


class ApplicationDetail(Application):
    """认证申请详情及现有记录能够确认的审核摘要。"""

    department_review: ReviewSnapshot | None
    admin_review: ReviewSnapshot | None
    final_review_audit: FinalReviewAudit | None
    rejection: RejectionSnapshot | None
    previous_application_id: str | None
    material_refs: list[ApplicationMaterialRef] | None
    material_status: Literal["association_unavailable", "linked"]
    course_evidence: list[CourseEvidence] | None = None


class CertificateQuery(BaseModel):
    """已颁证书的筛选条件，状态固定为通过。"""

    account_id: FilterText | None = None
    level: Level | None = None
    status: Literal["passed"] = "passed"
    offset: Offset = 0
    limit: Limit = 20


class Certificate(BaseModel):
    """已颁证书的元数据，编号沿用正式认证记录。"""

    certificate_id: str
    account_id: str
    name: str | None
    school: str | None
    level: Level
    status: Literal["passed"]
    approved_at_ms: int | None
