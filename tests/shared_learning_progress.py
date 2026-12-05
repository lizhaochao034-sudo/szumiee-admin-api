"""Regression for the administrator read-only progress API."""
from contextlib import contextmanager
from unittest.mock import patch

from sqlalchemy import text

from postgres_fixture import run_isolated
from shared_course_create import request

BASE = '/api/auth/learning/progress/students'
SCHEMA = """
CREATE ROLE progress_reader LOGIN;
CREATE SCHEMA zg;
CREATE TYPE zg.personal AS (training_status text, school text, grade text, avatar text, engineer_level text);
CREATE TABLE zg.account (account_id text PRIMARY KEY, username text, name text, roles text[], route_id text, personal zg.personal);
CREATE TABLE zg.member_identity (account_id text PRIMARY KEY, school text, engineer_level text, department text);
CREATE TABLE zg.route (route_id text PRIMARY KEY, name text);
CREATE TABLE zg.learning_route_release (route_id text PRIMARY KEY);
CREATE TABLE zg.route_course (route_id text, period text, stage_id text, course_id text, stage_pos int, pos int);
CREATE TABLE zg.route_stage (route_id text, period text, stage_id text, level text);
CREATE TABLE zg.course (course_id text PRIMARY KEY, name text);
CREATE TABLE zg.enrollment_data (account_id text, course_id text, completed bool, started_at timestamptz, finished_at timestamptz);
CREATE TABLE zg.current_tutors (student_account_id text, course_id text, tutor_account_id text);
CREATE TABLE zg.chapter (course_id text, chapter_id text, name text, pos int);
CREATE TABLE zg.chapter_access (account_id text, course_id text, chapter_id text, accessible bool);
CREATE TABLE zg.task (course_id text, chapter_id text, task_id text, name text, requirement text, counts_toward_progress bool, pos int);
CREATE TABLE zg.task_progress (account_id text, course_id text, chapter_id text, task_id text, done bool, updated_at timestamptz);
CREATE TABLE zg.badge (badge_id text PRIMARY KEY, name text, image_url text, intro text);
CREATE TABLE zg.badge_award (badge_award_id text, badge_id text, owner_id text, awarded_at bigint);
INSERT INTO zg.route VALUES ('a','路线甲'),('b','路线乙');
INSERT INTO zg.learning_route_release VALUES ('b');
INSERT INTO zg.account VALUES
  ('a','alpha','学员甲',ARRAY['student'],'a',ROW('训练中','档案学校','2026级',NULL,NULL)),
  ('b','beta','学员乙',ARRAY['student'],'b',NULL),
  ('t','teacher','助教甲',ARRAY['teacher'],NULL,NULL);
INSERT INTO zg.member_identity VALUES ('a','成员学校','初阶','组织部');
INSERT INTO zg.course VALUES ('a','课程甲'),('b','课程乙');
INSERT INTO zg.route_stage VALUES ('a','2026','stage','初阶');
INSERT INTO zg.route_course VALUES ('a','2026','stage','a',0,0);
INSERT INTO zg.enrollment_data VALUES ('a','a',false,'2026-01-01T00:00:00Z',NULL),('b','b',false,NULL,NULL);
INSERT INTO zg.current_tutors VALUES ('a','a','t');
INSERT INTO zg.chapter VALUES ('a','1','第一章',1),('a','2','第二章',2),('b','1','另一章',1);
INSERT INTO zg.chapter_access VALUES ('a','a','1',true),('a','a','2',false);
INSERT INTO zg.task VALUES ('a','1','1','必修','required',true,1),('a','1','2','不计数','required',false,2),
  ('a','2','3','选修','optional',true,1);
INSERT INTO zg.task_progress VALUES ('a','a','1','1',true,'2026-01-03T00:00:00Z'),
  ('a','a','1','2',true,'2026-01-02T00:00:00Z');
INSERT INTO zg.badge VALUES ('badge','学习徽章','https://example.invalid/badge.svg','徽章介绍');
INSERT INTO zg.badge_award VALUES ('award','badge','a',1767398400000);
GRANT USAGE ON SCHEMA zg TO progress_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader;
"""


def run(db):
    from app.auth.dependencies import current_admin
    from app.auth.schemas import Identity
    from app.learning import progress
    from app.learning.dependencies import learning_connection
    from app.main import app

    db.execute(SCHEMA)
    request(app, 'GET', BASE, 401)
    request(app, 'GET', BASE + '/a', 401)
    app.dependency_overrides[current_admin] = lambda: Identity(id='fake', name='Fake', role='student')
    try:
        request(app, 'GET', BASE, 403)
        request(app, 'GET', BASE + '/a', 403)
        app.dependency_overrides[current_admin] = lambda: Identity(id='fake', name='Fake', role='admin')
        capabilities, _ = request(app, 'GET', '/api/auth/learning/capabilities', 200)
        assert capabilities['can_write_routes'] is False

        @contextmanager
        def verify_transaction(*args):
            with learning_connection(*args) as conn:
                assert conn.scalar(text('SHOW transaction_read_only')) == 'on'
                assert conn.scalar(text('SHOW transaction_isolation')) == 'repeatable read'
                yield conn

        with patch.object(progress, 'learning_connection', verify_transaction):
            page, _ = request(app, 'GET', BASE, 200, query_string=b'limit=1')
            assert page['next_offset'] == 1 and [row['id'] for row in page['items']] == ['a']
            assert page['items'][0]['percent'] == 50 and 'courses' not in page['items'][0]
            page, _ = request(app, 'GET', BASE, 200, query_string=b'offset=1&limit=1')
            assert page['next_offset'] is None and page['items'][0]['id'] == 'b'
            for query in (b'q=%20ALPHA%20', b'q=%E5%AD%A6%E5%91%98%E7%94%B2', b'route_id=a'):
                page, _ = request(app, 'GET', BASE, 200, query_string=query)
                assert [row['id'] for row in page['items']] == ['a']
            page, _ = request(app, 'GET', BASE, 200, query_string=b'q=%25')
            assert page == {'items': [], 'next_offset': None}
            for query in (b'limit=101', b'offset=-1', b'q=%00'):
                request(app, 'GET', BASE, 422, query_string=query)
            request(app, 'GET', BASE + '/missing', 404)
            request(app, 'GET', BASE + '/t', 404)
            first, _ = request(app, 'GET', BASE + '/a', 200)
            assert first['school'] == '成员学校' and first['training'] == 'active'
            assert first['routeId'] == 'a' and first['routePublished'] is False
            assert first['tutor'] == '助教甲' and first['stage'] == '初阶'
            course, = first['courses']
            assert course['version'] is None and course['state'] == 'learning'
            assert course['total'] == {'done': 1, 'count': 2} and course['percent'] == 50
            assert course['required'] == {'done': 1, 'count': 1} and course['requiredPercent'] == 100
            assert [item['accessible'] for item in course['chapters']] == [True, False]
            assert course['chapters'][1]['tasks'][0]['done'] is None
            times = [event['at'] for event in first['events']]
            assert len(times) == 3 and times == sorted(times, reverse=True)
            assert first['badges'][0]['imageUrl'] == 'https://example.invalid/badge.svg'
            assert first['badges'][0]['earnedAt'] == '2026-01-03T00:00:00Z'
            second, _ = request(app, 'GET', BASE + '/b', 200)
            assert second['routePublished'] is True and second['percent'] is None
            assert [row['id'] for row in second['courses']] == ['b']
            assert second['courses'][0]['chapters'][0]['accessible'] is None
            assert second['badges'] == second['events'] == []
    finally:
        app.dependency_overrides.clear()
    print('学习情况只读接口回归通过。')


if __name__ == '__main__':
    run_isolated(run, learning_user='progress_reader')
