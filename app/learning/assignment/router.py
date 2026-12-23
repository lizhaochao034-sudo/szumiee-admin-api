"""课程大作业与附件接口。"""

from contextlib import contextmanager
from time import monotonic
from typing import Annotated
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Path, Request, Response
from pydantic import BaseModel
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.learning.assignment.contract import DOWNLOAD_RESPONSES, UPLOAD_ERRORS, multipart_contract
from app.learning.assignment.files import pdf_ref, run_file_write, store_file
from app.learning.assignment.uploads import AssignmentInput, MAX_ATTACHMENTS, MAX_FILE_BYTES, parse_upload
from app.learning.dependencies import learning_connection, learning_engine
from app.learning.diagnostics import database_unavailable
from app.learning.permissions import creatorSettings

COURSE_PATH = "/courses/{course_id}/assignments"
ASSIGNMENT_PATH = COURSE_PATH + "/{assignment_id}"
router = APIRouter(prefix=PREFIX, tags=["learning-assignments"], route_class=AuthRoute)
BusinessId = Annotated[str, Path(min_length=1, max_length=128)]
STEPS = ["提交材料", "助教审核", "确定汇报时间", "汇报通过"]


class FileRef(BaseModel):
    """记录附件的文件标识、原名、字节数及下载路径。"""

    file_id: UUID
    original_name: str
    size_bytes: int
    download_url: str


class Assignment(BaseModel):
    """返回大作业定义、附件引用和并发编辑使用的版本。"""

    assignment_id: str
    course_id: str
    name: str
    description: str | None
    revision: str
    requirement_pdf: FileRef | None = None
    attachments: list[FileRef]


class AssignmentList(BaseModel):
    """返回课程的大作业列表及当前会话的写入能力。"""

    items: list[Assignment]
    can_write: bool


def can_write(request: Request, admin: Admin) -> bool:
    """判断当前会话是否能使用大作业写入口。

    Args:
        request: 提供大作业写入配置。
        admin: 已认证的管理员。

    Returns:
        有业务权限的管理员且大作业写入已配置时返回 True。
    """
    settings = request.app.state.settings
    return (
        admin.business_admin and settings.learning_assignment_write_enabled
        and settings.learning_write_url("assignment") is not None
    )


def require_course(connection, course_id: str) -> None:
    """验证目标课程存在，以区分未知课程和空作业列表。

    Args:
        connection: 当前共享库连接。
        course_id: 待核对的课程编号。

    Raises:
        HTTPException: 课程不存在时返回 404。
        SQLAlchemyError: 查询失败。
    """
    row = connection.execute(text("SELECT 1 FROM zg.course WHERE course_id = :course_id"),
                             dict(course_id=course_id)).first()
    if row is None:
        raise HTTPException(404, "课程不存在")


def load_assignments(connection, course_id: str, assignment_id: str | None = None) -> list[Assignment]:
    """读取作业元数据并按用途拼装下载引用。

    Args:
        connection: 当前共享库连接。
        course_id: 作业所属课程。
        assignment_id: 可选的单作业过滤条件。

    Returns:
        按创建时间和作业编号排序的作业列表。

    Raises:
        SQLAlchemyError: 查询失败。
        ValidationError: 库内记录不符合响应模型。
    """
    assignments = connection.execute(text("""
        SELECT assignment_id, course_id, name, description, xmin::text AS revision
        FROM zg.assignment WHERE course_id = :course_id
        AND (CAST(:assignment_id AS text) IS NULL OR assignment_id = :assignment_id)
        ORDER BY created_at, assignment_id
    """), dict(course_id=course_id, assignment_id=assignment_id)).mappings()
    by_id = {row["assignment_id"]: Assignment(**row, attachments=[], requirement_pdf=None) for row in assignments}
    files = connection.execute(text("""
        SELECT f.assignment_id, f.kind, f.file_id, f.original_name,
               COALESCE(f.size_bytes, octet_length(f.payload)) AS size_bytes
        FROM zg.assignment_file f JOIN zg.assignment a USING (assignment_id)
        WHERE a.course_id = :course_id
        AND (CAST(:assignment_id AS text) IS NULL OR f.assignment_id = :assignment_id)
        ORDER BY f.created_at, f.file_id
    """), dict(course_id=course_id, assignment_id=assignment_id)).mappings()
    # 缺失的大小由数据库计算，只返回元数据，下载时才返回文件内容。
    for row in files:
        item = by_id[row["assignment_id"]]
        address = ASSIGNMENT_PATH.format(course_id=quote(course_id, safe=""),
                                         assignment_id=quote(item.assignment_id, safe=""))
        ref = FileRef(file_id=row["file_id"], original_name=row["original_name"], size_bytes=row["size_bytes"],
                      download_url=f"{PREFIX}{address}/files/{row['file_id']}/download")
        if row["kind"] == "requirement":
            item.requirement_pdf = ref
        else:
            item.attachments.append(ref)
    return list(by_id.values())


@router.get(COURSE_PATH)
def list_assignments(request: Request, admin: Admin, course_id: BusinessId) -> AssignmentList:
    """\f
    GET /api/auth/learning/courses/{course_id}/assignments。

    读取课程内的全部大作业及界面所需的写入能力。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 大作业所属课程编号。

    Returns:
        作业、附件元数据和当前管理员的编辑能力。

    Raises:
        HTTPException: 角色无权读取时返回 403，目标不存在时返回 404，共享库不可用时返回 503。
    """
    with learning_connection(request, admin) as connection:
        require_course(connection, course_id)
        return AssignmentList(items=load_assignments(connection, course_id), can_write=can_write(request, admin))


@router.get(ASSIGNMENT_PATH + "/files/{file_id}/download", response_class=Response, responses=DOWNLOAD_RESPONSES)
def download_file(request: Request, admin: Admin, course_id: BusinessId, assignment_id: BusinessId,
                  file_id: UUID) -> Response:
    """\f
    GET /api/auth/learning/courses/{course_id}/assignments/{assignment_id}/files/{file_id}/download。

    校验文件归属后以附件方式返回原始内容。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 大作业所属课程编号。
        assignment_id: 课程内的大作业编号。
        file_id: 要下载的文件 UUID。

    Returns:
        包含原始字节、下载文件名和禁止内容嗅探的响应。

    Raises:
        HTTPException: 角色无权读取时返回 403，目标不存在时返回 404，共享库不可用时返回 503。
    """
    with learning_connection(request, admin) as connection:
        row = connection.execute(text("""
            SELECT f.original_name, f.payload FROM zg.assignment_file f
            JOIN zg.assignment a USING (assignment_id)
            WHERE a.course_id = :course_id AND f.assignment_id = :assignment_id AND f.file_id = :file_id
        """), dict(course_id=course_id, assignment_id=assignment_id, file_id=file_id)).first()
        if row is None:
            raise HTTPException(404, "附件不存在")
        return Response(row.payload, media_type="application/octet-stream", headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(row.original_name, safe='')}",
            "X-Content-Type-Options": "nosniff",
        })


@contextmanager
def write_connection(request: Request):
    """为作业及其所有文件开启同一笔写事务。

    Args:
        request: 提供共享库配置及诊断路由名称。

    Yields:
        设置了锁等待与语句执行超时的连接。

    Raises:
        HTTPException: 配置缺失或事务失败时返回带诊断请求编号的 503。
    """
    started = monotonic()
    url = request.app.state.settings.learning_write_url("assignment")
    if url is None:
        raise database_unavailable(request, "assignment.write", started, "共享学习数据库尚未配置")
    try:
        with learning_engine(url.get_secret_value()).begin() as connection:
            connection.execute(text("SET LOCAL lock_timeout = '3s'"))
            connection.execute(text("SET LOCAL statement_timeout = '15s'"))
            request.state.transaction_result = "pending"
            try:
                yield connection
            except BaseException:
                # 交还 SQLAlchemy 负责回滚，提交异常不假定事务结果。
                request.state.transaction_result = "rollback"
                raise
            request.state.transaction_result = "committing"
        request.state.transaction_result = "commit"
    except (SQLAlchemyError, SettingsError, ValueError, OSError) as error:
        raise database_unavailable(request, "assignment.write", started, "大作业保存暂不可用", error) from None


def write_assignment(request: Request, admin: Admin, course_id: str, data: AssignmentInput,
                     assignment_id: str | None = None) -> Assignment:
    """原子保存作业定义、要求 PDF 和配套资料。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 大作业所属课程编号。
        data: 已校验的表单及仍打开的临时文件。
        assignment_id: 更新目标，为 None 则新建。

    Returns:
        刚保存的大作业，含新版本及附件引用。

    Raises:
        HTTPException: 课程或作业不存在时返回 404，版本不符时返回 409，附件清单无效时返回 422，缺少创建人或持久化失败时返回 503。
    """
    request.state.batch_size = len(data.attachments) + int(data.requirement is not None)
    with write_connection(request) as connection:
        params = dict(course_id=course_id, name=data.name, description=data.description)
        if assignment_id is None:
            require_course(connection, course_id)
            creator = creatorSettings(request).learning_creator(admin.id)
            if not creator or not connection.execute(text("SELECT 1 FROM zg.account WHERE account_id = :creator"),
                                                     dict(creator=creator)).first():
                raise HTTPException(503, "大作业创建人尚未配置")
            assignment_id = str(uuid4())
            assert data.requirement is not None  # 创建入口要求上传 PDF。
            connection.execute(text("""
                INSERT INTO zg.assignment (assignment_id, course_id, name, description,
                    pdf_original_name, pdf_oss_key, ppt_required, repository_required, video_required,
                    student_pdf_required, status, created_by, created_at, steps)
                VALUES (:assignment_id, :course_id, :name, :description, :pdf_name, :pdf_key,
                    false, false, false, null, 'draft', :creator, now(), :steps)
            """), dict(params, assignment_id=assignment_id, creator=creator, steps=STEPS,
                       **pdf_ref(data.requirement)))
        else:
            params["assignment_id"] = assignment_id
            # 锁住作业行并校验版本，使文件变更基于当前作业状态。
            revision = connection.execute(text("""
                SELECT xmin::text FROM zg.assignment WHERE course_id = :course_id
                AND assignment_id = :assignment_id FOR UPDATE
            """), params).scalar_one_or_none()
            if revision is None:
                raise HTTPException(404, "大作业不存在")
            if revision != data.revision:
                raise HTTPException(409, "大作业已更新，请刷新后重试")
            existing = {str(row[0]) for row in connection.execute(text("""
                SELECT file_id FROM zg.assignment_file WHERE assignment_id = :assignment_id AND kind = 'attachment'
            """), params)}
            if not set(data.removals).issubset(existing):
                raise HTTPException(422, "待移除的资料不属于该大作业")
            if len(existing) - len(data.removals) + len(data.attachments) > MAX_ATTACHMENTS:
                raise HTTPException(422, "配套资料最多 5 份")
            if data.removals:
                connection.execute(text("""
                    DELETE FROM zg.assignment_file WHERE assignment_id = :assignment_id AND kind = 'attachment'
                    AND file_id = ANY(CAST(:removals AS uuid[]))
                """), dict(params, removals=data.removals))
            optional_columns = ", description = :description" if data.description_provided else ""
            # 没有上传新 PDF 时保留主记录的引用和原文件。
            if data.requirement is not None:
                connection.execute(text("""
                    DELETE FROM zg.assignment_file WHERE assignment_id = :assignment_id AND kind = 'requirement'
                """), params)
                optional_columns += ", pdf_original_name = :pdf_name, pdf_oss_key = :pdf_key"
                params.update(pdf_ref(data.requirement))
            connection.execute(text("""
                UPDATE zg.assignment SET name = :name
            """ + optional_columns + " WHERE assignment_id = :assignment_id AND course_id = :course_id"), params)
        if data.requirement is not None:
            store_file(connection, assignment_id, "requirement", data.requirement)
        for upload in data.attachments:
            store_file(connection, assignment_id, "attachment", upload)
        return load_assignments(connection, course_id, assignment_id)[0]


def authorize_write(request: Request, admin: Admin) -> None:
    """在解析上传内容前校验同源与作业写权限。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Raises:
        HTTPException: 来源或作业写权限不符时返回 403。
    """
    check_origin(request)
    if not admin.business_admin or not request.app.state.settings.learning_assignment_write_enabled:
        raise HTTPException(403, "大作业写入未开放或无权操作")


@router.post(COURSE_PATH, status_code=201, responses=UPLOAD_ERRORS, openapi_extra=multipart_contract(creating=True))
async def create_assignment(request: Request, admin: Admin, course_id: BusinessId) -> Assignment:
    """\f
    POST /api/auth/learning/courses/{course_id}/assignments。

    解析 multipart 表单并新建含要求 PDF 的大作业。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 大作业所属课程编号。

    Returns:
        新建作业及附件的下载引用。

    Raises:
        HTTPException: 来源或写权限不符时返回 403，目标不存在时返回 404，上传或字段无效时返回 413、415 或 422，配置或持久化失败时返回 503。
    """
    authorize_write(request, admin)
    async with parse_upload(request, creating=True) as data:
        return await run_file_write(write_assignment, request, admin, course_id, data)


@router.put(ASSIGNMENT_PATH, responses=UPLOAD_ERRORS, openapi_extra=multipart_contract(creating=False))
async def update_assignment(request: Request, admin: Admin, course_id: BusinessId,
                            assignment_id: BusinessId) -> Assignment:
    """\f
    PUT /api/auth/learning/courses/{course_id}/assignments/{assignment_id}。

    按预期版本修改作业，可替换 PDF、追加或移除资料。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 大作业所属课程编号。
        assignment_id: 课程内的大作业编号。

    Returns:
        更新后的作业、版本及当前附件引用。

    Raises:
        HTTPException: 来源或写权限不符时返回 403，目标不存在时返回 404，上传或字段无效时返回 413、415 或 422，配置或持久化失败时返回 503。
        HTTPException: 作业版本已变化时返回 409。
    """
    authorize_write(request, admin)
    async with parse_upload(request, creating=False) as data:
        return await run_file_write(write_assignment, request, admin, course_id, data, assignment_id)
