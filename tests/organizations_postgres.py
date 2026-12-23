"""验证组织索引和名单使用当前档案与任期。"""

import os
from pathlib import Path

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.organizations.camp_groups import router as camp_router
from app.organizations.department_mutations import router as mutations_router
from app.organizations.router import router


def scenario(db):
    """覆盖旧库期次缺失、迁移后年份去重及部门职务回读。

    Args:
        db: 初始化和检查测试数据的临时 PostgreSQL 连接。
    """
    db.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (name text, school text);
        CREATE TYPE zg.duties AS (department text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal, "职务" zg.duties);
        CREATE TYPE zg.acct_duty_kind AS ENUM ('student','department_head','department_officer');
        ALTER TABLE zg.account ADD COLUMN username text;
        CREATE TABLE zg.account_term (account_id text, kind zg.acct_duty_kind, title text,
            department_at_start text, ended_at timestamptz,
            term_id text PRIMARY KEY DEFAULT gen_random_uuid()::text, started_at timestamptz DEFAULT now(),
            legacy_start_unknown boolean DEFAULT false);
        INSERT INTO zg.account VALUES ('a',ROW('甲','甲校'),ROW('engineering/core')),
            ('b',ROW('乙','乙校'),ROW('engineering/core')), ('c',ROW('丙','甲校'),ROW(NULL));
        UPDATE zg.account SET username = 'login-' || account_id;
        CREATE ROLE organization_reader LOGIN;
        GRANT USAGE ON SCHEMA zg TO organization_reader;
        GRANT SELECT (account_id, personal, "职务", username) ON zg.account TO organization_reader;
        GRANT SELECT ON zg.account_term TO organization_reader;
        INSERT INTO zg.account_term VALUES ('a','department_head','部长','engineering/core',NULL),
            ('a','department_officer','旧职','engineering/core',now()),
            ('a','department_officer','外部职务','other',NULL), ('b','student','学员',NULL,NULL);
    """)
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    app.include_router(router)
    app.include_router(mutations_router)
    app.include_router(camp_router)
    path = '/api/auth/organizations'
    request(app, 'GET', path, 401)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='admin')
    listing, _ = request(app, 'GET', path, 200)
    assert not listing['camp_source_available'] and listing['items'][0]['member_count'] == 2
    department = path + '/' + listing['items'][0]['organization_id']
    page, _ = request(app, 'GET', department, 200, query_string=b'limit=1')
    assert page['members']['items'][0]['grade'] is None
    assert page['members']['items'][0]['titles'] == ['部长'] and page['members']['next_offset'] == 1
    selected, _ = request(app, 'GET', department, 200, query_string=b'school=%E4%B9%99%E6%A0%A1')
    assert selected['members']['items'][0]['account_id'] == 'b' and selected['member_count'] == 2
    request(app, 'GET', path + '/camp:2026', 503)
    db.execute("""
        ALTER TYPE zg.personal ADD ATTRIBUTE grade text;
        UPDATE zg.account SET personal.grade = '2025级' WHERE account_id = 'a';
        UPDATE zg.account SET personal.grade = '' WHERE account_id = 'b';
        ALTER TABLE zg.account ADD COLUMN camp_periods integer[];
        GRANT SELECT (camp_periods) ON zg.account TO organization_reader;
        UPDATE zg.account SET camp_periods = '{2026,2026}' WHERE account_id IN ('a','c');
    """)
    current, _ = request(app, 'GET', department, 200)
    assert {row['account_id']: row['grade'] for row in current['members']['items']} == {'a': '2025级', 'b': None}
    listing, _ = request(app, 'GET', path, 200, query_string=b'camp_year=2026')
    assert listing['camp_source_available'] and listing['items'][0]['member_count'] == 2
    camp, _ = request(app, 'GET', path + '/camp:2026', 200)
    assert not camp['titles_available'] and [row['account_id'] for row in camp['members']['items']] == ['a','c']
    assert [row['grade'] for row in camp['members']['items']] == ['2025级', None]
    request(app, 'GET', path + '/camp:2025', 404)
    endpoint = '/api/auth/departments/department:engineering/core/members'
    os.environ['ADMIN_MEMBER_WRITE_DATABASE_URL'] = os.environ['DATABASE_URL']
    os.environ['ADMIN_MEMBER_WRITE_ENABLED'] = 'true'
    body = dict(expected_revision=page['revision'], changes=[
        dict(account_id='c', action='add', role='department_officer', title='干事'),
        dict(account_id='b', action='remove'),
    ])
    request(app, 'PATCH', endpoint, 403, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='super_admin')
    request(app, 'PATCH', endpoint, 403, body=body, origin=None)
    invalid = {**body, 'changes': [body['changes'][0], dict(account_id='a', action='remove')]}
    request(app, 'PATCH', endpoint, 409, body=invalid)
    assert db.execute("""SELECT ("职务").department FROM zg.account WHERE account_id='c'""").fetchone()[0] is None
    change, _ = request(app, 'PATCH', endpoint, 200, body=body)
    assert change['updated_account_ids'] == ['c', 'b'] and change['revision'] != body['expected_revision']
    request(app, 'PATCH', endpoint, 409, body=body)
    new_page, _ = request(app, 'GET', department, 200)
    assert new_page['revision'] == change['revision'] and new_page['members']['items'][1]['titles'] == ['干事']
    promote = dict(expected_revision=change['revision'], changes=[
        dict(account_id='c', action='set_role', role='department_head', title='部长')])
    request(app, 'PATCH', endpoint, 200, body=promote)
    assert db.execute("SELECT count(*) FROM zg.account_term WHERE account_id='c' AND ended_at IS NOT NULL").fetchone()[0] == 1


    assert camp['groups'] is None
    group_id = '145074fe-8801-4eec-9d40-372f9adf65b0'
    endpoint = '/api/auth/camps/2026/leader-changes'
    body = {'changes': [dict(group_id=group_id, expected_revision=1, leader_account_id='a')]}
    request(app, 'POST', endpoint, 503, body=body)
    migration = Path(__file__).resolve().parents[1] / 'migrations/shared/admin_camp_groups.sql'
    db.execute(migration.read_text())
    db.execute('GRANT SELECT ON zg.admin_camp_group, zg.admin_camp_group_member TO organization_reader')
    db.execute("""
        ALTER TYPE zg.personal ADD ATTRIBUTE training_status text;
        UPDATE zg.account SET personal.training_status = '训练中' WHERE account_id IN ('a','c');
        UPDATE zg.account SET personal.training_status = '退出培训', camp_periods = '{2026}' WHERE account_id = 'b';
        INSERT INTO zg.account VALUES ('d',ROW('丁','乙校',NULL,'正在培训'),ROW(NULL),'login-d','{2026}');
    """)
    group2 = '145074fe-8801-4eec-9d40-372f9adf65b1'
    db.execute("INSERT INTO zg.admin_camp_group (camp_year, group_id, name) VALUES (2026,%s,'第一组')", (group_id,))
    db.execute("INSERT INTO zg.admin_camp_group_member VALUES (2026,%s,'a'), (2026,%s,'b')", (group_id, group_id))
    db.execute("INSERT INTO zg.admin_camp_group (camp_year, group_id, name) VALUES (2026,%s,'第二组')", (group2,))
    db.execute("INSERT INTO zg.admin_camp_group_member VALUES (2026,%s,'d')", (group2,))
    candidates = '/api/auth/camps/2026/leader-candidates'
    first, _ = request(app, 'GET', candidates, 200, query_string=b'limit=1')
    assert first['next_offset'] == 1 and first['items'][0]['account_id'] == 'a'
    second, _ = request(app, 'GET', candidates, 200, query_string=b'offset=1&limit=1')
    assert second['next_offset'] is None and second['items'][0]['account_id'] == 'd'
    named, _ = request(app, 'GET', candidates, 200, query_string=b'q=LOGIN-D')
    assert [row['account_id'] for row in named['items']] == ['d']
    request(app, 'GET', candidates.replace('2026', '2025'), 404)
    request(app, 'POST', endpoint, 403, body=body, origin=None)
    request(app, 'POST', endpoint.replace('2026', '2025'), 404, body=body)
    request(app, 'POST', endpoint, 409, body={'changes': [{**body['changes'][0], 'leader_account_id': 'b'}]})
    request(app, 'POST', endpoint, 409, body={'changes': [{**body['changes'][0], 'leader_account_id': 'c'}]})
    invalid_batch = {'changes': [*body['changes'], dict(group_id=group2, expected_revision=1, leader_account_id='b')]}
    request(app, 'POST', endpoint, 409, body=invalid_batch)
    assert not db.execute('SELECT leader_account_id FROM zg.admin_camp_group WHERE group_id=%s',
                          (group_id,)).fetchone()[0]
    result, _ = request(app, 'POST', endpoint, 200, body=body)
    assert result['groups'][0]['leader_account_id'] == 'a' and result['groups'][0]['revision'] == 2
    request(app, 'POST', endpoint, 409, body=body)
    camp_after, _ = request(app, 'GET', path + '/camp:2026', 200)
    assert camp_after['groups'][0]['leader_username'] == 'login-a'
    leaders, _ = request(app, 'GET', path + '/camp:2026', 200, query_string=b'q=login-a&camp_role=leader')
    assert leaders['matched_count'] == 1 and leaders['school_count'] == 2
    assert leaders['members']['items'][0]['camp_role'] == 'leader'
    cleared, _ = request(app, 'POST', endpoint, 200, body={'changes': [dict(
        group_id=group_id, expected_revision=2, leader_account_id=None)]})
    assert cleared['groups'][0]['leader_account_id'] is None and cleared['groups'][0]['revision'] == 3


if __name__ == '__main__':
    run_isolated(scenario, learning_user='organization_reader')
    print('组织目录隔离 PostgreSQL 回归通过')
