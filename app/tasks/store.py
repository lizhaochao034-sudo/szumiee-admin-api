"""任务存储。调用方只能使用业务库内的专用任务连接。"""
from contextlib import contextmanager
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from fastapi import HTTPException
from pydantic import SecretStr

from app.core.config import RedisSettings


class TaskSettings(RedisSettings):
    """API 与 Worker 各自在进程环境中注入最小权限的连接。"""

    admin_task_database_url: SecretStr | None = None


@contextmanager
def transaction():
    """每个操作独立提交，超时不暴露地址。"""
    url = TaskSettings().admin_task_database_url
    if not url:
        raise HTTPException(503, "任务库不可用")
    try:
        with psycopg.connect(url.get_secret_value(), row_factory=dict_row, connect_timeout=3,
                         options="-c search_path=admin_tasks,pg_catalog -c statement_timeout=15000") as db:
            yield db
    except psycopg.Error:
        raise HTTPException(503, "任务存储暂不可用") from None


def submit(actor, kind, scope, key, digest, payload, deadline=None):
    """数据库唯一约束仲裁并发，提交成功后才返回。"""
    with transaction() as db:
        task = db.execute("""INSERT INTO admin_async_task(actor,source,kind,scope,idem,digest,payload,deadline)
            VALUES (%s,'shared',%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING *""",
            (actor, kind, Jsonb(scope), key, digest, Jsonb(payload), deadline)).fetchone()
        if not task:
            task = db.execute("""SELECT * FROM admin_async_task WHERE source='shared'
                AND actor=%s AND kind=%s AND idem=%s""", (actor, kind, key)).fetchone()
            if task["digest"] != digest or task["scope"] != scope:
                raise HTTPException(409, "幂等请求冲突")
        return task


def finish(db, task, state, reason=None, receipt=None, good=0, bad=0, retryable=False):
    """按领取代次登记尝试与结果。"""
    tid, seq = task["id"], task["attempts"]
    if state == "retry_wait":
        if seq >= 4:
            state = "failed"
        else:
            db.execute("""UPDATE admin_async_task_outbox SET due=now()+make_interval(secs=>%s),
                       delivered=NULL WHERE task_id=%s""", (2**seq, tid))
    changed = db.execute("""UPDATE admin_async_task SET status=%s,reason=%s,
        receipt=%s,successes=%s,failures=%s,retryable=%s,
        finished=CASE WHEN %s THEN NULL ELSE clock_timestamp() END
        WHERE id=%s AND attempts=%s AND status='running'""",
        (state, reason, Jsonb(receipt) if receipt is not None else None, good, bad,
         retryable and seq < 4, state == "retry_wait", tid, seq))
    if changed.rowcount != 1:
        raise RuntimeError("领取已失效")
    db.execute("""UPDATE admin_async_task_attempt SET status=%s,reason=%s,
        finished=clock_timestamp() WHERE task_id=%s AND seq=%s""", (state, reason, tid, seq))


def claim(tid: UUID, kind: str):
    """同一任务只有一个消费者可领取。"""
    with transaction() as db:
        row = db.execute("""UPDATE admin_async_task SET status='running',attempts=attempts+1,
            started=clock_timestamp(),heartbeat=clock_timestamp(),reason=NULL
            WHERE id=%s AND kind=%s AND status='queued' AND attempts<4 RETURNING *""",
            (tid, kind)).fetchone()
        if row:
            db.execute("INSERT INTO admin_async_task_attempt(task_id,seq) VALUES(%s,%s)",
                       (tid, row["attempts"]))
        return row


def backlog():
    """输出队深、最老任务年龄和待复核数，不输出任务内容。"""
    with transaction() as db:
        return db.execute("""SELECT kind,status,count(*) AS total,
            max(extract(epoch FROM now()-created))::float AS oldest
            FROM admin_async_task GROUP BY kind,status""").fetchall()
