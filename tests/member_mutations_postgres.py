"""在隔离 PostgreSQL 中验收成员档案和培训状态。"""

import os

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.members.router import router


def scenario(owner):
    """验证版本冲突、权限和成员培训状态回读。

    Args:
        owner: 隔离数据库的初始化连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.acct_personal AS (name text, avatar text, school text, major text,
            grade text, student_number text, training_status text, engineer_level text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, username text, personal zg.acct_personal,
            camp_periods int[] NOT NULL DEFAULT '{}',
            name text GENERATED ALWAYS AS ((personal).name) STORED);
        CREATE TABLE zg.account_term (
            term_id text,
            account_id text,
            kind text,
            department_at_start text,
            title text NOT NULL,
            ended_at timestamptz
        );
        CREATE VIEW zg.member_identity AS SELECT account_id, (personal).school AS school,
            (personal).engineer_level AS engineer_level, NULL::text AS department FROM zg.account;
        CREATE TABLE zg.admin_association_membership (
            account_id text PRIMARY KEY, status text NOT NULL, updated_by text NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
        CREATE TABLE zg.admin_camp_group (camp_year int, group_id text, leader_account_id text);
        INSERT INTO zg.account (account_id, username, personal, camp_periods) VALUES
            ('camp/a','a',ROW('旧姓名',NULL,'甲校','专业','2026','100','培训中','初阶'), ARRAY[2026]),
            ('b','b',ROW('成员B',NULL,'乙校','专业','2026',NULL,'培训中','初阶'), '{}');
        INSERT INTO zg.account_term (term_id, account_id, kind, department_at_start, title, ended_at) VALUES
            ('term-a', 'camp/a', 'student', NULL, '学员', NULL),
            ('duty-a', 'camp/a', 'department_officer', '技术部', '技术部干事', NULL),
            ('past-duty-a', 'camp/a', 'department_head', '宣传部', '宣传部部长', '2025-01-01T00:00:00Z');
        INSERT INTO zg.admin_camp_group VALUES (2026, 'group-1', 'camp/a');
    """)
    os.environ['LEARNING_DATABASE_URL'] = os.environ['DATABASE_URL']
    os.environ['ADMIN_MEMBER_WRITE_DATABASE_URL'] = os.environ['DATABASE_URL']
    app = FastAPI()
    app.state.settings = Settings()
    app.include_router(router)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='super_admin')
    path = '/api/auth/members/camp/a'
    batch = '/api/auth/members/training-status-changes'
    before, _ = request(app, 'GET', path, 200)
    expected_duties = ['技术部 · 技术部干事']
    expected_roles = ['camp_leader', 'department_officer', 'student']
    assert before['department_duties'] == expected_duties
    assert before['roles'] == expected_roles
    assert before['association_status'] == 'non_association'
    assert before['department'] == '2026 年训练营'
    patch = {'expected_revision': before['revision'], 'name': '新姓名', 'school': '新学校', 'student_number': None}
    os.environ['ADMIN_MEMBER_WRITE_ENABLED'] = 'false'
    request(app, 'PATCH', path, 403, body=patch)
    os.environ['ADMIN_MEMBER_WRITE_ENABLED'] = 'true'
    request(app, 'PATCH', path, 403, body=patch, origin=None)
    new, _ = request(app, 'PATCH', path, 200, body=patch)
    assert new['name'] == '新姓名' and new['school'] == '新学校' and new['student_number'] is None
    assert new['major'] == '专业' and new['revision'] != before['revision']
    assert new['department_duties'] == expected_duties
    request(app, 'PATCH', path, 409, body=patch)
    body = {'account_ids': ['b', 'camp/a', 'missing'], 'target_status': 'withdrawn'}
    result, _ = request(app, 'POST', batch, 200, body=body)
    assert [item['result'] for item in result['items']] == ['not_student', 'updated', 'not_found']
    again, _ = request(app, 'POST', batch, 200, body=body)
    assert again['items'][1]['result'] == 'unchanged'
    after, _ = request(app, 'GET', path, 200)
    assert after['training_status'] == 'withdrawn' and after['roles'] == expected_roles
    assert after['department_duties'] == expected_duties
    status_path = path + '/association-status'
    changed, _ = request(app, 'PATCH', status_path, 200,
                         body={'status': 'graduated', 'expected_revision': after['revision']})
    assert changed['association_status'] == 'graduated'
    assert changed['revision'] != after['revision']
    request(app, 'PATCH', status_path, 409,
            body={'status': 'withdrawn', 'expected_revision': after['revision']})
    request(app, 'PATCH', path, 409, body={**patch, 'expected_revision': after['revision']})
    current, _ = request(app, 'GET', path, 200)
    assert current['association_status'] == 'graduated' and current['revision'] == changed['revision']
    filtered, _ = request(app, 'GET', '/api/auth/members', 200, query_string=b'association_status=graduated')
    assert [item['account_id'] for item in filtered['items']] == ['camp/a']


if __name__ == '__main__':
    run_isolated(scenario)
    print('成员维护隔离 PostgreSQL 回归通过')
