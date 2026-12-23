"""在隔离 PostgreSQL 验证教师确认及管理端统计回读。"""
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from subprocess import run
from time import monotonic, sleep
from urllib.parse import urlencode

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.learning.progress.confirmations import router
from app.learning.summary.router import router as summary_router

VERSION = '21a6080e-502b-43e6-9cf2-42b46edc7912'


def scenario(db):
    """检查权限、版本一致性、持久化、幂等及汇总回读。

    Args:
        db: 临时 PostgreSQL 实例连接。
    """
    db.execute('''
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (school text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal, route_id text);
        CREATE TABLE zg.course (course_id text PRIMARY KEY, name text, teacher_id text, status text);
        CREATE TABLE zg.enrollment_data (account_id text, course_id text, completed boolean,
            finished_at timestamptz, PRIMARY KEY(account_id, course_id));
        INSERT INTO zg.account VALUES ('teacher', NULL, NULL), ('a', ROW('甲校'),'r'),
            ('b',ROW('甲校'),'r'), ('c',ROW('甲校'),'r');
        INSERT INTO zg.course VALUES ('c1','课程','teacher','active'),('c2','其他课程','other','active');
        INSERT INTO zg.enrollment_data VALUES ('a','c1',false,NULL), ('b','c1',true,now()), ('c','c1',false,NULL);
    ''')
    os.environ.update(LEARNING_DATABASE_URL=os.environ['DATABASE_URL'],
                      LEARNING_COURSE_CONFIRMATION_WRITE_DATABASE_URL=os.environ['DATABASE_URL'],
                      LEARNING_COURSE_CONFIRMATION_WRITE_ENABLED='true',
                      LEARNING_COURSE_CONFIRMATION_TEACHER_MAP=json.dumps({'local': {'operator': 'teacher'}}))
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    app.include_router(router)
    app.include_router(summary_router)
    endpoint = '/api/auth/learning/course-confirmations'
    body = dict(course_id='c1', version_id=VERSION, account_ids=['c','a','b','missing'],
                evidence='线下审核通过', idempotency_key='batch-1')
    request(app, 'POST', endpoint, 401, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='unmapped', name='管理员', role='super_admin')
    request(app, 'POST', endpoint, 403, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='operator', name='教师', role='admin')
    request(app, 'POST', endpoint, 403, body=body, origin=None)
    request(app, 'POST', endpoint, 503, body=body)
    path = Path(__file__).resolve().parents[1] / 'migrations/shared'
    for migration in ('admin_course_versions.sql','admin_enrollment_version.sql','admin_course_confirmations.sql'):
        db.execute((path / migration).read_text())
    request(app, 'POST', endpoint, 403, body={**body, 'course_id': 'c2'})
    request(app, 'POST', endpoint, 404, body=body)
    db.execute("INSERT INTO zg.admin_course_version (course_id, name, version_id, version_number, "
               "draft_revision, snapshot, published_by) VALUES ('c1','发布名',%s,1,repeat('a',64),'{}','admin')",
               (VERSION,))
    db.execute("UPDATE zg.enrollment_data SET admin_course_version_id=%s WHERE account_id IN ('a','b')", (VERSION,))
    # 有历史开放记录但无收讫记录时，仍由任课教师显式确认课程完成。
    db.execute("""
        CREATE TABLE zg.assignment_workflow (course_id text, assignment_id text, active boolean);
        CREATE TABLE zg.service_submission_attempt (submission_id text);
        CREATE TABLE zg.admin_assignment_receipt (receipt_id uuid);
        INSERT INTO zg.assignment_workflow VALUES ('c1', 'history', true);
    """)
    assert db.execute("SELECT completed FROM zg.enrollment_data WHERE account_id='a'").fetchone() == (False,)
    original, _ = request(app, 'POST', endpoint, 200, body=body)
    assert db.execute("SELECT * FROM zg.assignment_workflow").fetchall() == [('c1', 'history', True)]
    assert db.execute("SELECT count(*) FROM zg.admin_assignment_receipt").fetchone() == (0,)
    assert db.execute("SELECT count(*) FROM zg.service_submission_attempt").fetchone() == (0,)
    assert [item['result'] for item in original['items']] == [
        'version_mismatch','confirmed','already_completed','not_enrolled']
    repeat, _ = request(app, 'POST', endpoint, 200, body=body)
    assert repeat == original
    request(app, 'POST', endpoint, 409, body={**body, 'evidence': '不同依据'})
    different_key, _ = request(app, 'POST', endpoint, 200, body={**body, 'idempotency_key': 'batch-2'})
    assert different_key['items'][1]['result'] == 'already_completed'
    assert db.execute("SELECT completed, finished_at IS NOT NULL FROM zg.enrollment_data WHERE account_id='a'").fetchone() == (True, True)
    assert db.execute("SELECT count(*) FROM zg.admin_course_confirmation WHERE admin_id='operator'").fetchone()[0] == 2
    summary, _ = request(app, 'GET', '/api/auth/learning/progress/course-summary', 200,
                         query_string=f'version_id={VERSION}'.encode())
    assert summary['items'][0]['completed'] == 2 and summary['items'][0]['completion_percent'] == 100

    verify_parallel_progress(db, app, endpoint, body)


SERVICE_REQUEST = """
import asyncio
import json
import sys
from uuid import UUID
from app.core.security import COOKIE_NAME, create_token
from app.main import app

async def call(method, done=None):
    token = create_token(UUID(int=1), UUID(int=3), 'x' * 40)
    headers = [(b'cookie', f'{COOKIE_NAME}={token}'.encode()),
               (b'origin', b'http://127.0.0.1:5173'), (b'content-type', b'application/json')]
    payload = json.dumps(dict(course_id='c1', chapter_id='first', task_id='r', done=done)).encode()
    events = []
    async def receive():
        return {'type': 'http.request', 'body': payload, 'more_body': False}
    async def send(event):
        events.append(event)
    await app(dict(type='http', method=method, path='/api/learning/progress', headers=headers,
                   root_path='', query_string=b'', scheme='http'), receive, send)
    assert events[0]['status'] == 200, events
    assert (b'cache-control', b'no-store') in events[0]['headers']
    course, = json.loads(b''.join(event.get('body', b'') for event in events[1:]))['courses']
    assert course['course_id'] == 'c1' and course['total']['done'] == int(done)
    assert 'completed' not in course and 'finished_at' not in course

async def check(done):
    await call('PUT', done)
    await call('GET', done)

asyncio.run(check(sys.argv[1] == 'true'))
"""


def _wait_for_blocked_request(db, future, blocker, role, timeout):
    """在隔离库中核对争用同一报名行的连接及其实际阻塞方。"""
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        if future.done():
            future.result()
            raise AssertionError(f'{role} 请求未等待报名行锁')

        db.execute('SELECT pg_stat_clear_snapshot()')
        rows = db.execute("""
            SELECT pid, application_name, pg_blocking_pids(pid)
              FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query LIKE '%zg.enrollment_data%'
        """).fetchall()
        for pid, name, blockers in rows:
            is_learner = name == 'regression-learner'
            if is_learner == (role == 'learner') and blocker in blockers:
                return pid
        sleep(0.02)
    raise AssertionError(f'{role} 请求未在 {timeout} 秒内等待预期连接 {blocker}')


def verify_parallel_progress(db, app, endpoint, body):
    """验证双端请求实际争用同一报名行，且分别提交自己的状态。

    Args:
        db: 隔离库的初始化连接，也是争用测试的行锁持有者。
        app: 已挂载教师确认与管理汇总的查询应用。
        endpoint: 教师确认请求路径。
        body: 包含已发布课程版本的请求样例。
    """
    db.execute("""
        ALTER TABLE zg.account ADD COLUMN roles text[];
        CREATE TABLE zg.service_account (account_id uuid PRIMARY KEY, name text, roles text[], session_id uuid);
        CREATE TABLE zg.learning_student_identity (service_account_id uuid PRIMARY KEY, student_id text UNIQUE);
        CREATE TABLE zg.chapter (course_id text, chapter_id text, name text, pos int);
        CREATE TABLE zg.task (course_id text, chapter_id text, task_id text, name text, pos int,
            requirement text, counts_toward_progress bool);
        CREATE TABLE zg.task_progress (account_id text, course_id text, chapter_id text, task_id text,
            done bool NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (account_id, course_id, chapter_id, task_id));
        CREATE VIEW zg.chapter_access AS SELECT account_id, course_id, 'first'::text AS chapter_id,
            true AS accessible, true AS classified, false AS required, false AS optional
            FROM zg.enrollment_data;
        INSERT INTO zg.account VALUES ('d', ROW('甲校'), 'r', ARRAY['student']);
        INSERT INTO zg.service_account VALUES ('00000000-0000-0000-0000-000000000001',
            '学员丁', ARRAY['student'], '00000000-0000-0000-0000-000000000003');
        INSERT INTO zg.learning_student_identity VALUES ('00000000-0000-0000-0000-000000000001', 'd');
        INSERT INTO zg.chapter VALUES ('c1', 'first', '第一章', 1);
        INSERT INTO zg.task VALUES ('c1', 'first', 'r', '必修', 1, 'required', true);
    """)
    db.execute("INSERT INTO zg.enrollment_data VALUES ('d','c1',false,NULL,%s)", (VERSION,))
    service = Path(__file__).resolve().parents[2] / 'szumiee-service-api'
    python = Path(os.environ.get('COURSE_CONFIRMATION_SERVICE_PYTHON', str(service / '.venv/bin/python')))
    service_env = {k: v for k, v in os.environ.items() if k not in {'PYTHONPATH', 'PYTHONHOME'}}
    query = urlencode({'host': db.info.host, 'port': db.info.port})
    service_env.update(AUTH_MODE='shared', DATABASE_URL=f'postgresql://{db.info.user}@/postgres?{query}',
                       PGAPPNAME='regression-learner')
    os.environ['PGAPPNAME'] = 'regression-teacher'
    new_body = dict(body, account_ids=['d'], idempotency_key='concurrent')
    with ThreadPoolExecutor(max_workers=2) as pool:
        with db.transaction():
            db.execute("SELECT 1 FROM zg.enrollment_data WHERE account_id='d' FOR UPDATE")
            learner = pool.submit(run, [python, '-c', SERVICE_REQUEST, 'true'], cwd=service,
                                  env=service_env, check=True, timeout=15)
            # 学员进程需先导入应用。在报名行已阻塞后再开始计教师请求的等待时间。
            learner_pid = _wait_for_blocked_request(db, learner, db.info.backend_pid, 'learner', 12)
            teacher = pool.submit(request, app, 'POST', endpoint, 200, body=new_body)
            teacher_pid = _wait_for_blocked_request(db, teacher, learner_pid, 'teacher', 3)
            assert teacher_pid != learner_pid
        learner.result()
        assert teacher.result()[0]['items'][0]['result'] == 'confirmed'
    enrollment = "SELECT completed, finished_at FROM zg.enrollment_data WHERE account_id='d'"
    completed = db.execute(enrollment).fetchone()
    assert completed[0] is True and completed[1] is not None
    assert db.execute("SELECT done FROM zg.task_progress WHERE account_id='d'").fetchone() == (True,)
    run([python, '-c', SERVICE_REQUEST, 'false'], cwd=service, env=service_env, check=True, timeout=15)
    assert db.execute(enrollment).fetchone() == completed
    assert db.execute("SELECT done FROM zg.task_progress WHERE account_id='d'").fetchone() == (False,)


if __name__ == '__main__':
    run_isolated(scenario)
    print('课程确认隔离 PostgreSQL 回归通过')
