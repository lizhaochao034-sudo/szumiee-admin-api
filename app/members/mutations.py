"""以受控写连接维护成员档案和培训状态。"""

from collections.abc import Iterator
from contextlib import contextmanager
from time import monotonic
from typing import Annotated, Literal

from fastapi import HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import check_origin
from app.auth.schemas import Identity
from app.core.config import MemberWriteSettings
from app.learning.common import Name, reject_invalid_text
from app.learning.dependencies import learning_engine
from app.learning.diagnostics import database_unavailable
from app.members.repository import get_member
from app.members.schemas import AssociationStatus, MemberDetail, TrainingStatus

MemberID = Annotated[str, StringConstraints(min_length=1, max_length=256), AfterValidator(reject_invalid_text)]


class MemberPatch(BaseModel):
    """部分更新成员的基础个人资料。"""

    model_config = ConfigDict(extra="forbid")
    expected_revision: str = Field(pattern=r"^[0-9]{1,10}$")
    name: Name | None = None
    school: Name | None = None
    major: Name | None = None
    grade: Name | None = None
    student_number: Name | None = None

    @model_validator(mode="after")
    def check_fields(self):
        """要求有字段可保存，仅学号可显式清除。"""
        fields = self.model_fields_set - {"expected_revision"}
        if not fields or any(getattr(self, field) is None for field in fields - {"student_number"}):
            raise ValueError("请提供有效的档案变更")
        return self


class TrainingChange(BaseModel):
    """提交一批成员的目标培训状态。"""

    model_config = ConfigDict(extra="forbid")
    account_ids: list[MemberID] = Field(min_length=1, max_length=100)
    target_status: TrainingStatus

    @model_validator(mode="after")
    def check_duplicates(self):
        """拒绝同一批次中的重复账号。"""
        if len(set(self.account_ids)) != len(self.account_ids):
            raise ValueError("成员账号不能重复")
        return self


class AssociationStatusChange(BaseModel):
    """提交成员协会关系状态和预期档案版本。"""

    model_config = ConfigDict(extra="forbid")
    expected_revision: str = Field(pattern=r"^[0-9]{1,10}$")
    status: AssociationStatus


class TrainingResult(BaseModel):
    """单个成员调整结果。"""

    account_id: str
    result: Literal["updated", "unchanged", "not_found", "not_student"]
    training_status: TrainingStatus | None = None


class TrainingBatch(BaseModel):
    """按请求顺序返回每个成员的结果。"""

    items: list[TrainingResult]


@contextmanager
def write_connection(request: Request, admin: Identity) -> Iterator[Connection]:
    """校验可信来源与有业务权限的管理员权限后建立有界写事务。

    Args:
        request: 提供来源和配置的请求。
        admin: 已认证的管理身份。

    Yields:
        独立成员写入连接。
    """
    check_origin(request)
    settings = request.app.state.settings
    config = settings if settings.production_strict else MemberWriteSettings()
    if not admin.business_admin or not config.admin_member_write_enabled:
        raise HTTPException(403, "成员写入权限未开放")
    started = monotonic()
    try:
        if config.admin_member_write_database_url is None:
            raise database_unavailable(request, "members.write", started, "成员写入数据库尚未配置")
        with learning_engine(config.admin_member_write_database_url.get_secret_value()).begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            yield connection
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, "members.write", started, "成员数据暂不可写", error) from None


def update_member(connection: Connection, account_id: str, patch: MemberPatch) -> MemberDetail:
    """用档案行版本进行条件更新并在同一事务回读。

    Args:
        connection: 成员写事务连接。
        account_id: 成员档案主键。
        patch: 局部更新值和预期行版本。

    Returns:
        包含新版本的成员档案。

    Raises:
        HTTPException: 成员不存在或预期行版本失效。
    """
    fields = patch.model_dump(exclude_unset=True, exclude={"expected_revision"})
    assignments = ", ".join(f"personal.{key} = :{key}" for key in fields)
    updated = connection.scalar(text(f"""
        UPDATE zg.account SET {assignments}
        WHERE account_id = :account_id AND xmin::text = :revision
        RETURNING account_id
    """), {**fields, "account_id": account_id, "revision": patch.expected_revision})
    member = get_member(connection, account_id)
    if member is None:
        raise HTTPException(404, "成员不存在")
    if updated is None:
        raise HTTPException(409, "成员档案已变化，请重新读取")
    return member


_STATUS_LABELS = {"active": ("训练中", "培训中", "正在培训"), "withdrawn": ("退出培训", "退出训练")}


def change_training(connection: Connection, change: TrainingChange) -> TrainingBatch:
    """批量修改现有学员的培训状态，保留身份任期及凭证。

    Args:
        connection: 成员写事务连接。
        change: 目标状态和去重后的成员 ID。

    Returns:
        按请求顺序排列的逐项结果。
    """
    params = {"ids": change.account_ids}
    rows = connection.execute(text("""
        SELECT a.account_id, (a.personal).training_status AS current_status
        FROM zg.account a WHERE a.account_id = ANY(CAST(:ids AS text[]))
        ORDER BY a.account_id FOR UPDATE
    """), params).mappings().all()
    current = {row["account_id"]: row["current_status"] for row in rows}
    students = set(connection.scalars(text("""
        SELECT account_id FROM zg.account_term
        WHERE account_id = ANY(CAST(:ids AS text[])) AND kind = 'student' AND ended_at IS NULL
        ORDER BY account_id, term_id FOR SHARE
    """), params))
    labels = _STATUS_LABELS[change.target_status]
    changed = [key for key in current if key in students and current[key] not in labels]
    if changed:
        connection.execute(text("""
            UPDATE zg.account SET personal.training_status = :label
            WHERE account_id = ANY(CAST(:ids AS text[]))
        """), {"ids": changed, "label": labels[0]})
    changed_ids = set(changed)
    items = []
    for key in change.account_ids:
        if key not in current:
            items.append(TrainingResult(account_id=key, result="not_found"))
        elif key not in students:
            items.append(TrainingResult(account_id=key, result="not_student"))
        else:
            outcome = "updated" if key in changed_ids else "unchanged"
            items.append(TrainingResult(account_id=key, result=outcome, training_status=change.target_status))
    return TrainingBatch(items=items)
