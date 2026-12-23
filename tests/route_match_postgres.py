"""验证路线试算读取学员档案并保留原有名单。"""

import os

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.learning.route.match import router


def scenario(db):
    """验证学校规则、排除名单、同优先级和显式默认。

    Args:
        db: 临时 PostgreSQL 的初始化连接。
    """
    db.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (school text);
        CREATE TABLE zg.route (route_id text PRIMARY KEY, status text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal, route_id text);
        CREATE TABLE zg.account_term (account_id text, kind text, ended_at timestamptz);
        INSERT INTO zg.route VALUES ('existing','draft'), ('old','archived');
        INSERT INTO zg.account VALUES ('a',ROW('甲校'),'existing'), ('b',ROW('甲校'),NULL),
            ('c',ROW('乙校'),NULL), ('d',ROW('甲校'),NULL), ('e',ROW('甲校'),NULL);
        INSERT INTO zg.account_term VALUES ('a','student',NULL), ('b','student',NULL),
            ('c','student',NULL), ('d','student',now()), ('e','student',NULL);
    """)
    os.environ['LEARNING_DATABASE_URL'] = os.environ['DATABASE_URL']
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    app.include_router(router)
    path = '/api/auth/learning/route-matches/preview'
    candidates = [
        {'key': 'x', 'route_id': 'existing', 'schools': ['甲校'], 'priority': 10,
         'excluded_student_ids': ['e']},
        {'key': 'y', 'schools': ['甲校'], 'priority': 10, 'excluded_student_ids': ['b','e']},
        {'key': 'z', 'schools': ['甲校'], 'priority': 1, 'excluded_student_ids': ['e']},
        {'key': 'default', 'is_default': True, 'priority': 20, 'excluded_student_ids': ['e']},
    ]
    body = {'student_ids': ['a','b','c','d','e','missing'], 'candidates': candidates}
    request(app, 'POST', path, 401, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='admin')
    result, _ = request(app, 'POST', path, 200, body=body)
    assert [row['result'] for row in result['items']] == [
        'manual_review', 'matched', 'defaulted', 'not_student', 'excluded', 'not_found']
    assert result['items'][0]['matching_keys'] == ['x','y','z'] and result['items'][0]['selected_key'] is None
    assert result['items'][1]['matching_keys'] == ['x','z'] and result['items'][1]['selected_key'] == 'x'
    assert result['items'][2]['selected_key'] == 'default'
    no_default, _ = request(app, 'POST', path, 200, body=body | {'candidates': candidates[:3]})
    assert no_default['items'][2]['result'] == 'no_match'
    request(app, 'POST', path, 422, body=body | {'student_ids': ['a','a']})
    request(app, 'POST', path, 422, body=body | {
        'candidates': candidates + [{'key': 'extra', 'priority': 1, 'is_default': True}]})
    request(app, 'POST', path, 404, body=body | {'candidates': [candidates[0] | {'route_id': 'missing'}]})
    request(app, 'POST', path, 409, body=body | {'candidates': [candidates[0] | {'route_id': 'old'}]})
    assert db.execute("SELECT route_id FROM zg.account WHERE account_id='a'").fetchone() == ('existing',)


if __name__ == '__main__':
    run_isolated(scenario)
    print('路线匹配预览隔离 PostgreSQL 回归通过')
