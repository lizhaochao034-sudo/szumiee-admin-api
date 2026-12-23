"""管理员只读进度接口的回归夹具。"""
import json
from contextlib import contextmanager
from unittest.mock import patch

from sqlalchemy import text

from postgres_fixture import ROOT, run_isolated
from shared_course_create import request

BASE = '/api/auth/learning/progress/students'
SCHEMA = """
CREATE ROLE progress_reader LOGIN;
CREATE SCHEMA zg;
CREATE TYPE zg.personal AS (training_status text, school text, grade text, avatar text, engineer_level text);
CREATE TABLE zg.account (account_id text PRIMARY KEY, username text, name text, roles text[], route_id text, personal zg.personal);
CREATE TABLE zg.member_identity (account_id text PRIMARY KEY, school text, engineer_level text, department text);
CREATE TABLE zg.account_term (account_id text, kind text, ended_at timestamptz);
CREATE TABLE zg.route (route_id text PRIMARY KEY, name text);
CREATE TABLE zg.learning_route_release (route_id text PRIMARY KEY, snapshot jsonb);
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
INSERT INTO zg.learning_route_release VALUES
  ('b', '{"stages":[{"name":"初阶","courses":[{"course_id":"b","name":"课程乙"}]}]}');
INSERT INTO zg.account VALUES
  ('a','alpha','学员甲',ARRAY['student'],'a',ROW('训练中','档案学校','2026级',NULL,NULL)),
  ('b','beta','学员乙',ARRAY['mgmt'],'b',NULL),
  ('t','teacher','助教甲',ARRAY['teacher'],NULL,NULL),
  ('z','zz_no_enrollment','无选课成员',ARRAY['mgmt'],'b',NULL);
INSERT INTO zg.account_term VALUES
  ('a','student',NULL),('b','student',NULL),('t','ta',NULL),('z','student',NULL);
ALTER TABLE zg.account ADD COLUMN camp_periods int[];
CREATE TABLE zg.admin_camp_group (leader_account_id text);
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
    from app.learning.progress import router as progress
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
            assert page['next_offset'] == 2 and page['items'][0]['id'] == 'b'
            page, _ = request(app, 'GET', BASE, 200, query_string=b'offset=2&limit=1')
            assert page['next_offset'] == 3 and page['items'][0]['id'] == 't'
            page, _ = request(app, 'GET', BASE, 200, query_string=b'offset=3&limit=1')
            assert page['next_offset'] is None and page['items'][0]['id'] == 'z'
            for query in (b'q=%20ALPHA%20', b'q=%E5%AD%A6%E5%91%98%E7%94%B2', b'route_id=a'):
                page, _ = request(app, 'GET', BASE, 200, query_string=query)
                assert [row['id'] for row in page['items']] == ['a']
            page, _ = request(app, 'GET', BASE, 200, query_string=b'q=%25')
            assert page == {'items': [], 'next_offset': None}
            for query in (b'limit=101', b'offset=-1', b'q=%00'):
                request(app, 'GET', BASE, 422, query_string=query)
            request(app, 'GET', BASE + '/missing', 404)
            member_page, _ = request(app, 'GET', BASE, 200, query_string=b'limit=100')
            assert {row['id'] for row in member_page['items']} == {'a', 'b', 't', 'z'}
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
            assert second['routePublished'] is True and second['percent'] == 0
            assert second['stage'] == '初阶' and second['currentCourse'] == '课程乙' and second['percent'] == 0
            assert [row['id'] for row in second['courses']] == ['b']
            assert second['courses'][0]['state'] == 'not-started' and second['courses'][0]['percent'] == 0
            assert second['courses'][0]['chapters'][0]['accessible'] is None
            unstarted, _ = request(app, 'GET', BASE + '/z', 200)
            assert unstarted['stage'] == '初阶' and unstarted['currentCourse'] == '课程乙'
            assert unstarted['percent'] == 0
            assert unstarted['courses'][0]['state'] == 'not-started'
            assert second['badges'] == second['events'] == []
            for migration in ('admin_course_versions.sql', 'admin_enrollment_version.sql'):
                db.execute((ROOT / 'migrations/shared' / migration).read_text())
            version_id = '00000000-0000-4000-8000-000000000001'
            db.execute("""
                INSERT INTO zg.admin_course_version
                    (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
                VALUES ('a', %s, 1, repeat('a', 64), '课程甲旧版',
                    '{"chapters":[{"chapter_id":"1","name":"旧版第一章","tasks":[
                        {"task_id":"1","name":"历史任务","requirement":"required","counts_toward_progress":true}
                    ]}]}', 'admin')
            """, (version_id,))
            db.execute('GRANT SELECT ON zg.admin_course_version TO progress_reader')
            db.execute("UPDATE zg.enrollment_data SET admin_course_version_id = %s WHERE account_id = 'a'",
                       (version_id,))
            versioned, _ = request(app, 'GET', BASE + '/a', 200)
            fixed, = versioned['courses']
            assert (fixed['version'], fixed['versionId'], fixed['name']) == (1, version_id, '课程甲旧版')
            chapter, = fixed['chapters']
            assert chapter['name'] == '旧版第一章' and chapter['tasks'][0]['name'] == '历史任务'
            assert fixed['total'] == {'done': 1, 'count': 1}
            legacy, _ = request(app, 'GET', BASE + '/b', 200)
            assert legacy['courses'][0]['versionId'] is None and legacy['courses'][0]['chapters']
            snapshot = {'name': '已发布路线', 'stages': [{'name': '初阶', 'courses': [
                {'course_id': 'a', 'name': '历史名称', 'course_version_id': version_id},
            ]}]}
            db.execute("INSERT INTO zg.learning_route_release VALUES ('a', CAST(%s AS jsonb))",
                       (json.dumps(snapshot),))
            stats = '/api/auth/learning/progress/released-course-stats'
            released, _ = request(app, 'GET', stats, 200, query_string=b'route_id=a')
            row, = released['courses']
            assert released['learning'] == 0 and row['name'] == '历史名称'
            assert (row['expected'], row['completed'], row['completion_percent']) == (1, 1, 100)
            next_version = '00000000-0000-4000-8000-000000000002'
            db.execute("""
                INSERT INTO zg.admin_course_version
                    (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
                SELECT course_id, %s, 2, repeat('b', 64), name,
                    jsonb_insert(snapshot, '{chapters,0,tasks,1}',
                        '{"task_id":"unstarted","counts_toward_progress":true}'), published_by
                FROM zg.admin_course_version WHERE course_id = 'a'
            """, (next_version,))
            db.execute("UPDATE zg.enrollment_data SET admin_course_version_id = %s WHERE account_id = 'a'",
                       (next_version,))
            snapshot['stages'][0]['courses'][0]['course_version_id'] = next_version
            db.execute("UPDATE zg.learning_route_release SET snapshot = CAST(%s AS jsonb) WHERE route_id = 'a'",
                       (json.dumps(snapshot),))
            scoped, _ = request(app, 'GET', stats, 200, query_string=b'route_id=a&school=other')
            assert scoped['learning'] == 1 and scoped['courses'][0]['expected'] == 0
            assert scoped['courses'][0]['completion_percent'] is None
            audit = '/api/auth/learning/progress/released-course-audit'
            key = b'route_id=a&course_id=a&version_id=' + next_version.encode()
            details, _ = request(app, 'GET', audit, 200, query_string=key)
            groups = details['groups']
            assert details['expected'] == len(groups['expected']) == 1
            assert details['learning'] == len(groups['learning']) == 1
            assert details['completed'] == len(groups['completed']) == 0
            assert groups['learning'][0]['percent'] == 50
            assert groups['not_started'] == groups['unknown'] == groups['history'] == []
            empty, _ = request(app, 'GET', audit, 200, query_string=key + b'&school=other')
            assert empty['expected'] == 0 and empty['completion_percent'] is None
            request(app, 'GET', audit, 404, query_string=key.replace(next_version.encode(), version_id.encode()))
            snapshot['stages'][0]['courses'][0].pop('course_version_id')
            db.execute("UPDATE zg.learning_route_release SET snapshot = CAST(%s AS jsonb) WHERE route_id = 'a'",
                       (json.dumps(snapshot),))
            unbound, _ = request(app, 'GET', stats, 200, query_string=b'route_id=a')
            assert unbound['learning'] is None and unbound['courses'][0]['completed'] is None
    finally:
        app.dependency_overrides.clear()
    print('学习情况只读接口回归通过。')


if __name__ == '__main__':
    run_isolated(run, learning_user='progress_reader')
