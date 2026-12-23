"""在临时数据库验证助教任期与现行课程统计。"""

from postgres_fixture import run_isolated
from sqlalchemy import create_engine
import os

from fastapi import FastAPI
from shared_course_create import request
from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.teaching_assistants.router import router

from app.teaching_assistants.repository import page


def scenario(owner):
    """检验任期分页、搜索以及已结束任期不会显示为当前分工。"""
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (school text);
        CREATE TABLE zg.account (account_id text, name text, username text, personal zg.personal);
        CREATE TABLE zg.account_term (term_id text, account_id text, kind text, title text,
                                     started_at timestamptz, ended_at timestamptz);
        CREATE TABLE zg.teaching_assignment (term_id text, course_id text, ended_at timestamptz);
        INSERT INTO zg.account VALUES ('a','王同学','user-a',ROW('甲校'));
        INSERT INTO zg.account_term VALUES ('active','a','ta','助教',now(),NULL),
            ('ended','a','ta','助教',now()-interval '2 days',now()), ('lecturer','a','lecturer','讲师',now(),NULL);
        INSERT INTO zg.teaching_assignment VALUES ('active','course-a',NULL), ('ended','course-b',NULL);
    """)
    url = os.environ["DATABASE_URL"].replace("postgresql://", "postgresql+psycopg://", 1)
    engine = create_engine(url)
    try:
        with engine.connect() as db:
            query = {"q": "王", "state": "all", "account_id": None, "assistant_id": None, "course_id": None}
            rows, counts = page(db, query, 1, 0)
            assert counts == {"active": 1, "ended": 1}
            assert [row["active_course_ids"] for row in rows] == [["course-a"], []]
            rows, counts = page(db, {**query, "course_id": "course-b"}, 5, 0)
            assert rows == [] and counts == {"active": 0, "ended": 0}
        _verify_current_assignments(owner, url)
    finally:
        engine.dispose()


def _verify_current_assignments(owner, url):
    owner.execute("""
        CREATE TABLE zg.admin_assistant_scope_revision (
            term_id text, revision bigint, route_ids text[], grades text[], classroom_ids text[]);
        CREATE TABLE zg.course (course_id text PRIMARY KEY, name text, status text);
        CREATE TABLE zg.route (route_id text PRIMARY KEY, name text, status text);
        CREATE TABLE zg.route_course (course_id text, route_id text, pos integer);
        CREATE TABLE zg.classroom (classroom_id text PRIMARY KEY, name text);
        INSERT INTO zg.course VALUES ('course-a','课程A','active'), ('course-b','课程B','active');
        INSERT INTO zg.route VALUES ('route-a','路线一','active');
        INSERT INTO zg.route_course VALUES ('course-a','route-a',0);
        INSERT INTO zg.classroom VALUES ('room','一号教室'), ('other','二号教室');
        INSERT INTO zg.account VALUES ('b','待分配','user-b',ROW('乙校')), ('c','历史分配','user-c',ROW('甲校'));
        INSERT INTO zg.account_term VALUES ('camp','a','ta','训练营助教',now(),NULL),
            ('extra','a','ta','助教',now(),NULL), ('pending','b','ta','协会助教',now(),NULL),
            ('cleared','c','ta','助教',now(),NULL);
        INSERT INTO zg.teaching_assignment VALUES ('extra','course-a',NULL);
        INSERT INTO zg.admin_assistant_scope_revision VALUES ('camp',1,'{}','{}','{room}'),
            ('ended',1,'{}','{}','{room}'), ('cleared',1,'{}','{}','{room}'), ('cleared',2,'{}','{}','{}'),
            ('pending',1,'{}','{2024级}','{}');
    """)
    app = FastAPI()
    app.state.settings = Settings(_env_file=None, learning_database_url=url)
    app.include_router(router)
    app.dependency_overrides[current_admin] = lambda: Identity(id='admin', name='测试', role='admin')
    endpoint = '/api/auth/teaching-assistants'
    association, _ = request(app, 'GET', endpoint, 200, query_string=b'assignment_type=association')
    assert association['statistics'] == {'total': 3, 'association': 2, 'camp': 1, 'schools': ['乙校', '甲校']}
    assert {row['assistant_id'] for row in association['items']} == {'active', 'extra', 'pending'}
    camp, _ = request(app, 'GET', endpoint, 200, query_string=b'assignment_type=camp')
    assert [row['assistant_id'] for row in camp['items']] == ['camp']
    filtered, _ = request(app, 'GET', endpoint, 200, query_string=b'classroom_id=room&limit=1')
    assert [row['assistant_id'] for row in filtered['items']] == ['camp']
    assert filtered['counts'] == {'active': 1, 'ended': 0} and filtered['next_offset'] is None
    past, _ = request(app, 'GET', endpoint, 200, query_string=b'classroom_id=room&state=ended')
    assert past['items'] == []
    empty, _ = request(app, 'GET', endpoint, 200, query_string=b'classroom_id=other')
    assert empty['items'] == [] and empty['counts']['active'] == 0
    appointment, _ = request(app, 'GET', endpoint, 200, query_string=b'type=association')
    assert [row['assistant_id'] for row in appointment['items']] == ['pending']
    grade, _ = request(app, 'GET', endpoint, 200, query_string=b'grade=2024%E7%BA%A7')
    assert [row['assistant_id'] for row in grade['items']] == ['pending']
    association_grade, _ = request(app, 'GET', endpoint, 200,
                                   query_string=b'assignment_type=association&grade=2024%E7%BA%A7')
    assert [row['assistant_id'] for row in association_grade['items']] == ['pending']
    no_grade, _ = request(app, 'GET', endpoint, 200, query_string=b'grade=2025%E7%BA%A7')
    assert no_grade['items'] == [] and no_grade['counts']['active'] == 0
    owner.execute('DROP TABLE zg.admin_assistant_scope_revision')
    missing, _ = request(app, 'GET', endpoint, 200)
    assert missing['statistics']['camp'] is None
    request(app, 'GET', endpoint, 503, query_string=b'assignment_type=camp')
    request(app, 'GET', endpoint, 503, query_string=b'classroom_id=room')
    request(app, 'GET', endpoint, 503, query_string=b'grade=2024%E7%BA%A7')


if __name__ == "__main__":
    run_isolated(scenario)
    print("助教目录隔离 PostgreSQL 回归通过")
