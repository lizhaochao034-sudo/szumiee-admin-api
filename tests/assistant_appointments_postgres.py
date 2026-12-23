"""在隔离库验证助教任命、重试和撤任后重新任命。"""
import os
from pathlib import Path

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.teaching_assistants.appointments import router
from app.teaching_assistants.revocations import router as revoke_router
from app.teaching_assistants.router import router as directory_router


def scenario(db):
    """通过 HTTP 校验任命结果和后续任期读取。

    Args:
        db: 临时 PostgreSQL 连接。
    """
    db.execute('''
        CREATE SCHEMA zg;
        CREATE TYPE zg.duties AS (department text);
        CREATE TYPE zg.personal AS (school text);
        CREATE TYPE zg.acct_duty_kind AS ENUM ('ta', 'student');
        CREATE TABLE zg.account (account_id text PRIMARY KEY, name text, username text,
                                 personal zg.personal, "职务" zg.duties);
        CREATE TABLE zg.account_term (term_id text PRIMARY KEY, account_id text REFERENCES zg.account,
            kind zg.acct_duty_kind NOT NULL, department_at_start text, title text NOT NULL,
            started_at timestamptz, ended_at timestamptz, legacy_start_unknown boolean NOT NULL);
        CREATE UNIQUE INDEX account_term_current ON zg.account_term
            (account_id, kind, COALESCE(department_at_start, '')) WHERE ended_at IS NULL;
        CREATE TABLE zg.teaching_assignment (term_id text REFERENCES zg.account_term,
            course_id text, ended_at timestamptz);
        INSERT INTO zg.account VALUES ('a','甲',NULL,NULL,ROW('教研部')),
            ('b','乙',NULL,NULL,NULL), ('legacy','丙',NULL,NULL,ROW('教研部'));
        INSERT INTO zg.account_term (term_id, account_id, kind, title, legacy_start_unknown)
            VALUES ('legacy','legacy','ta','旧助教',true);
    ''')
    os.environ['ADMIN_MEMBER_WRITE_DATABASE_URL'] = os.environ['DATABASE_URL']
    os.environ['ADMIN_MEMBER_WRITE_ENABLED'] = 'true'
    os.environ['LEARNING_DATABASE_URL'] = os.environ['DATABASE_URL']
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    for item in (router, directory_router, revoke_router):
        app.include_router(item)
    endpoint = '/api/auth/teaching-assistant-appointments'
    association = {'account_id': 'a', 'assistant_type': 'association'}
    camp = {'account_id': 'b', 'assistant_type': 'camp', 'camp_year': 2026}
    request(app, 'POST', endpoint, 401, body=association)
    app.dependency_overrides[current_admin] = lambda: Identity(id='operator', name='管理员', role='admin')
    request(app, 'POST', endpoint, 403, body=association)
    app.dependency_overrides[current_admin] = lambda: Identity(id='operator', name='管理员', role='super_admin')
    request(app, 'POST', endpoint, 403, body=association, origin=None)
    request(app, 'POST', endpoint, 422, body={'account_id': 'a'})
    request(app, 'POST', endpoint, 422, body={**association, 'assistant_type': None})
    request(app, 'POST', endpoint, 422, body={**association, 'camp_year': 2026})
    request(app, 'POST', endpoint, 422, body={**camp, 'camp_year': None})
    request(app, 'POST', endpoint, 503, body=association)
    migrations = Path(__file__).resolve().parents[1] / 'migrations/shared'
    for name in ('admin_assistant_appointments.sql', 'admin_assistant_revocations.sql'):
        db.execute((migrations / name).read_text())
    request(app, 'POST', endpoint, 404, body={**association, 'account_id': 'other'})
    request(app, 'POST', endpoint, 409, body={**association, 'account_id': 'b'})
    request(app, 'POST', endpoint, 409, body={**association, 'account_id': 'legacy'})
    request(app, 'POST', endpoint, 503, body=camp)
    db.execute('ALTER TABLE zg.account ADD COLUMN camp_periods integer[]')
    request(app, 'POST', endpoint, 409, body=camp)
    db.execute("UPDATE zg.account SET camp_periods=ARRAY[2026] WHERE account_id='b'")
    first, _ = request(app, 'POST', endpoint, 200, body=association)
    assert first['result'] == 'appointed'
    repeat, _ = request(app, 'POST', endpoint, 200, body=association)
    assert repeat == {**first, 'result': 'unchanged'}
    second, _ = request(app, 'POST', endpoint, 200, body=camp)
    assert second['result'] == 'appointed' and second['camp_year'] == 2026
    request(app, 'POST', endpoint, 409, body={**camp, 'camp_year': 2025})
    directory, _ = request(app, 'GET', '/api/auth/teaching-assistants', 200)
    assert first['assistant_id'] in {item['assistant_id'] for item in directory['items']}
    request(app, 'POST', '/api/auth/teaching-assistant-revocations', 200,
            body={'assistant_ids': [first['assistant_id']], 'reason': '任期调整'})
    new, _ = request(app, 'POST', endpoint, 200, body=association)
    assert new['assistant_id'] != first['assistant_id']
    assert db.execute('SELECT count(*) FROM zg.admin_assistant_appointment').fetchone()[0] == 3


if __name__ == '__main__':
    run_isolated(scenario)
    print('助教任命隔离 PostgreSQL 回归通过')
