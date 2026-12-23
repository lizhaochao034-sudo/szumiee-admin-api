"""隔离验证课程版本汇总和旧库降级语义。"""
import os
from pathlib import Path

from fastapi import FastAPI
from psycopg.errors import ForeignKeyViolation
from postgres_fixture import run_isolated
from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.learning.summary.router import router


VERSION = '21a6080e-502b-43e6-9cf2-42b46edc7912'


def scenario(db):
    """验证历史报名、正式绑定、零完成及组合筛选。"""
    db.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (school text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal, route_id text);
        CREATE TABLE zg.course (course_id text PRIMARY KEY, name text);
        CREATE TABLE zg.enrollment_data (account_id text, course_id text, completed boolean,
                                          PRIMARY KEY(account_id, course_id));
        INSERT INTO zg.account VALUES ('a', ROW('甲校'), 'r'), ('b', ROW('甲校'), 'r'),
            ('c', ROW('甲校'), 'r'), ('d', ROW('乙校'), 'x');
        INSERT INTO zg.course VALUES ('c1', '实时名'), ('c2', '其他课');
        INSERT INTO zg.enrollment_data VALUES ('a','c1',true), ('b','c1',true),
            ('c','c1',false), ('d','c2',false);
    """)
    os.environ['LEARNING_DATABASE_URL'] = os.environ['DATABASE_URL']
    app = FastAPI()
    app.state.settings = Settings(auth_mode='local')
    app.include_router(router)
    endpoint = '/api/auth/learning/progress/course-summary'
    request(app, 'GET', endpoint, 401)
    app.dependency_overrides[current_admin] = lambda: Identity(id='test', name='测试', role='admin')
    legacy, _ = request(app, 'GET', endpoint, 200, query_string=b'limit=1')
    assert legacy['unavailable'] == ['camp_periods', 'enrollment_version']
    assert legacy['items'][0]['completion_percent'] == 67 and legacy['next_offset'] == 1
    unavailable, _ = request(app, 'GET', endpoint, 200, query_string=b'camp_year=2026')
    assert unavailable['items'] == []
    for filename in ['admin_course_versions.sql', 'admin_enrollment_version.sql']:
        db.execute((Path(__file__).resolve().parents[1] / 'migrations/shared' / filename).read_text())
    db.execute("ALTER TABLE zg.account ADD COLUMN camp_periods integer[]; "
               "UPDATE zg.account SET camp_periods = '{2026,2026}' WHERE account_id IN ('a','b','c')")
    db.execute("INSERT INTO zg.admin_course_version (course_id, name, version_id, version_number, "
               "draft_revision, snapshot, published_by) VALUES ('c1','发布名',%s,1,repeat('a',64),'{}','admin')",
               (VERSION,))
    assert db.execute("SELECT count(*) FROM zg.enrollment_data WHERE admin_course_version_id IS NULL").fetchone() == (4,)
    try:
        db.execute("UPDATE zg.enrollment_data SET admin_course_version_id=%s WHERE course_id='c2'", (VERSION,))
    except ForeignKeyViolation as error:
        assert error.diag.constraint_name == 'enrollment_admin_course_version_fk'
    else:
        raise AssertionError('报名记录不能绑定其他课程的发布版本')
    db.execute("UPDATE zg.enrollment_data SET admin_course_version_id=%s WHERE account_id IN ('a','b','c')",
               (VERSION,))
    versioned, _ = request(app, 'GET', endpoint, 200, query_string=(
        f'version_id={VERSION}&camp_year=2026&route_id=r&school=%E7%94%B2%E6%A0%A1'.encode()))
    assert versioned['unavailable'] == [] and versioned['next_offset'] is None
    assert versioned['items'] == [dict(course_id='c1', name='发布名', version_number=1, version_id=VERSION,
                                       enrolled=3, completed=2, completion_percent=67)]
    other, _ = request(app, 'GET', endpoint, 200, query_string=b'route_id=x')
    assert other['items'][0]['version_id'] is None and other['items'][0]['completion_percent'] == 0
    request(app, 'GET', endpoint, 422, query_string=b'version_id=invalid')


if __name__ == '__main__':
    run_isolated(scenario)
    print('课程汇总隔离 PostgreSQL 回归通过')
