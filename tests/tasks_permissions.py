"""通过真实登录和共享会话验证任务权限，仅在临时库执行。"""
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi import HTTPException
from postgres_fixture import run_isolated
from shared_course_create import request
from tasks_fixture import instance
from tasks_migration import UP
from app.core.security import password_hasher
from app.tasks.authorization import clients, authorize
from app.tasks.store import claim, transaction, finish


def setup(db):
    """独立认证会话与合成共享账号，不使用原数据库。"""
    db.execute(UP)
    db.execute("""CREATE SCHEMA zg; CREATE SCHEMA admin_auth;
        CREATE TABLE zg.admin_account(admin_account_id text PRIMARY KEY,account text,name text,
        role text,password_hash text,disabled_at timestamptz,role_version int default 1,
        must_change_password boolean default false);
        CREATE TABLE admin_auth.shared_admin_session(admin_account_id text PRIMARY KEY,
        session_id uuid,credential_tag bytea,role_version int)""")
    password = secrets.token_hex()
    for who in ["one","two"]:
        db.execute("INSERT INTO zg.admin_account VALUES(%s,%s,%s,'admin',%s)",(who,who,who,password_hasher.hash(password)))
    url = os.environ["DATABASE_URL"]
    os.environ.update(AUTH_MODE="shared",ADMIN_TASK_DATABASE_URL=url,LEARNING_DATABASE_URL=url,
                      ADMIN_ASYNC_TASK_ENABLED="true",ADMIN_ASYNC_ADMISSION_ENABLED="true",
                      ADMIN_ASYNC_EXPORT_ENABLED="true",ADMIN_ASYNC_NOTIFICATION_ENABLED="true",
                      ADMIN_NOTIFICATION_WRITE_ENABLED="true",ADMIN_NOTIFICATION_WRITE_DATABASE_URL=url)
    from app.main import app
    def login(who):
        return request(app,"POST","/api/auth/login",200,body={"account":who,"password":password})[1][b"set-cookie"].split(b";")[0]
    return app,login


def scenario(db):
    """核查角色版本、会话、归属和状态竞争。"""
    with instance():
        app,login=setup(db)
        first,second=login("one"),login("two")
        base="/api/auth/tasks/"
        def add(key):
            msg=dict(kind="notification",title="test",content="test",audience=dict(account_ids=["demo"]),idempotency_key=key)
            with patch("app.tasks.router.backend") as mock:
                mock.return_value.prepare.return_value=({},"d")
                return request(app,"POST",base+"notification",202,body=dict(message=msg,confirmed=["demo"]),cookie=first)[0]["task_id"]
        tid=add("race")
        path=base+tid
        request(app,"GET",path,401)
        request(app,"GET",path,200,cookie=first)
        for suffix in ["","/result","/download","/retry","/cancel"]:
            request(app,"GET" if suffix not in ("/retry","/cancel") else "POST",path+suffix,404,cookie=second)
        request(app,"POST",path+"/cancel",403,cookie=first,origin=b"http://invalid")
        def queue(key):
            db.execute("UPDATE admin_tasks.admin_async_task SET status='queued' WHERE id=%s",(key,))
        queue(tid)
        with ThreadPoolExecutor(2) as pool:
            a=pool.submit(request,app,"POST",path+"/cancel",(200,409),cookie=first)
            b=pool.submit(claim,tid,"notification")
            assert ("task_id" in a.result()[0]) != bool(b.result())
        key=add("retry")
        queue(key)
        row=claim(key,"notification")
        assert authorize(row).id=="one"
        with transaction() as c:
            finish(c,row,"failed","transient",retryable=True)
        for status in [202,409]:
            request(app,"POST",base+key+"/retry",status,cookie=first)
        key=add("revoke")
        queue(key)
        row=claim(key,"notification")
        for sql in ["role_version=2","disabled_at=now()","must_change_password=true"]:
            db.execute("CREATE TEMP TABLE session_backup AS TABLE admin_auth.shared_admin_session")
            db.execute("UPDATE zg.admin_account SET "+sql+" WHERE account='one'")
            try:
                authorize(row)
            except HTTPException:
                pass
            else:
                raise AssertionError("revoked")
            db.execute("UPDATE zg.admin_account SET role_version=1,disabled_at=NULL,must_change_password=false")
            db.execute("INSERT INTO admin_auth.shared_admin_session SELECT * FROM session_backup ON CONFLICT DO NOTHING; DROP TABLE session_backup")
        db.execute("DELETE FROM admin_auth.shared_admin_session WHERE admin_account_id='one'")
        request(app,"GET",base+key,401,cookie=first)
        fresh=login("one")
        request(app,"GET",base+key,404,cookie=fresh)
        row["scope"]["expires"]=0
        try:
            authorize(row)
        except HTTPException:
            pass
        else:
            raise AssertionError("expired")
        clients().close()
        print("PASS shared login, origin, unauthenticated, ownership, cancel race, retry, revoked session, expiry")


if __name__=="__main__":
    run_isolated(scenario)
