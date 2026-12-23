"""共享课程章节任务的写入接口。"""

from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.learning.task.storage import write_task
from app.learning.course.schemas import Task, TaskCreate, TaskDelete, TaskUpdate
from app.learning.dependencies import learning_engine


router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)


TASK_PATH = "/courses/{course_id}/chapters/{chapter_id}/tasks"


def mutate_task(
    request: Request, admin: Admin, course_id: str, chapter_id: str, task_id: str,
    body: TaskCreate | TaskUpdate | TaskDelete, operation: Literal["create", "update", "delete"],
) -> Task | None:
    """校验同源和写入开关，在一笔事务中委托底层任务变更。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 课程业务编号。
        chapter_id: 该课程的章节编号。
        task_id: 要创建或变更的任务编号。
        body: 变更字段或删除所需版本。
        operation: create、update 或 delete。

    Returns:
        写入后的任务快照。删除操作返回 None。

    Raises:
        HTTPException: 同源或写权限校验失败时返回 403，目标不存在时返回 404，任务冲突时返回 409，数据库不可用时返回 503。
    """
    check_origin(request)
    settings = request.app.state.settings
    if not admin.business_admin or not settings.learning_task_write_enabled:
        raise HTTPException(403, "章节任务写入未开放或当前管理员无权操作")
    url = settings.learning_write_url("task")
    if url is None:
        raise HTTPException(503, "共享学习数据库尚未配置")
    try:
        with learning_engine(url.get_secret_value()).begin() as connection:
            if operation == "delete":
                # 拿到任务行锁后，引用检查必须使用新的语句快照。
                connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))
                # 若策略会隐藏引用则终止事务，避免把空结果误判为无引用。
                connection.execute(text("SET LOCAL row_security = off"))
            # 为并发锁竞争和实际 SQL 执行分别设定有限等待时间。
            connection.execute(text("SET LOCAL lock_timeout = '3s'"))
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            row = write_task(connection, course_id, chapter_id, task_id, body, operation)
            return None if row is None else Task.model_validate(row)
    except IntegrityError as error:
        if getattr(getattr(error.orig, "diag", None), "constraint_name", None) == "task_estimated_minutes_check":
            raise HTTPException(422, "当前数据库要求任务时长为正的 30 分钟倍数，请检查预计用时") from None
        raise HTTPException(409, "任务数据发生冲突，请重新读取") from None
    except SQLAlchemyError:
        raise HTTPException(503, "共享学习数据库暂时无法保存任务") from None


@router.post(TASK_PATH, status_code=201)
def create_chapter_task(body: TaskCreate, request: Request, admin: Admin, course_id: str, chapter_id: str) -> Task:
    """将任务追加到本章末尾。

    \f
    POST /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks。

    在指定章节的末尾追加任务。

    Args:
        body: 新任务 UUID、属性及预估用时。省略 requirement 时默认 required。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 课程业务编号。
        chapter_id: 该课程的章节编号。

    Returns:
        创建的任务和后续用于并发校验的版本。

    Raises:
        HTTPException: 同源或写权限校验失败时返回 403，目标不存在时返回 404，任务冲突时返回 409，数据库不可用时返回 503。
    """
    return mutate_task(request, admin, course_id, chapter_id, str(body.task_id), body, "create")


@router.put(TASK_PATH + "/{task_id}")
def update_chapter_task(body: TaskUpdate, request: Request, admin: Admin, course_id: str, chapter_id: str, task_id: str) -> Task:
    """以读取时取得的版本号更新任务。

    \f
    PUT /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks/{task_id}。

    按客户端上次读到的版本保存任务。

    Args:
        body: 新任务属性和预期版本。省略 requirement 时保留旧值。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 课程业务编号。
        chapter_id: 该课程的章节编号。
        task_id: 要更新的任务编号。

    Returns:
        更新后的任务及新版本。

    Raises:
        HTTPException: 同源或写权限校验失败时返回 403，目标不存在时返回 404，任务冲突时返回 409，数据库不可用时返回 503。
    """
    return mutate_task(request, admin, course_id, chapter_id, task_id, body, "update")


@router.delete(
    TASK_PATH + "/{task_id}",
    status_code=204,
    responses={409: {"description": "任务版本过期、已发布版本引用或其他删除冲突"}},
)
def delete_chapter_task(body: TaskDelete, request: Request, admin: Admin, course_id: str, chapter_id: str, task_id: str) -> Response:
    """删除未被引用的任务。

    \f
    DELETE /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks/{task_id}。

    删除版本未变化，且无已发布版本、学员进度或学员待办引用的任务。

    Args:
        body: 客户端上次读取的任务版本。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        course_id: 课程业务编号。
        chapter_id: 该课程的章节编号。
        task_id: 要删除的任务编号。

    Returns:
        HTTP 204 空响应。

    Raises:
        HTTPException: 同源或写权限校验失败时返回 403，目标不存在时返回 404，任务冲突时返回 409，数据库不可用时返回 503。
    """
    mutate_task(request, admin, course_id, chapter_id, task_id, body, "delete")
    return Response(status_code=204)
