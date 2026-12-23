"""在隔离 PostgreSQL 验证助教撤任及历史留存。"""
import os
from pathlib import Path

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.teaching_assistants.revocations import router


def scenario(db):
    """验证权限、迁移缺失、逐项结果及重试。

    Args:
        db: 临时 PostgreSQL 连接。
    """
    db.execute("""
        CREATE SCHEMA zg;
        CREATE TABLE zg.account (account_id text PRIMARY KEY);
        CREATE TABLE zg.account_term (term_id text PRIMARY KEY, account_id text REFERENCES zg.account,
                                      kind text, ended_at timestamptz);
        CREATE TABLE zg.teaching_assignment (term_id text REFERENCES zg.account_term, ended_at timestamptz);
        INSERT INTO zg.account VALUES ('a'),('b');
        INSERT INTO zg.account_term VALUES ('ta','a','ta',NULL), ('lecturer','a','lecturer',NULL),
            ('old','b','ta',now());
        INSERT INTO zg.teaching_assignment VALUES ('ta',NULL), ('ta',now()), ('lecturer',NULL);
    """)
    os.environ['ADMIN_MEMBER_WRITE_DATABASE_URL'] = os.environ['DATABASE_URL']
    os.environ['ADMIN_MEMBER_WRITE_ENABLED'] = 'true'
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    app.include_router(router)
    endpoint = '/api/auth/teaching-assistant-revocations'
    body = {'assistant_ids': ['old','ta','lecturer','unknown'], 'reason': '任期调整'}
    request(app, 'POST', endpoint, 401, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='a', name='管理员', role='admin')
    request(app, 'POST', endpoint, 403, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='a', name='管理员', role='super_admin')
    request(app, 'POST', endpoint, 403, body=body, origin=None)
    request(app, 'POST', endpoint, 503, body=body)
    path = Path(__file__).resolve().parents[1] / 'migrations/shared/admin_assistant_revocations.sql'
    db.execute(path.read_text())
    result, _ = request(app, 'POST', endpoint, 200, body=body)
    assert [item['result'] for item in result['items']] == ['already_ended','revoked','not_found','not_found']
    result, _ = request(app, 'POST', endpoint, 200, body=body)
    assert result['items'][1]['result'] == 'already_ended'
    assert db.execute('SELECT term_id, reason, admin_id FROM zg.admin_assistant_revocation').fetchall() == [
        ('ta', '任期调整', 'a')]
    assert db.execute('SELECT term_id FROM zg.teaching_assignment WHERE ended_at IS NULL').fetchall() == [('lecturer',)]
    assert db.execute("SELECT count(*) FROM zg.teaching_assignment WHERE term_id='ta'").fetchone()[0] == 2


if __name__ == '__main__':
    run_isolated(scenario)
    print('助教撤任隔离 PostgreSQL 回归通过')
