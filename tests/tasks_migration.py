"""隔离验证任务迁移、并发约束和历史保护。"""
import os
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

import psycopg
from postgres_fixture import run_isolated

UP = Path("migrations/shared/admin_async_task.sql").read_text()
DOWN = Path("migrations/shared/admin_async_task_rollback.sql").read_text()
INSERT = """INSERT INTO admin_tasks.admin_async_task(actor,source,kind,idem,digest,payload,scope)
VALUES ('a','shared','notification','k','d','{}','{}') RETURNING id"""


def scenario(db):
    """以合成业务表和无登录角色验证隔离迁移。"""
    db.execute("CREATE ROLE zg_async_api NOLOGIN; CREATE ROLE zg_async_worker NOLOGIN")
    db.execute("CREATE SCHEMA zg; CREATE TABLE zg.sample(id int primary key); INSERT INTO zg.sample VALUES(52)")

    def before():
        return db.execute("""SELECT column_name,data_type,is_nullable,id FROM information_schema.columns
        CROSS JOIN zg.sample WHERE table_schema='zg'""").fetchall()

    def reject(sql):
        try:
            db.execute(sql)
        except psycopg.Error:
            db.execute("ROLLBACK")
        else:
            raise AssertionError("unexpected acceptance")

    original = before()
    db.execute(UP)
    reject(UP)
    db.execute(DOWN)
    assert db.execute("select to_regnamespace('admin_tasks')").fetchone()[0] is None
    db.execute(UP)
    db.execute("BEGIN; SET LOCAL ROLE zg_async_api")
    db.execute(INSERT)
    db.execute("ROLLBACK")
    assert db.execute("select count(*) from admin_tasks.admin_async_task_outbox").fetchone()==(0,)
    db.execute("SET ROLE zg_async_api")
    reject("DELETE FROM admin_tasks.admin_async_task")
    db.execute("RESET ROLE")

    def add(_):
        try:
            with psycopg.connect(os.environ["DATABASE_URL"]) as c:
                return c.execute(INSERT).fetchone()[0]
        except psycopg.errors.UniqueViolation:
            return None

    with ThreadPoolExecutor(12) as executor:
        ids = list(filter(None,executor.map(add,range(32))))
    assert len(ids)==1 and db.execute("SELECT task_id FROM admin_tasks.admin_async_task_outbox").fetchall()==[(ids[0],)]
    change = "UPDATE admin_tasks.admin_async_task SET status="
    reject(change+"'success'")
    reject(DOWN)
    db.execute(change+"'queued'")
    db.execute(change+"'running',attempts=1")
    reject(change+"'cancelled'")
    db.execute(change+"'review'")
    reject(DOWN)
    db.execute(change+"'failed'")
    reject(DOWN)
    assert before()==original
    print("PASS upgrade, duplicate blocked, down, upgrade, rollback atomic, permissions, 32:1 unique, transitions, retain active/review/history, unchanged zg")


if __name__=="__main__":
    run_isolated(scenario)
