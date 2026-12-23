"""通过隔离 PostgreSQL 验证认证和证书的 HTTP 查询。"""

import os

from fastapi import FastAPI
from postgres_fixture import ROOT, run_isolated
from psycopg.errors import ForeignKeyViolation
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.certification.router import router
from app.core.config import Settings


def scenario(owner):
    """验证筛选总数、分页、会话边界和证书投影。

    Args:
        owner: 隔离数据库的初始化连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE DOMAIN zg.epoch_ms AS bigint;
        CREATE TYPE zg.personal AS (name text, school text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal);
        CREATE TABLE zg.certification (certification_id text PRIMARY KEY, student_id text REFERENCES zg.account,
            level text NOT NULL, status text NOT NULL, submitted_at zg.epoch_ms,
            admin_at zg.epoch_ms, cert_url text);
        INSERT INTO zg.account VALUES ('a',ROW('学员甲','甲校')), ('b',ROW('学员乙','乙校'));
        INSERT INTO zg.certification VALUES
            ('one','a','初阶','submitted',100,NULL,NULL),
            ('two','a','中阶','minister_approved',200,NULL,NULL),
            ('three','a','高阶','passed',200,300,'legacy-reference'),
            ('four','b','初阶','processing',100,NULL,NULL),
            ('five','b','卓越','rejected',NULL,NULL,NULL);
        ALTER TABLE zg.certification ADD COLUMN minister_id text, ADD COLUMN minister_name text,
            ADD COLUMN minister_at zg.epoch_ms, ADD COLUMN admin_id text, ADD COLUMN admin_name text,
            ADD COLUMN reject_reason text, ADD COLUMN rejected_by text, ADD COLUMN rejected_at zg.epoch_ms;
        UPDATE zg.certification SET minister_id='m', minister_name='初审快照', minister_at=250,
            admin_id='reviewer', admin_name='终审快照' WHERE certification_id='three';
        UPDATE zg.certification SET reject_reason='材料不全', rejected_by='m', rejected_at=400
            WHERE certification_id='five';
        ALTER TABLE zg.account ADD COLUMN username text;
        UPDATE zg.account SET username='login-' || account_id;
        UPDATE zg.certification SET certification_id='camp/one' WHERE certification_id='one';
    """)
    os.environ['LEARNING_DATABASE_URL'] = os.environ['DATABASE_URL']
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    app.include_router(router)
    path = '/api/auth/certification'
    request(app, 'GET', path + '/applications', 401)
    request(app, 'GET', path + '/applications/three', 401)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='admin')
    listing, headers = request(app, 'GET', path + '/applications', 200, query_string=b'limit=1')
    assert listing['total'] == 5 and listing['next_offset'] == 1
    assert listing['items'][0]['application_id'] == 'three'
    assert listing['items'][0]['reviewer_name'] == '终审快照'
    search, _ = request(app, 'GET', path + '/applications', 200, query_string=b'q=LOGIN-B')
    assert search['total'] == 2 and search['pending_total'] == 3
    assert search['items'][0]['username'] == 'login-b'
    assert headers[b'cache-control'] == b'no-store'
    second, _ = request(app, 'GET', path + '/applications', 200, query_string=b'limit=1&offset=1')
    assert second['items'][0]['application_id'] == 'two'
    selected, _ = request(app, 'GET', path + '/applications', 200, query_string=b'stage=admin_review&status=processing')
    assert selected['total'] == 1 and selected['items'][0]['account_id'] == 'b'
    empty, _ = request(app, 'GET', path + '/applications', 200, query_string=b'stage=admin_review&status=passed')
    assert empty == {'items': [], 'next_offset': None, 'total': 0, 'pending_total': 3}
    last, _ = request(app, 'GET', path + '/applications', 200, query_string=b'offset=20')
    assert last == {'items': [], 'next_offset': None, 'total': 5, 'pending_total': 3}
    request(app, 'GET', path + '/applications', 422, query_string=b'limit=101')
    request(app, 'GET', path + '/certificates', 422, query_string=b'status=submitted')
    certs, _ = request(app, 'GET', path + '/certificates', 200, query_string=b'account_id=a')
    assert certs == {'items': [{'certificate_id': 'three', 'account_id': 'a', 'name': '学员甲',
                                'school': '甲校', 'level': '高阶', 'status': 'passed',
                                'approved_at_ms': 300}], 'next_offset': None}
    other, _ = request(app, 'GET', path + '/certificates', 200, query_string=b'account_id=b')
    assert other['items'] == []
    detail, _ = request(app, 'GET', path + '/applications/three', 200)
    assert detail['department_review'] == {'reviewer_id': 'm', 'reviewer_name': '初审快照', 'at_ms': 250}
    assert detail['admin_review'] == {'reviewer_id': 'reviewer', 'reviewer_name': '终审快照', 'at_ms': 300}
    assert detail['material_status'] == 'association_unavailable' and detail['material_refs'] is None
    assert detail['final_review_audit'] is None
    assert detail['rejection'] is None
    rejected, _ = request(app, 'GET', path + '/applications/five', 200)
    assert rejected['rejection'] == {'reason': '材料不全', 'operator_id': 'm', 'at_ms': 400}
    assert rejected['admin_review'] is None and rejected['department_review'] is None
    pending, _ = request(app, 'GET', path + '/applications/camp/one', 200)
    assert pending['application_id'] == 'camp/one' and pending['stage'] == 'department_review'
    request(app, 'GET', path + '/applications/unknown', 404)

    owner.execute("""
        CREATE TABLE zg.submission (submission_id text PRIMARY KEY, student_account_id text NOT NULL,
            course_id text NOT NULL, UNIQUE (submission_id, student_account_id, course_id));
        INSERT INTO zg.submission VALUES ('s1','a','c1'), ('s2','a','c2'), ('other','b','c1');
    """)
    owner.execute((ROOT / 'migrations/shared/admin_certification_materials.sql').read_text(encoding='utf-8'))
    for invalid in (('three', 'a', 'c1', 'other'), ('three', 'a', 'c2', 's1'), ('three', 'b', 'c1', 'other')):
        try:
            owner.execute('INSERT INTO zg.certification_application_material VALUES (%s,%s,%s,%s)', invalid)
        except ForeignKeyViolation:
            continue
        raise AssertionError('不应接纳跨学员或错误课程素材')
    owner.execute("INSERT INTO zg.certification_application_material VALUES ('three','a','c2','s2'), ('three','a','c1','s1')")
    linked, _ = request(app, 'GET', path + '/applications/three', 200)
    assert linked['material_status'] == 'linked'
    assert linked['material_refs'] == [
        {'course_id': 'c1', 'submission_id': 's1'}, {'course_id': 'c2', 'submission_id': 's2'},
    ]
    unlinked, _ = request(app, 'GET', path + '/applications/two', 200)
    assert unlinked['material_status'] == 'association_unavailable' and unlinked['material_refs'] is None



if __name__ == '__main__':
    run_isolated(scenario)
    print('认证查询隔离 PostgreSQL 回归通过')
