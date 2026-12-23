"""管理员专属任务接口，保留原同步入口。"""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.certification.exports import ExportRequest
from app.notifications.schemas import MAX_RECIPIENTS, Send
from app.notifications.shared import Key, SafeID, fingerprint
from app.tasks.authorization import admission, backend, scope
from app.tasks.store import TaskSettings, submit, transaction


class ConfirmedNotification(BaseModel):
    """提交已确认的预览对象集合。"""

    model_config = ConfigDict(extra="forbid")
    message: Send
    confirmed: list[SafeID] = Field(min_length=1, max_length=MAX_RECIPIENTS)


class TaskView(BaseModel):
    """只返回调用方可见摘要。"""

    task_id: UUID
    kind: str
    status: str
    attempts: int
    successes: int
    failures: int
    reason: str | None


router = APIRouter(prefix="/api/auth/tasks", tags=["async-tasks"], route_class=AuthRoute,
                   responses={401: {"description":"无会话"},403: {"description":"无权限"},
                              404: {"description":"不可见"},409: {"description":"冲突"},
                              503: {"description":"功能不可用"}})
writes = [Depends(check_origin)]


def _view(task):
    return TaskView(task_id=task["id"], **{k:task[k] for k in TaskView.model_fields if k!="task_id"})


def _owned(db, task_id, request, admin, lock=False):
    saved = scope(request, admin)
    if not TaskSettings().admin_async_task_enabled:
        raise HTTPException(503, "任务未开放")
    row = db.execute("SELECT * FROM admin_async_task WHERE id=%s AND actor=%s AND source='shared'"
                     + (" FOR UPDATE" if lock else ""), (task_id, admin.id)).fetchone()
    if not row or row["scope"] != saved:
        raise HTTPException(404, "任务不可见")
    return row


@router.post("/certificate-export", status_code=202, dependencies=writes)
def submitExport(request: Request, admin: Admin, body: ExportRequest, idempotency_key: Key = Header()) -> TaskView:
    """受理已签发证书打包。"""
    saved = scope(request, admin)
    kind = "certificate-export"
    admission(request, admin, kind)
    payload = backend(kind).prepare(request, admin, body)
    return _view(submit(admin.id, kind, saved, idempotency_key, fingerprint(body.model_dump()), payload))


@router.post("/notification", status_code=202, dependencies=writes)
def submitNotification(request: Request, admin: Admin, body: ConfirmedNotification) -> TaskView:
    """受理已预览通知。"""
    saved = scope(request, admin)
    kind = "notification"
    admission(request, admin, kind)
    payload, digest = backend(kind).prepare(request, admin, body)
    deadline = body.message.deadline_at
    return _view(submit(admin.id, kind, saved, body.message.idempotency_key, digest, payload,
                        None if deadline is None else datetime.fromtimestamp(deadline/1000, timezone.utc)))


@router.get("/{task_id}")
def status(task_id: UUID, request: Request, admin: Admin) -> TaskView:
    """查询本人任务。"""
    with transaction() as db:
        return _view(_owned(db,task_id,request,admin))


@router.get("/{task_id}/result")
def result(task_id: UUID, request: Request, admin: Admin) -> dict:
    """仅返回已核实的业务回执。"""
    with transaction() as db:
        row = _owned(db,task_id,request,admin)
        if row["status"] not in ("success","partial"):
            raise HTTPException(409, "结果不可用")
        return {"summary":_view(row), "receipt":row["receipt"]}


@router.get("/{task_id}/download", response_class=Response,
            responses={200:{"content":{"application/zip":{"schema":{"type":"string","format":"binary"}}}}})
def download(task_id: UUID, request: Request, admin: Admin) -> Response:
    """核对权限和产物有效期后下载。"""
    with transaction() as db:
        row = _owned(db,task_id,request,admin,True)
        if row["kind"]!="certificate-export" or row["status"]!="success":
            raise HTTPException(409, "产物不可用")
        return backend(row["kind"]).download(db,row,request,admin)


@router.post("/{task_id}/retry", status_code=202, dependencies=writes)
def retry(task_id: UUID, request: Request, admin: Admin) -> TaskView:
    """只重试确认未产生业务效果的失败任务。"""
    with transaction() as db:
        row = _owned(db,task_id,request,admin,True)
        if row["status"]!="failed" or not row["retryable"] or row["receipt"] or row["attempts"]>=4:
            raise HTTPException(409, "不可重试")
        admission(request, admin, row["kind"])
        db.execute("""UPDATE admin_async_task_outbox SET due=now(),delivered=NULL WHERE task_id=%s""",(task_id,))
        return _view(db.execute("""UPDATE admin_async_task SET status='retry_wait',finished=NULL,
            reason=NULL,retryable=false WHERE id=%s RETURNING *""",(task_id,)).fetchone())


@router.post("/{task_id}/cancel", dependencies=writes)
def cancel(task_id: UUID, request: Request, admin: Admin) -> TaskView:
    """取消未开始的本人任务。"""
    with transaction() as db:
        row = _owned(db,task_id,request,admin,True)
        if row["status"] not in ("submitted","queued") or row["attempts"] or row["receipt"]:
            raise HTTPException(409, "不可取消")
        return _view(db.execute("""UPDATE admin_async_task SET status='cancelled',
            finished=clock_timestamp() WHERE id=%s RETURNING *""",(task_id,)).fetchone())
