"""隔离验证提交、确认丢失、真实 RQ 消费及恢复。"""
import os
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi import HTTPException
from redis.exceptions import ConnectionError
from rq import get_current_job

from postgres_fixture import run_isolated
from tasks_migration import UP
from tasks_fixture import instance
from app.tasks import workers as w
from app.tasks.store import submit, claim, transaction


def scenario(db):
    """全程仅使用新建临时 PostgreSQL 和回环 Redis。"""
    os.environ["ADMIN_TASK_DATABASE_URL"] = os.environ["DATABASE_URL"]
    db.execute(UP)
    db.execute("SET search_path=admin_tasks,public; CREATE TABLE public.effects(id uuid)")

    def add(key,digest="a"):
        return submit("a","notification",{},key,digest,{} )["id"]

    def state(tid):
        return db.execute("SELECT status FROM admin_async_task WHERE id=%s",(tid,)).fetchone()[0]

    def effect(c,t,identity):
        with transaction() as writer:
            writer.execute("INSERT INTO public.effects VALUES(%s)",(t["id"],))
        return dict(state="success",good=1)

    def consume(task_id):
        assert get_current_job().origin=="notification"
        w.process(task_id,"notification",lambda t: True,effect)

    with ThreadPoolExecutor(16) as pool:
        ids = list(pool.map(lambda _:add("one"),range(100)))
    tid=ids[0]
    assert len(set(ids))==1 and state(tid)=="submitted"
    try:
        add("one","b")
    except HTTPException as e:
        assert e.status_code==409
    else:
        raise AssertionError
    with instance() as conn:
        assert {w.queue(conn,n).name for n in ["notification","export","maintenance"]}=={"notification","export","maintenance"}
        with patch.object(w.Queue,"enqueue",side_effect=ConnectionError()):
            assert w.dispatch(conn)==0
        assert state(tid)=="queued"
        def expire():
            db.execute("UPDATE admin_async_task_outbox SET due=now(),delivered=NULL")
        expire()
        assert w.dispatch(conn)==1
        expire()
        assert w.dispatch(conn)==1
        assert w.queue(conn,"notification").count==2
        with patch.object(w,"execute",consume):
            w.runWorker(conn,"notification",True)
        assert state(tid)=="success" and db.execute("SELECT count(*) FROM public.effects").fetchone()==(1,)
        bad=w.TaskJob.create("unregistered.fn",args=[str(tid)],connection=conn,serializer=w.JSONSerializer)
        try:
            bad.perform()
        except ValueError:
            pass
        else:
            raise AssertionError
        for i in range(3):
            key=add(str(i))
            w.dispatch(conn)
            claim(key,"notification")
            if i==1:
                db.execute("INSERT INTO public.effects VALUES(%s)",(key,))
            def evidence(t):
                if db.execute("SELECT 1 FROM public.effects WHERE id=%s",(key,)).fetchone():
                    return dict(state="success",good=1)
                if i==0:
                    return dict(state="retry_wait",reason="transient")
            assert w.recover(evidence,0)==1
            assert state(key)==["retry_wait","success","review"][i]
        retry=add("retry")
        def fail(*args):
            raise w.TemporaryFailure
        for n in range(4):
            expire()
            w.dispatch(conn)
            w.process(retry,"notification",lambda t:True,fail)
            assert state(retry)==("failed" if n==3 else "retry_wait")
        assert not db.execute("SELECT 1 FROM admin_async_task WHERE status='running'").fetchall()
        print("PASS 100 requests -> one task, two deliveries -> one effect; conflict, recovery, review, retry cap, whitelist")


if __name__=="__main__":
    run_isolated(scenario)
