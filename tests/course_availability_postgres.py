"""通过临时 PostgreSQL 验证图 3-3 课程停用与恢复。"""

import os

from fastapi import FastAPI
from postgres_fixture import ROOT, run_isolated
from shared_course_create import SCHEMA, request
from shared_route_distribution import ACCOUNTS, GRANTS, WRITABLE_ROUTE
from shared_route_draft import PERIOD, ROUTES, ROUTE_SCHEMA

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.learning import capability_router
from app.learning.route import distribution
from app.learning.route import router as routes
from app.learning.course import router as courses
from app.learning.version import router as course_versions
from app.learning.permissions import course_write_settings

COURSES = '/api/auth/learning/courses'
COURSE = COURSES + '/camp/a'
STAMP = '2026-12-01T00:00:00Z'


def scenario(db):
    """经过公开接口校验回读、发布保护、配置和恢复语义。"""
    db.execute(SCHEMA)
    db.execute("""
        ALTER TABLE zg.course ADD CHECK (status IN ('active', 'draft', 'special'));
        INSERT INTO zg.course VALUES ('camp/a', '已有草稿', NULL, '初阶', 'draft', 'mapped', now(), '2026-12-01T00:00:00Z'),
            ('legacy', '自定义状态', NULL, '初阶', 'special', 'mapped', now(), '2026-12-01T00:00:00Z');
    """)
    os.environ['LEARNING_COURSE_VERSION_WRITE_ENABLED'] = 'true'
    os.environ['LEARNING_COURSE_VERSION_WRITE_DATABASE_URL'] = os.environ['LEARNING_DATABASE_URL']
    app = FastAPI()
    app.state.settings = Settings()
    for router in (capability_router.router, course_versions.router, courses.router, distribution.router, routes.router):
        app.include_router(router)
    role = 'super_admin'
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role=role)
    body = {'disabled': True, 'expected_updated_at': STAMP}
    availability = COURSE + '/availability'
    capability = '/api/auth/learning/capabilities'
    request(app, 'PATCH', availability, 503, body=body)
    assert not request(app, 'GET', capability, 200)[0].get('can_manage_course_availability')
    for name in ('admin_course_versions.sql', 'admin_course_availability.sql', 'admin_course_availability.sql'):
        db.execute((ROOT / 'migrations/shared' / name).read_text(encoding='utf-8'))
    assert not request(app, 'GET', capability, 200)[0].get('can_manage_course_availability')
    db.execute('GRANT SELECT, INSERT ON zg.admin_course_version TO course_writer')
    db.execute('GRANT SELECT (admin_availability_disabled, admin_availability_changed_at), '
               'UPDATE (admin_availability_disabled, admin_availability_changed_at) ON zg.course TO course_writer')
    assert request(app, 'GET', capability, 200)[0]['can_manage_course_availability']
    role = 'admin'
    assert not request(app, 'GET', capability, 200)[0].get('can_manage_course_availability')
    request(app, 'PATCH', availability, 403, body=body)
    role = 'super_admin'
    request(app, 'PATCH', availability, 403, body=body, origin=None)
    for invalid in ({'disabled': 'false'}, {'expected_updated_at': 123}, {'expected_updated_at': '2026-12-01T00:00:00'}):
        request(app, 'PATCH', availability, 422, body=body | invalid)
    request(app, 'PATCH', COURSES + '/missing/availability', 404, body=body)
    original = request(app, 'GET', COURSE, 200)[0]
    stopped = request(app, 'PATCH', availability, 200, body=body)[0]
    assert stopped['course_id'] == 'camp/a' and stopped['status'] == 'disabled' and stopped['updated_at'] != STAMP
    request(app, 'PATCH', availability, 409, body=body)
    assert request(app, 'PATCH', availability, 200, body=body | {'expected_updated_at': stopped['updated_at']})[0] == stopped
    assert request(app, 'GET', COURSE, 200)[0] == original | {'status': 'disabled', 'updated_at': stopped['updated_at']}
    catalog = request(app, 'GET', COURSES, 200)[0]
    assert catalog['items'][0]['status'] == 'disabled' and catalog['items'][0]['updated_at'] == stopped['updated_at']
    request(app, 'POST', COURSE + '/versions', 409, body={'expected_revision': original['draft_revision']})
    restored = request(app, 'PATCH', availability, 200, body={'disabled': False,
                        'expected_updated_at': stopped['updated_at']})[0]
    assert restored['status'] == 'draft' and restored['updated_at'] != stopped['updated_at']
    assert request(app, 'GET', COURSE, 200)[0] == original | {'updated_at': restored['updated_at']}
    legacy = COURSES + '/legacy/availability'
    stopped = request(app, 'PATCH', legacy, 200, body=body)[0]
    restored = request(app, 'PATCH', legacy, 200, body={'disabled': False,
                        'expected_updated_at': stopped['updated_at']})[0]
    assert restored['status'] == 'special'
    verifyRouteGuards(db, app)


def verifyRouteGuards(db, app):
    """确认历史发布和原草稿保持、停用课程不能新增或改绑。"""
    db.execute(ROUTE_SCHEMA)
    db.execute(ACCOUNTS + WRITABLE_ROUTE)
    db.execute("""
        CREATE TABLE zg.learning_student_identity (student_id text, service_account_id text);
        CREATE TABLE zg.learning_route_release (route_id text PRIMARY KEY, snapshot jsonb,
            published_at timestamptz DEFAULT now(), published_updated_at timestamptz);
    """)
    db.execute(GRANTS)
    db.execute((ROOT / 'migrations/shared/admin_route_course_version.sql').read_text(encoding='utf-8'))
    db.execute('GRANT UPDATE (status, updated_at) ON zg.course TO course_writer')
    os.environ['LEARNING_COURSE_CREATOR_MAP'] = '{"test":"mapped"}'
    os.environ['LEARNING_ROUTE_WRITE_ENABLED'] = 'true'
    course_write_settings.cache_clear()
    app.state.settings = type(app.state.settings)()
    course = COURSES + '/a'
    initial = request(app, 'GET', course, 200)[0]
    ver = request(app, 'POST', course + '/versions', 201,
                  body={'expected_revision': initial['draft_revision']})[0]['version_id']
    version_path = course + '/versions/' + ver
    old_version = request(app, 'GET', version_path, 200)[0]
    body = {'name': '路线', 'description': '', 'period': PERIOD, 'stages': [{'level': '初阶',
            'courses': [{'course_id': 'a', 'course_version_id': ver}]}]}
    draft = request(app, 'POST', ROUTES, 201, body=body)[0]
    route = ROUTES + '/' + draft['route_id']
    roster = request(app, 'GET', route + '/recipients', 200)[0]
    publish = {'expected_updated_at': draft['updated_at'], 'expected_revision': roster['revision']}
    request(app, 'POST', route + '/publish', 200, body=publish)
    old_release = request(app, 'GET', route + '/release', 200)[0]
    assert old_release['snapshot']['stages'][0]['courses'][0]['course_version_id'] == ver
    stopped = request(app, 'PATCH', course + '/availability', 200,
                      body={'disabled': True, 'expected_updated_at': initial['updated_at']})[0]
    assert request(app, 'GET', route, 200)[0] == draft
    assert request(app, 'GET', route + '/release', 200)[0] == old_release
    assert request(app, 'GET', version_path, 200)[0] == old_version
    request(app, 'POST', route + '/publish', 409, body=publish)
    request(app, 'POST', ROUTES, 422, body=body)
    draft_body = body | {'name': '改名', 'expected_updated_at': draft['updated_at']}
    changed_pin = draft_body | {'stages': [{'level': '初阶', 'courses': [{'course_id': 'a',
                   'course_version_id': 'd8eef293-72e4-4efa-8ba7-cb2a147c0dde'}]}]}
    result = request(app, 'PUT', route + '/draft', 422, body=changed_pin)[0]
    assert result['detail'] == '停用课程只可保留原有固定版本'
    moved = draft_body | {'stages': [body['stages'][0] | {'level': '中阶'}]}
    request(app, 'PUT', route + '/draft', 422, body=moved)
    saved = request(app, 'PUT', route + '/draft', 200, body=draft_body)[0]
    assert saved['stages'][0]['courses'][0]['course_version_id'] == ver
    assert request(app, 'GET', route + '/release', 200)[0] == old_release
    restored = request(app, 'PATCH', course + '/availability', 200,
                       body={'disabled': False, 'expected_updated_at': stopped['updated_at']})[0]
    assert restored['status'] == 'active'
    request(app, 'POST', route + '/publish', 200, body=publish | {'expected_updated_at': saved['updated_at']})



if __name__ == '__main__':
    run_isolated(scenario)
    print('课程停用与恢复隔离 PostgreSQL 回归通过')
