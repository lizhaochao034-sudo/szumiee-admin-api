"""在出具方事务中登记普通认证证书并回写人员档案。"""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.certification.issuer_artifacts import verify_certificate

LEVELS = ("初阶", "中阶", "高阶", "卓越")


def register_issuance(connection: Connection, application_id: str, artifact_id: UUID) -> str:
    """将已终审的申请与受管 PDF 绑定，并原子更新人员档案。

    Args:
        connection: 出具方使用的已开启事务的写连接。调用方负责提交或回滚。
        application_id: 终审后处于 processing 的普通认证申请编号。
        artifact_id: 由出具方生成的 PDF 与清单文件 UUID。

    Returns:
        已登记的受管 PDF 引用。同一申请与文件重试返回原引用。

    Raises:
        HTTPException: 找不到申请，申请状态冲突，或证书清单和文件校验失败。
        SQLAlchemyError: 数据库拒绝状态更新或档案回写，调用方须回滚事务。
    """
    params = {"application_id": application_id}
    row = connection.execute(text("""
        SELECT student_id, level, status, admin_name, cert_url
          FROM zg.certification WHERE certification_id = :application_id FOR UPDATE
    """), params).one_or_none()
    if row is None:
        raise HTTPException(404, "认证申请不存在")
    if row.status == "passed" and row.cert_url == f"certificate-pdf:{artifact_id}.pdf":
        return row.cert_url
    if row.status != "processing" or row.level not in LEVELS or not row.admin_name:
        raise HTTPException(409, "认证申请尚不能签发")
    params.update(account_id=row.student_id, level=row.level, approver=row.admin_name)
    params["cert_url"] = verify_certificate(artifact_id, account_id=row.student_id, level=row.level,
                                           application_id=application_id)
    if connection.scalar(text("""
        SELECT account_id FROM zg.account WHERE account_id = :account_id FOR NO KEY UPDATE
    """), params) is None:
        raise HTTPException(409, "申请没有对应的学员档案")
    connection.execute(text("""
        UPDATE zg.certification SET cert_url = :cert_url, status = 'passed'
         WHERE certification_id = :application_id
    """), params)
    passed = connection.scalars(text("""
        SELECT level FROM zg.certification WHERE student_id = :account_id AND status = 'passed'
    """), params).all()
    params["highest_level"] = next(level for level in reversed(LEVELS) if level in passed)
    updated = connection.execute(text("""
        UPDATE zg.account a
           SET personal.engineer_level = :highest_level,
               achievements.certifications = CASE WHEN EXISTS (
                   SELECT 1 FROM unnest((a.achievements).certifications) AS ref
                    WHERE ref.certification_id = :application_id
               ) THEN (a.achievements).certifications ELSE array_append(
                   COALESCE((a.achievements).certifications, ARRAY[]::zg.acct_certification_ref[]),
                   ROW(:application_id, :level, true, clock_timestamp(), :approver,
                       :cert_url)::zg.acct_certification_ref)
               END
         WHERE a.account_id = :account_id
    """), params)
    if updated.rowcount != 1:
        raise HTTPException(409, "学员档案未更新")
    return params["cert_url"]
