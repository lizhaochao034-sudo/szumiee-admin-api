"""从共享认证表读取工作台记录及已颁证书。"""

from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.certification.schemas import (
    Application, ApplicationDetail, ApplicationPage, ApplicationQuery, Certificate, CertificateQuery,
    ApplicationMaterialRef, CourseEvidence, FinalReviewAudit, RejectionSnapshot, ReviewSnapshot,
)
from app.learning.common import MAX_OFFSET, Page

# 数据库保留原状态，工作台阶段仅用于分组筛选。
_APPLICATION_COLUMNS = """
    c.certification_id AS application_id, c.student_id AS account_id,
           (a.personal).name AS name, a.username, (a.personal).school AS school, c.level, c.status,
           COALESCE(NULLIF(c.admin_name, ''), NULLIF(c.minister_name, '')) AS reviewer_name,
           c.submitted_at::bigint AS submitted_at_ms,
           CASE WHEN c.status = 'submitted' THEN 'department_review'
                WHEN c.status IN ('minister_approved', 'processing') THEN 'admin_review'
                ELSE 'completed' END AS stage
"""
_APPLICATION_SOURCE = "FROM zg.certification c JOIN zg.account a ON a.account_id = c.student_id"
_APPLICATION_FILTER = """
     WHERE (CAST(:school AS text) IS NULL OR school = :school)
       AND (CAST(:q AS text) IS NULL OR strpos(lower(COALESCE(name, '')), lower(:q)) > 0
            OR strpos(lower(COALESCE(username, '')), lower(:q)) > 0
            OR strpos(lower(account_id), lower(:q)) > 0)
       AND (CAST(:level AS text) IS NULL OR level = :level)
       AND (CAST(:stage AS text) IS NULL OR stage = :stage)
       AND (CAST(:status AS text) IS NULL OR status = :status)
"""


def _ordinary_application_filter(connection: Connection) -> str:
    """按独立授级流水排除人工证书，兼容迁移前的共享库。

    Args:
        connection: 调用方已开启只读快照的连接。

    Returns:
        适用于别名 c 的固定筛选条件。
    """
    conditions = []
    for audit_table in ("admin_manual_certification_award", "admin_manual_certification_award_batch_item"):
        exists = connection.scalar(text("SELECT to_regclass(:table_name) IS NOT NULL"),
                                   {"table_name": f"zg.{audit_table}"})
        if exists:
            conditions.append(f"""NOT EXISTS (
                SELECT 1 FROM zg.{audit_table} award WHERE award.certificate_id = c.certification_id
            )""")
    return " AND ".join(conditions) if conditions else "TRUE"


def read_applications(connection: Connection, query: ApplicationQuery) -> ApplicationPage:
    """查询指定范围的申请页及总数。

    Args:
        connection: 调用方已开启只读快照的连接。
        query: 学校、级别、阶段、状态和分页条件。

    Returns:
        按提交时间倒序、申请编号升序排列的申请页及总数。
    """
    ordinary = _ordinary_application_filter(connection)
    filtered = (f" FROM (SELECT {_APPLICATION_COLUMNS} {_APPLICATION_SOURCE} WHERE {ordinary}) "
                f"application {_APPLICATION_FILTER}")
    params = query.model_dump() | {"fetch_count": query.limit + 1}
    total = connection.execute(text("SELECT count(*)" + filtered), params).scalar_one()
    pending_total = connection.scalar(text(f"""
        SELECT count(*) {_APPLICATION_SOURCE}
        WHERE {ordinary} AND c.status IN ('submitted', 'minister_approved', 'processing')
          AND c.submitted_at IS NOT NULL
    """))
    rows = connection.execute(text("SELECT *" + filtered + """
        ORDER BY submitted_at_ms DESC NULLS LAST, application_id
        LIMIT :fetch_count OFFSET :offset
    """), params).mappings().all()
    next_offset = query.offset + query.limit
    return ApplicationPage(
        items=[Application.model_validate(row) for row in rows[:query.limit]], total=total,
        pending_total=pending_total,
        next_offset=next_offset if len(rows) > query.limit and next_offset <= MAX_OFFSET else None,
    )


def _review(reviewer_id: str | None, reviewer_name: str | None, at_ms: int | None) -> ReviewSnapshot | None:
    """整理已持久化的审核人员和时间。

    Args:
        reviewer_id: 审核人业务标识。
        reviewer_name: 审核时保存的姓名。
        at_ms: Unix 毫秒时间。

    Returns:
        已保存的审核摘要，或 None。
    """
    if reviewer_id is None or reviewer_name is None:
        return None
    return ReviewSnapshot(reviewer_id=reviewer_id, reviewer_name=reviewer_name, at_ms=at_ms)


def _read_final_review_audit(connection: Connection, application_id: str) -> FinalReviewAudit | None:
    """读取后台终审流水，兼容未迁移或未授予审计读取权限的学习库。

    Args:
        connection: 调用方已开启只读快照的连接。
        application_id: 认证申请主键。

    Returns:
        可读取的终审流水，或 None。
    """
    can_read = connection.scalar(text("""
        SELECT has_table_privilege(to_regclass('zg.admin_certification_audit'), 'SELECT')
    """))
    if not can_read:
        return None
    audit = connection.execute(text("""
        SELECT action, operator_admin_id AS reviewer_id, operator_name AS reviewer_name,
               from_status, to_status, reviewed_at_ms, reason, supplement_items
          FROM zg.admin_certification_audit
         WHERE certification_id = :application_id
    """), {"application_id": application_id}).mappings().one_or_none()
    return FinalReviewAudit.model_validate(audit) if audit is not None else None


def _read_material_refs(connection: Connection, application_id: str) -> list[ApplicationMaterialRef] | None:
    """读取本次申请的显式作业引用，兼容旧库及最小权限连接。

    Args:
        connection: 调用方开启只读快照的连接。
        application_id: 申请主键。

    Returns:
        已登记的作业引用。不可读或缺少权威关联时返回 None。
    """
    can_read = connection.scalar(text("""
        SELECT has_table_privilege(to_regclass('zg.certification_application_material'), 'SELECT')
    """))
    if not can_read:
        return None
    rows = connection.execute(text("""
        SELECT course_id, submission_id
          FROM zg.certification_application_material
         WHERE certification_id = :application_id
         ORDER BY course_id, submission_id
    """), {"application_id": application_id}).mappings().all()
    return [ApplicationMaterialRef.model_validate(row) for row in rows] or None


def _read_previous_application(connection: Connection, application_id: str) -> str | None:
    """读取提交端显式登记的补交前序申请编号。

    Args:
        connection: 调用方开启只读快照的连接。
        application_id: 当前认证申请编号。

    Returns:
        前序申请编号。关联未登记、未迁移或未授权时返回 None。
    """
    can_read = connection.scalar(text("""
        SELECT has_table_privilege(to_regclass('zg.certification_resubmission'), 'SELECT')
    """))
    if not can_read:
        return None
    return connection.scalar(text("""
        SELECT previous_certification_id FROM zg.certification_resubmission
        WHERE certification_id = :application_id
    """), {"application_id": application_id})


def _read_course_evidence(connection: Connection, application_id: str) -> list[CourseEvidence] | None:
    """仅返回该申请明确登记的课程证据。"""
    can_read = connection.scalar(text("""
        SELECT has_table_privilege(to_regclass('zg.certification_course_evidence'), 'SELECT')
    """))
    if not can_read:
        return None
    rows = connection.execute(text("""
        SELECT course_name, learning_status, report_result, report_reviewer, teaching_assistant, qualification
          FROM zg.certification_course_evidence
         WHERE certification_id = :application_id
         ORDER BY position
    """), {"application_id": application_id}).mappings().all()
    return [CourseEvidence.model_validate(row) for row in rows] or None


def read_application(connection: Connection, application_id: str) -> ApplicationDetail | None:
    """按认证申请主键读取状态和审核摘要。

    Args:
        connection: 调用方已开启只读快照的连接。
        application_id: 认证申请主键。

    Returns:
        匹配的申请详情，或 None。
    """
    ordinary = _ordinary_application_filter(connection)
    row = connection.execute(text(f"""
        SELECT {_APPLICATION_COLUMNS},
               c.minister_id, c.minister_name, c.minister_at::bigint AS minister_at_ms,
               c.admin_id, c.admin_name, c.admin_at::bigint AS admin_at_ms,
               c.reject_reason, c.rejected_by, c.rejected_at::bigint AS rejected_at_ms
        {_APPLICATION_SOURCE}
        WHERE c.certification_id = :application_id AND {ordinary}
    """), {"application_id": application_id}).mappings().one_or_none()
    if row is None:
        return None
    rejection = None
    if row["status"] == "rejected":
        rejection = RejectionSnapshot(reason=row["reject_reason"], operator_id=row["rejected_by"],
                                      at_ms=row["rejected_at_ms"])
    material_refs = _read_material_refs(connection, application_id)
    return ApplicationDetail(
        **Application.model_validate(row).model_dump(),
        department_review=_review(row["minister_id"], row["minister_name"], row["minister_at_ms"]),
        admin_review=_review(row["admin_id"], row["admin_name"], row["admin_at_ms"]),
        final_review_audit=_read_final_review_audit(connection, application_id),
        rejection=rejection, material_refs=material_refs,
        previous_application_id=_read_previous_application(connection, application_id),
        material_status="linked" if material_refs else "association_unavailable",
        course_evidence=_read_course_evidence(connection, application_id),
    )


def read_certificates(connection: Connection, query: CertificateQuery) -> Page[Certificate]:
    """列出正式通过且具有证书引用的记录。

    Args:
        connection: 调用方已开启只读快照的连接。
        query: 学员账号、级别及分页条件。

    Returns:
        按审批时间倒序、证书编号升序排列的证书元数据页。
    """
    rows = connection.execute(text("""
        SELECT c.certification_id AS certificate_id, c.student_id AS account_id,
               (a.personal).name AS name, (a.personal).school AS school, c.level, c.status,
               c.admin_at::bigint AS approved_at_ms
          FROM zg.certification c JOIN zg.account a ON a.account_id = c.student_id
         WHERE c.status = 'passed' AND NULLIF(btrim(c.cert_url), '') IS NOT NULL
           AND (CAST(:account_id AS text) IS NULL OR c.student_id = :account_id)
           AND (CAST(:level AS text) IS NULL OR c.level = :level)
         ORDER BY approved_at_ms DESC NULLS LAST, certificate_id
         LIMIT :fetch_count OFFSET :offset
    """), query.model_dump() | {"fetch_count": query.limit + 1}).mappings().all()
    next_offset = query.offset + query.limit
    return Page[Certificate](
        items=[Certificate.model_validate(row) for row in rows[:query.limit]],
        next_offset=next_offset if len(rows) > query.limit and next_offset <= MAX_OFFSET else None,
    )
