"""通过临时 PostgreSQL 验证路线归档与反馈。"""

import os
from pathlib import Path

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.learning.route import workflow as route_workflow
from app.learning.route import router as routes


def scenario(db):
    """验证权限、旧版本拒绝及历史快照保留。

    Args:
        db: 仅用于准备和检查隔离库数据的连接。
    """
    db.execute("""
        CREATE SCHEMA zg;
        CREATE TABLE zg.route (route_id text PRIMARY KEY, status text, updated_at timestamptz);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, route_id text REFERENCES zg.route);
        CREATE TABLE zg.account_term (account_id text, kind text);
        CREATE TABLE zg.learning_route_release (route_id text PRIMARY KEY, published_at timestamptz,
            published_updated_at timestamptz, snapshot jsonb);
        INSERT INTO zg.route VALUES ('camp/r', 'draft', '2026-12-01T00:00Z');
        INSERT INTO zg.account VALUES ('operator',NULL), ('student','camp/r');
        INSERT INTO zg.account_term VALUES ('student','student');
        INSERT INTO zg.learning_route_release VALUES ('camp/r', now(), now(),
            '{"name":"已发布路线","description":"","stages":[]}');
    """)
    os.environ['LEARNING_DATABASE_URL'] = os.environ['DATABASE_URL']
    os.environ['LEARNING_ROUTE_WRITE_ENABLED'] = 'true'
    os.environ['LEARNING_COURSE_CREATOR_MAP'] = '{"test":"operator"}'
    app = FastAPI()
    app.state.settings = Settings()
    app.include_router(route_workflow.router)
    app.include_router(routes.router)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='super_admin')
    archive = '/api/auth/learning/routes/camp/r/archive'
    feedback = '/api/auth/learning/route-match-feedback'
    body = {'expected_updated_at': '2026-12-01T00:00:00Z', 'reason': '历史期次'}
    request(app, 'POST', archive, 403, body=body, origin=None)
    request(app, 'POST', archive, 503, body=body)
    assert db.execute('SELECT status FROM zg.route').fetchone() == ('draft',)
    sql = Path(__file__).resolve().parents[1] / 'migrations/shared/admin_route_workflow.sql'
    db.execute(sql.read_text(encoding='utf-8'))
    request(app, 'POST', archive, 409, body=body | {'expected_updated_at': '2026-11-01T00:00:00Z'})
    saved, _ = request(app, 'POST', archive, 200, body=body)
    assert saved['status'] == 'archived' and saved['updated_at'] == saved['archived_at']
    request(app, 'POST', archive, 409, body=body | {'expected_updated_at': saved['updated_at']})
    assert db.execute('SELECT reason, operator_account_id FROM zg.admin_route_archive').fetchone() == (
        '历史期次', 'operator')
    release, _ = request(app, 'GET', '/api/auth/learning/routes/camp/r/release', 200)
    assert release['snapshot']['name'] == '已发布路线'
    detail = {'student_id': 'student', 'route_id': 'camp/r', 'reason': '应人工纠正'}
    request(app, 'POST', feedback, 404, body=detail | {'student_id': 'operator'})
    result, _ = request(app, 'POST', feedback, 201, body=detail)
    assert db.execute('SELECT feedback_id::text, student_id FROM zg.admin_route_match_feedback').fetchone() == (
        result['feedback_id'], 'student')
    assert db.execute("SELECT route_id FROM zg.account WHERE account_id='student'").fetchone() == ('camp/r',)


if __name__ == '__main__':
    run_isolated(scenario)
    print('路线归档与反馈隔离 PostgreSQL 回归通过')
