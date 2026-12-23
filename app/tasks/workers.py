"""受限 RQ 入口、可靠投递及故障恢复。"""
from uuid import UUID

from fastapi import HTTPException
from redis.exceptions import RedisError
from rq import Queue, Worker, get_current_job
from rq.job import Job
from rq.serializers import JSONSerializer

from app.tasks.store import claim, finish, transaction, TaskSettings

QUEUES = {"certificate-export": "export", "notification": "notification"}


class TemporaryFailure(Exception):
    """仅限已证明没有业务效果的瞬时错误。"""


class TaskJob(Job):
    """不解析任意任务入口或回调。"""

    success_callback = None
    failure_callback = None
    stopped_callback = None

    def perform(self):
        allowed = "maintain" if self.origin == "maintenance" else "execute"
        if (self.func_name != __name__ + "." + allowed or self.instance is not None
                or self.kwargs or len(self.args) != 1 or str(UUID(self.args[0])) != self.args[0]):
            raise ValueError("任务入口不允许")
        return super().perform()


def queue(conn, name):
    """队列只能接受 JSON 格式任务标识。"""
    if name not in (*QUEUES.values(), "maintenance"):
        raise ValueError("未知队列")
    return Queue(name, connection=conn, serializer=JSONSerializer, job_class=TaskJob)


def runWorker(conn, name, burst=False):
    """使用独立进程消费指定队列。"""
    worker = Worker([queue(conn, name)], connection=conn, serializer=JSONSerializer,
                    job_class=TaskJob, log_job_description=False)
    return worker.work(burst=burst, logging_level="WARNING")


def dispatch(conn, limit=32):
    """先领取投递租约，网络调用在事务外。未确认的记录到期后补投。"""
    sent = 0
    for _ in range(limit):
        with transaction() as db:
            row = db.execute("""SELECT t.id,t.kind FROM admin_async_task t
                JOIN admin_async_task_outbox o ON t.id=o.task_id
                WHERE t.status IN ('submitted','queued','retry_wait') AND o.due<=now()
                ORDER BY o.due LIMIT 1 FOR UPDATE OF t,o SKIP LOCKED""").fetchone()
            if not row:
                break
            tid = row["id"]
            generation = db.execute("""UPDATE admin_async_task_outbox SET generation=generation+1,
                due=now()+interval '60 seconds' WHERE task_id=%s RETURNING generation""",
                (tid,)).fetchone()["generation"]
            db.execute("UPDATE admin_async_task SET status='queued' WHERE id=%s", (tid,))
        try:
            queue(conn, QUEUES[row["kind"]]).enqueue(execute, str(tid), job_timeout=90, result_ttl=0)
        except RedisError:
            with transaction() as db:
                db.execute("""UPDATE admin_async_task_outbox SET due=now()+interval '5 seconds',
                    last_error='redis_unavailable' WHERE task_id=%s AND generation=%s""", (tid, generation))
            break
        with transaction() as db:
            db.execute("""UPDATE admin_async_task_outbox SET delivered=now(),last_error=NULL
                WHERE task_id=%s AND generation=%s""", (tid, generation))
        sent += 1
    return sent


def process(tid, kind, authorize, handler):
    """执行期间持有任务行锁，业务事务独立提交。异常结果不自动重放。"""
    row = claim(tid, kind)
    if not row:
        return
    with transaction() as db:
        task = db.execute("""SELECT * FROM admin_async_task WHERE id=%s AND status='running'
            AND attempts=%s FOR UPDATE""", (tid, row["attempts"])).fetchone()
        if not task:
            return
        try:
            identity = authorize(task)
            result = handler(db, task, identity)
        except TemporaryFailure:
            finish(db, task, "retry_wait", "transient")
        except HTTPException as error:
            finish(db, task, "failed", "rejected", bad=1, retryable=error.status_code==503)
        except Exception:
            finish(db, task, "review", "outcome_unknown")
        else:
            finish(db, task, **result)


def execute(task_id):
    """只接受队列登记的业务类型。"""
    from app.tasks.authorization import authorize, handle
    job = get_current_job()
    kind = next(k for k, name in QUEUES.items() if name == job.origin)
    process(UUID(task_id), kind, authorize, handle)


def recover(reconcile, age=120, limit=32, task_id=None):
    """跳过在执行中的锁行，失联后先查业务证据。"""
    with transaction() as db:
        rows = db.execute("""SELECT * FROM admin_async_task WHERE status='running'
            AND heartbeat<now()-make_interval(secs=>%s) AND (%s::uuid IS NULL OR id=%s)
            ORDER BY heartbeat LIMIT %s FOR UPDATE SKIP LOCKED""",
            (age, task_id, task_id, limit)).fetchall()
        for row in rows:
            try:
                evidence = reconcile(row)
            except Exception:
                evidence = None
            finish(db, row, **(evidence or dict(state="review", reason="outcome_unknown")))
        return len(rows)


def maintain(task_id):
    """只对指定失联任务进行复核。"""
    from app.tasks.authorization import reconcile
    if TaskSettings().maintenanceEnabled("recovery"):
        recover(reconcile, task_id=UUID(task_id))
