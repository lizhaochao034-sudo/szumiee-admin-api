"""在隔离 PostgreSQL 验证助教分工的写入、回读及撤任。"""
import os
from pathlib import Path

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.teaching_assistants.revocations import router as revoke_router
from app.teaching_assistants.router import router as directory_router
from app.teaching_assistants.scopes import router as scope_router


def scenario(db):
    """通过 HTTP 验证四类范围的一次性保存和版本冲突。

    Args:
        db: 临时 PostgreSQL 连接。
    """
    db.execute('''
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (school text, grade text);
        CREATE TYPE zg.acct_duty_kind AS ENUM ('ta','student');
        CREATE TABLE zg.account (account_id text PRIMARY KEY, name text, username text, personal zg.personal);
        CREATE TABLE zg.account_term (term_id text PRIMARY KEY, account_id text REFERENCES zg.account,
            kind zg.acct_duty_kind, title text, started_at timestamptz, ended_at timestamptz,
            UNIQUE(term_id, account_id, kind));
        CREATE TABLE zg.course (course_id text PRIMARY KEY, name text, status text);
        CREATE TABLE zg.route (route_id text PRIMARY KEY, name text, status text);
        CREATE TABLE zg.route_course (course_id text REFERENCES zg.course, route_id text REFERENCES zg.route,
            pos integer);
        CREATE TABLE zg.classroom (classroom_id text PRIMARY KEY, name text);
        CREATE TABLE zg.teaching_assignment (teaching_assignment_id text PRIMARY KEY, term_id text,
            account_id text, course_id text REFERENCES zg.course, kind zg.acct_duty_kind,
            started_at timestamptz NOT NULL, ended_at timestamptz, legacy_start_unknown boolean NOT NULL,
            FOREIGN KEY (term_id, account_id, kind) REFERENCES zg.account_term(term_id, account_id, kind));
        CREATE UNIQUE INDEX teaching_active_course ON zg.teaching_assignment(term_id,course_id)
            WHERE ended_at IS NULL;
        INSERT INTO zg.account VALUES ('member','甲',NULL,ROW('甲校','2026级'));
        INSERT INTO zg.account_term VALUES ('term/1','member','ta','助教',now(),NULL);
        INSERT INTO zg.course VALUES ('old','旧课程','active'),('new','新课程','active'),
            ('archived','归档课程','archived');
        INSERT INTO zg.route VALUES ('route','路线一','active');
        INSERT INTO zg.route_course VALUES ('old','route',0),('new','route',1);
        INSERT INTO zg.classroom VALUES ('room','一号教室');
        INSERT INTO zg.teaching_assignment VALUES ('historic','term/1','member','old','ta',now(),NULL,false);
    ''')
    os.environ.update(ADMIN_MEMBER_WRITE_DATABASE_URL=os.environ['DATABASE_URL'],
                      ADMIN_MEMBER_WRITE_ENABLED='true', LEARNING_DATABASE_URL=os.environ['DATABASE_URL'])
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    for router in (directory_router, scope_router, revoke_router):
        app.include_router(router)
    endpoint = '/api/auth/teaching-assistants/term/1/assignments'
    directory = '/api/auth/teaching-assistants'
    scope = dict(course_ids=['new'], route_ids=['route'], grades=['2026级'], classroom_ids=['room'])
    body = {**scope, 'expected_revision': '0' * 64}
    request(app, 'PUT', endpoint, 401, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='operator', name='管理员', role='admin')
    request(app, 'PUT', endpoint, 403, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='operator', name='管理员', role='super_admin')
    request(app, 'PUT', endpoint, 403, body=body, origin=None)
    listing, _ = request(app, 'GET', directory, 200)
    assert listing['items'][0]['assignments'] is None
    request(app, 'PUT', endpoint, 503, body=body)
    migrations = Path(__file__).resolve().parents[1] / 'migrations/shared'
    for name in ('admin_assistant_scopes.sql', 'admin_assistant_revocations.sql'):
        db.execute((migrations / name).read_text())
    listing, _ = request(app, 'GET', directory, 200)
    version = listing['items'][0]['assignments']['revision']
    assert listing['items'][0]['assignments']['course_ids'] == ['old']
    body['expected_revision'] = version
    request(app, 'PUT', endpoint, 422, body={**body, 'course_ids': ['new', 'new']})
    request(app, 'PUT', endpoint, 409, body={**body, 'course_ids': ['archived']})
    request(app, 'PUT', endpoint, 409, body={**body, 'route_ids': ['missing']})
    request(app, 'PUT', endpoint, 409, body={**body, 'grades': ['unknown']})
    request(app, 'PUT', endpoint, 409, body={**body, 'classroom_ids': ['missing']})
    assert db.execute('SELECT count(*) FROM zg.admin_assistant_scope_revision').fetchone()[0] == 0
    saved, _ = request(app, 'PUT', endpoint, 200, body=body)
    # 响应除范围外还带课程名、所属路线名与教室名，供目录直接展示。
    assert {key: saved[key] for key in scope} == scope
    assert saved['course_names'] == {'new': '新课程'}
    assert saved['course_routes'] == {'new': ['路线一']}
    assert saved['classroom_names'] == {'room': '一号教室'}
    assert saved['assistant_id'] == 'term/1'
    assert saved['revision'] != version
    request(app, 'PUT', endpoint, 409, body=body)
    repeat, _ = request(app, 'PUT', endpoint, 200, body={**body, 'expected_revision': saved['revision']})
    assert repeat == saved
    listing, _ = request(app, 'GET', directory, 200)
    assert listing['items'][0]['assignments'] == saved
    assert db.execute('SELECT course_id, ended_at IS NULL FROM zg.teaching_assignment ORDER BY course_id').fetchall() == [
        ('new', True), ('old', False)]
    assert db.execute('SELECT count(*) FROM zg.admin_assistant_scope_revision').fetchone()[0] == 1
    # 历史任期可先保存分工，再补登记类别，无需重复任命。
    db.execute((migrations / 'admin_assistant_appointments.sql').read_text())
    db.execute('ALTER TABLE zg.account ADD COLUMN camp_periods integer[] DEFAULT ARRAY[2026]')
    registration = {**body, 'expected_revision': saved['revision'], 'kind': 'camp', 'camp_year': 2026,
                    'course_ids': [], 'route_ids': [], 'grades': []}
    registered, _ = request(app, 'PUT', endpoint, 200, body=registration)
    assert registered['assistant_id'] == 'term/1'
    listing, _ = request(app, 'GET', directory, 200)
    assert listing['items'][0]['assistant_type'] == 'camp' and listing['items'][0]['camp_year'] == 2026
    # 只改变营期且四类分工相同，仍须拒绝旧页面的请求。
    db.execute("UPDATE zg.account SET camp_periods=ARRAY[2026,2027] WHERE account_id='member'")
    next_year = {**registration, 'expected_revision': registered['revision'], 'camp_year': 2027}
    moved, _ = request(app, 'PUT', endpoint, 200, body=next_year)
    assert moved['revision'] != registered['revision'], '只改期次也应推进版本'
    request(app, 'PUT', endpoint, 409, body={**next_year, 'camp_year': 2026})
    again, _ = request(app, 'PUT', endpoint, 200, body={**next_year, 'expected_revision': moved['revision']})
    assert again == moved
    listing, _ = request(app, 'GET', directory, 200)
    assert listing['items'][0]['camp_year'] == 2027
    request(app, 'POST', '/api/auth/teaching-assistant-revocations', 200,
            body={'assistant_ids': ['term/1'], 'reason': '撤任回归'})
    request(app, 'PUT', endpoint, 409, body={**body, 'expected_revision': moved['revision']})
    listing, _ = request(app, 'GET', directory, 200, query_string=b'state=all')
    assert listing['items'][0]['assignments'] is None and listing['items'][0]['active_course_ids'] == []
    assert db.execute('SELECT count(*) FROM zg.admin_assistant_scope_revision').fetchone()[0] == 3


if __name__ == '__main__':
    run_isolated(scenario)
    print('助教分工隔离 PostgreSQL 回归通过')
