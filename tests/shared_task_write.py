"""在临时 PostgreSQL 集群中回归测试章节任务的创建、更新和删除。

覆盖权限、输入校验、幂等重试、版本冲突和引用保护。
"""
from concurrent.futures import ThreadPoolExecutor
from time import monotonic, sleep

import psycopg
from psycopg.errors import ForeignKeyViolation
from uuid import uuid4

from postgres_fixture import migrate_auth, run_isolated
from shared_course_create import SCHEMA, ORIGIN, request, password_hasher


PROGRESS_INSERT = "INSERT INTO zg.task_progress VALUES (%s, %s, %s)"


def wait_for_block(db, blocker, query_pattern):
    """等待 PostgreSQL 报告预期的锁竞争。

    Args:
        db: 临时集群中的观测连接。
        blocker: 持有冲突锁的后端进程 ID。
        query_pattern: 匹配等待语句的 SQL LIKE 模式。

    Returns:
        正在等待的后端进程 ID。

    Raises:
        AssertionError: 未在时限内发现预期的锁等待。
    """
    deadline = monotonic() + 2
    while monotonic() < deadline:
        row = db.execute("""
            SELECT pid FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND query LIKE %s
              AND %s = ANY(pg_blocking_pids(pid))
        """, (query_pattern, blocker)).fetchone()
        if row:
            return row[0]
        sleep(0.01)
    raise AssertionError(f"未观测到预期锁等待：{query_pattern}")


def verify_delete_races(db, delete, task_id):
    """验证并发新增外键和进度写入的实际数据库行为。

    Args:
        db: 用于派生隔离集群连接的自动提交连接。
        delete: 接受预期状态码并发出删除请求的回调。
        task_id: 要删除的任务 ID，位于课程 c 的章节 h。
    """
    keys = ("c", "h", task_id)
    with psycopg.connect(db.info.dsn, autocommit=True) as contender, ThreadPoolExecutor(2) as pool:
        contender.execute("SET statement_timeout = '5s'")
        with contender.transaction():
            contender.execute("""
                ALTER TABLE zg.future_reference ADD FOREIGN KEY (course_id, chapter_id, task_id)
                REFERENCES zg.task ON DELETE CASCADE
            """)
            response = pool.submit(delete, 409)
            wait_for_block(db, contender.info.backend_pid, "LOCK TABLE zg.task IN ROW EXCLUSIVE MODE%")
        assert "约束" in response.result(timeout=6)["detail"]
        db.execute("DROP TABLE zg.future_reference")

        # 先提交进度：删除等 KEY SHARE 释放后，应在新语句快照中查到进度。
        with contender.transaction():
            contender.execute(PROGRESS_INSERT, keys)
            response = pool.submit(delete, 409)
            wait_for_block(db, contender.info.backend_pid, "%FROM zg.task WHERE%FOR UPDATE%")
        assert "进度" in response.result(timeout=6)["detail"]
        assert db.execute("SELECT * FROM zg.task_progress").fetchall() == [keys]
        assert db.execute("SELECT task_id FROM zg.task WHERE task_id = %s", (task_id,)).fetchone() == (task_id,)
        db.execute("DELETE FROM zg.task_progress")

        # 等待待办表锁时，删除已经拿到任务行锁，但尚未删除任务。
        with psycopg.connect(db.info.dsn, autocommit=True) as writer:
            writer.execute("SET statement_timeout = '5s'")
            with contender.transaction():
                contender.execute("LOCK TABLE zg.todo IN ROW EXCLUSIVE MODE")
                response = pool.submit(delete, 204)
                deleter = wait_for_block(db, contender.info.backend_pid, "LOCK TABLE zg.todo IN SHARE MODE%")
                insert = pool.submit(writer.execute, PROGRESS_INSERT, keys)
                assert wait_for_block(db, deleter, "INSERT INTO zg.task_progress%") == writer.info.backend_pid
            assert response.result(timeout=6) is None
            error = insert.exception(timeout=6)
            assert isinstance(error, ForeignKeyViolation) and error.sqlstate == "23503", error
        assert db.execute("SELECT * FROM zg.task_progress").fetchall() == []
        assert db.execute("SELECT task_id FROM zg.task WHERE task_id = %s", (task_id,)).fetchone() is None


def run(db):
    """通过 API 验证权限、必修属性、并发版本及引用保护。

    Args:
        db: 隔离 PostgreSQL 集群中的自动提交连接。
    """
    db.execute(SCHEMA)
    db.execute("""
    ALTER TABLE zg.task ADD PRIMARY KEY (course_id, chapter_id, task_id),
        ADD UNIQUE (course_id, chapter_id, pos),
        ADD FOREIGN KEY (course_id, chapter_id) REFERENCES zg.chapter,
        ADD CHECK (estimated_minutes BETWEEN 0 AND 1440);
    CREATE TABLE zg.todo (task_id text);
    CREATE TABLE zg.task_progress (
        course_id text NOT NULL, chapter_id text NOT NULL, task_id text NOT NULL,
        FOREIGN KEY (course_id, chapter_id, task_id) REFERENCES zg.task ON DELETE CASCADE
    );
    CREATE TABLE zg.future_reference (course_id text, chapter_id text, task_id text);
    GRANT UPDATE (name) ON zg.chapter TO course_writer;
    GRANT INSERT, UPDATE, DELETE ON zg.task TO course_writer;
    GRANT SELECT, UPDATE ON zg.todo TO course_writer;
    GRANT SELECT (course_id, chapter_id, task_id) ON zg.task_progress TO course_writer;
    ALTER ROLE course_writer SET default_transaction_isolation = 'repeatable read';
    """)
    migrate_auth()
    from app.main import app
    cookies = {}
    for role in ('super_admin', 'admin'):
        db.execute('INSERT INTO admin_auth.admin_account (admin_account_id,name,account,password_hash,role) VALUES (%s,%s,%s,%s,%s)',
                   (uuid4(), role, role, password_hasher.hash('test-only-password'), role))
        _, headers = request(app, 'POST', '/api/auth/login', 200, body={'account':role, 'password':'test-only-password'})
        cookies[role] = headers[b'set-cookie'].split(b';', 1)[0]
    db.execute("INSERT INTO zg.course SELECT 'c','C','', 'active','初阶',account_id,now(),now() FROM zg.account LIMIT 1")
    db.execute("INSERT INTO zg.chapter VALUES ('c','h',1,'第一章','01'), ('c','other',2,'第二章','02')")
    db.execute("""
        INSERT INTO zg.task (course_id, chapter_id, task_id, name, no, pos, estimated_minutes,
                             counts_toward_progress, requirement)
        VALUES ('c', 'h', 'legacy', '旧任务', '01', 1, 30, false, NULL);
        CREATE FUNCTION zg.require_task_kind() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.requirement IS NULL THEN RAISE check_violation; END IF;
            RETURN NEW;
        END;
        $$;
        CREATE TRIGGER require_task_kind BEFORE INSERT OR UPDATE OF requirement ON zg.task
        FOR EACH ROW EXECUTE FUNCTION zg.require_task_kind();
    """)
    course_path = '/api/auth/learning/courses/c'
    path = '/api/auth/learning/courses/c/chapters/h/tasks'
    payload = dict(name='任务', description='要求', estimated_minutes=30, counts_toward_progress=False)
    task_id = str(uuid4())
    create = dict(payload, task_id=task_id)

    def call(method, url, status, body=None, role='super_admin', origin=ORIGIN):
        """以指定管理员身份调用任务接口并校验状态码。

        Args:
            method: HTTP 方法。
            url: 请求路径。
            status: 预期 HTTP 状态码。
            body: 要发送的 JSON 请求数据。
            role: 用于取登录 Cookie 的角色，未知角色按未登录处理。
            origin: 请求的 Origin 头值。

        Returns:
            解析后的 JSON 响应体，响应无正文时为 None。
        """
        return request(app, method, url, status, body=body, cookie=cookies.get(role,b''), origin=origin)[0]
    call('POST', path, 401, create, None)
    call('POST', path, 403, create, 'admin')
    call('POST', path, 403, create, origin=b'https://wrong.test')
    call('POST', path, 422, {key: value for key, value in create.items() if key != 'estimated_minutes'})
    for invalid in (0, -1, 1441, '15', 1.5, True):
        call('POST', path, 422, dict(create, estimated_minutes=invalid))
    for invalid in (None, 'recommended', False):
        call('POST', path, 422, dict(create, requirement=invalid))
    task = call('POST', path, 201, create)
    assert task['requirement'] == 'required'
    assert call('POST', path, 201, create) == task
    assert call('POST', path, 201, dict(create, requirement='required')) == task
    call('POST', path, 409, dict(create, requirement='optional'))
    optional = call(
        'POST',
        path,
        201,
        dict(create, task_id=str(uuid4()), requirement='optional', estimated_minutes=15),
    )
    assert optional['requirement'] == 'optional' and optional['estimated_minutes'] == 15
    call('POST', path, 409, dict(create, name='不同'))
    target = path + '/' + task_id
    update = dict(payload, expected_revision=task['revision'], name='更新', estimated_minutes=None)
    call('PUT', target.replace('/h/', '/other/'), 404, update)
    call('PUT', target, 422, {key: value for key, value in update.items() if key != 'estimated_minutes'})
    for invalid in (None, 'recommended', False):
        call('PUT', target, 422, dict(update, requirement=invalid))
    changed = call('PUT', target, 200, dict(update, requirement='optional'))
    assert changed['no'] == task['no'] and changed['revision'] != task['revision']
    assert changed['estimated_minutes'] == 0
    stored_minutes = db.execute(
        "SELECT estimated_minutes FROM zg.task WHERE course_id = 'c' AND chapter_id = 'h' AND task_id = %s",
        (task_id,),
    ).fetchone()[0]
    assert stored_minutes == 0
    call('PUT', target, 409, update)
    call('DELETE', target, 409, dict(expected_revision=task['revision']))
    changed = call('PUT', target, 200, dict(update, expected_revision=changed['revision']))
    assert changed['requirement'] == 'optional'
    detail = call('GET', course_path, 200, role='admin')
    legacy, readback, read_optional = detail['chapters'][0]['tasks']
    assert legacy['task_id'] == 'legacy' and legacy['requirement'] is None
    assert readback == changed and read_optional == optional
    legacy = call('PUT', path + '/legacy', 200, dict(update, expected_revision=legacy['revision']))
    assert legacy['requirement'] is None
    assert call('GET', course_path, 200)['chapters'][0]['tasks'][0] == legacy
    call('DELETE', path + '/legacy', 204, dict(expected_revision=legacy['revision']))
    delete = dict(expected_revision=changed['revision'])
    db.execute('INSERT INTO zg.todo VALUES (%s)', (task_id,))
    call('DELETE', target, 409, delete)
    db.execute('DELETE FROM zg.todo')
    keys = ('c', 'h', task_id)
    other_keys = ('c', 'other', task_id)
    db.execute("""
        INSERT INTO zg.task (course_id, chapter_id, task_id, name, no, pos, requirement)
        VALUES ('c', 'other', %s, '另一章同编号任务', '01', 1, 'optional')
    """, (task_id,))
    db.execute(PROGRESS_INSERT, other_keys)
    db.execute(PROGRESS_INSERT, keys)
    assert '进度' in call('DELETE', target, 409, delete)['detail']
    assert db.execute("SELECT * FROM zg.task_progress WHERE chapter_id = 'h'").fetchall() == [keys]
    db.execute("DELETE FROM zg.task_progress WHERE chapter_id = 'h'")
    call('DELETE', target, 204, delete)
    assert db.execute('SELECT * FROM zg.task_progress').fetchall() == [other_keys]
    db.execute('DELETE FROM zg.task_progress')

    optional_target = path + '/' + optional['task_id']
    optional_delete = dict(expected_revision=optional['revision'])
    db.execute('ALTER TABLE zg.task_progress ENABLE ROW LEVEL SECURITY')
    call('DELETE', optional_target, 503, optional_delete)
    db.execute('ALTER TABLE zg.task_progress DISABLE ROW LEVEL SECURITY')
    verify_delete_races(db, lambda status: call('DELETE', optional_target, status, optional_delete),
                        optional['task_id'])


if __name__ == "__main__":
    run_isolated(run, task_write=True)
    print("PASS chapter task CRUD, authorization, retries, revision, references, and PostgreSQL lock races")
