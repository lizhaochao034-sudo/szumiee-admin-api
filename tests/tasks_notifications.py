"""隔离通知人数、撤权、回滚、跨连接恢复和竞争对照。"""
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from postgres_fixture import run_isolated
from shared_course_create import request
from tasks_fixture import instance
from tasks_permissions import setup
from test_notifications_badges import BASE
from app.tasks import notifications as notices, workers as w
from app.tasks.authorization import authorize,handle,reconcile
from app.tasks.store import claim


def audience(db,n=1000):
    """仅生成合成成员及通知表。"""
    db.execute(BASE.split("INSERT INTO zg.account")[0].replace("CREATE SCHEMA zg;","").replace(
        "CREATE TABLE zg.admin_account (admin_account_id text PRIMARY KEY);",""))
    db.execute(Path("migrations/shared/admin_notifications.sql").read_text())
    db.execute("INSERT INTO zg.account(account_id,name) SELECT 'u'||i,'test' FROM generate_series(1,%s) i",(n,))
    db.execute("""INSERT INTO zg.account_term SELECT 'u'||i,'r'||n,NULL
        FROM unnest(ARRAY[1,100,300,600,1000]) n CROSS JOIN LATERAL generate_series(1,n) i""")


def scenario(db):
    """不访问真实客户端。"""
    with instance() as conn:
        app,login=setup(db)
        audience(db)
        cookie=login("one")
        base="/api/auth/tasks/"
        sync="/api/auth/notifications"
        def post(path,body,code):
            return request(app,"POST",path,code,body=body,cookie=cookie)[0]
        def prepare(n,key):
            target={"roles":["r"+str(n)]}
            preview=post(sync+"/recipients/preview",target,200)
            assert preview["recipient_count"]==n
            return dict(message=dict(kind="notification",title="fixture",content="fixture",
                        audience=target,idempotency_key=key),confirmed=[r["account_id"] for r in preview["recipients"]])
        def add(data):
            return post(base+"notification",data,202)["task_id"]
        def result(tid):
            return request(app,"GET",base+tid+"/result",200,cookie=cookie)[0]
        def count():
            return db.execute("SELECT count(*) FROM zg.message").fetchone()[0]
        for n in (1,100,300,600,1000):
            data=prepare(n,str(n))
            tid=add(data)
            assert add(data)==tid
            w.dispatch(conn)
            if n==1:
                w.runWorker(conn,"notification",True)
            else:
                w.process(tid,"notification",authorize,handle)
            r=result(tid)
            assert r["summary"]["successes"]==n and r["summary"]["failures"]==0
            mid=r["receipt"]["message_id"]
            actual=db.execute("SELECT account_id FROM zg.received_message WHERE message_id=%s",(mid,)).fetchall()
            assert sorted(x[0] for x in actual)==sorted(data["confirmed"])
            assert post(sync,data["message"],201)["notification"]["id"]==mid
            print("PASS audience",n,len(actual),"excluded",r["summary"]["failures"])
        assert count()==5
        data=prepare(100,"limited")
        tid=add(data)
        db.execute("UPDATE zg.account_term SET ended_at=now() WHERE kind='r100' AND account_id='u1'")
        db.execute("INSERT INTO zg.account_term VALUES('u500','r100',NULL)")
        w.dispatch(conn)
        w.process(tid,"notification",authorize,handle)
        r=result(tid)
        assert r["summary"]["status"]=="partial" and r["summary"]["successes"]==99
        assert not db.execute("SELECT 1 FROM zg.received_message WHERE message_id=%s AND account_id='u500'",
                              (r["receipt"]["message_id"],)).fetchone()
        data=prepare(1,"deadline")
        data["message"].update(kind="ta_task",deadline_at=1)
        post(base+"notification",data,422)
        data=prepare(1,"race")
        tid=add(data)
        w.dispatch(conn)
        with ThreadPoolExecutor(2) as pool:
            future=pool.submit(post,sync,data["message"],201)
            w.process(tid,"notification",authorize,handle)
            assert future.result()["notification"]["id"]==result(tid)["receipt"]["message_id"]
        assert count()==7
        tid=add(prepare(1,"rollback"))
        w.dispatch(conn)
        with patch.object(notices.repository,"insert_meta",side_effect=RuntimeError("test")):
            w.process(tid,"notification",authorize,handle)
        assert count()==7 and not db.execute("SELECT 1 FROM zg.admin_notification_request WHERE request_key='rollback'").fetchone()
        tid=add(prepare(1,"recover"))
        w.dispatch(conn)
        row=claim(tid,"notification")
        handle(None,row,authorize(row))
        assert count()==8 and w.recover(reconcile,0)==1 and result(tid)["summary"]["status"]=="success"
        w.process(tid,"notification",authorize,handle)
        tid=add(prepare(1,"revoke"))
        w.dispatch(conn)
        db.execute("UPDATE zg.admin_account SET disabled_at=now() WHERE account='one'")
        w.process(tid,"notification",authorize,handle)
        assert count()==8 and not db.execute("""SELECT 1 FROM zg.received_message
            GROUP BY account_id,message_id HAVING count(*)>1""").fetchone()
        print("PASS 100->99 excludes new member; deadline, sync race, rollback, recovery, duplicate, disabled")


if __name__=="__main__":
    run_isolated(scenario)
