"""在临时 PostgreSQL 上启动管理员后台验收样例。"""

from datetime import datetime, timedelta
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zoneinfo import ZoneInfo

import uvicorn
from fastapi import APIRouter, Request
from sqlalchemy.engine import make_url
from fastapi.responses import JSONResponse

from postgres_fixture import ROOT, migrate_auth, run_isolated
from shared_course_create import password_hasher
from shared_learning_progress import SCHEMA
from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning.course.drafts import draft_detail
from app.learning.course.schemas import CourseDetail


ORIGIN = 'http://localhost:5175'
VERSION = '00000000-0000-4000-8000-000000000001'


OVERVIEW_PATH = '/api/auth/overview'
widgets = APIRouter(route_class=AuthRoute)


def seedLearning(db):
    """准备初阶与中阶课程，包含可逐人核对的学习进度。"""
    db.execute(SCHEMA)
    for migration in ('admin_course_versions.sql', 'admin_enrollment_version.sql'):
        db.execute((ROOT / 'migrations/shared' / migration).read_text())
    db.execute("""
        ALTER TABLE zg.account ADD COLUMN camp_periods integer[];
        UPDATE zg.route SET name = '卓工协会学习路线' WHERE route_id = 'a';
        UPDATE zg.course SET name = 'C 语言' WHERE course_id = 'a';
        UPDATE zg.account SET name = '演示学员 · 进行中' WHERE account_id = 'a';
        UPDATE zg.account SET name = '演示学员 · 未开始', route_id = 'a',
            personal = ROW('培训中','演示学校','2026级',NULL,NULL) WHERE account_id = 'b';
        INSERT INTO zg.account VALUES ('c','gamma','演示学员 · 已完成',ARRAY['student'],'a',
            ROW('培训中','演示学校','2026级',NULL,NULL),NULL);
        INSERT INTO zg.account VALUES
          ('d','delta','演示学员 · 已完成二',ARRAY['student'],'a',
            ROW('培训中','演示学校','2026级',NULL,NULL),NULL),
          ('e','epsilon','演示学员 · 已完成三',ARRAY['student'],'a',
            ROW('培训中','档案学校','2026级',NULL,NULL),NULL),
          ('f','former','演示学员 · 退出培训',ARRAY['student'],'a',
            ROW('退出培训','演示学校','2026级',NULL,NULL),NULL);
        UPDATE zg.account SET route_id = 'b' WHERE account_id = 'b';
        DELETE FROM zg.enrollment_data WHERE account_id = 'b';
        INSERT INTO zg.course VALUES ('board','51设计焊接'), ('mcu','51单片机学习'),
            ('stm','STM32绘制与焊接'), ('stm-study','STM32学习'), ('qt','QT上位机');
        INSERT INTO zg.enrollment_data (account_id, course_id, completed, started_at, finished_at)
            VALUES ('c','a',true,now(),now()), ('d','a',true,now(),now()),
                ('e','a',true,now(),now()), ('f','a',true,now(),now());
    """)
    updatedAt, = db.execute('SELECT now()').fetchone()
    tasks = [
        {'task_id': taskId, 'name': name, 'no': str(index), 'description': None,
         'estimated_minutes': 30, 'revision': '1', 'requirement': 'required', 'counts_toward_progress': True}
        for index, (taskId, name) in enumerate((('1', '语法练习'), ('sample-unstarted', '综合练习')), start=1)
    ]
    chapters = [{'chapter_id': '1', 'name': '语法基础', 'no': '1', 'tasks': tasks}]
    stages = {
        '初阶': [('a', 'C 语言'), ('board', '51设计焊接'), ('mcu', '51单片机学习'),
                 ('stm', 'STM32绘制与焊接'), ('stm-study', 'STM32学习')],
        '中阶': [('qt', 'QT上位机')],
    }
    published = []
    for stage, entries in stages.items():
        courses = []
        for index, (courseId, name) in enumerate(entries, start=1):
            number = index if stage == '初阶' else index + 10
            versionId = VERSION[:-2] + f'{number:02d}'
            draft = draft_detail(CourseDetail.model_validate({
                'course_id': courseId, 'name': name, 'description': None, 'status': 'active',
                'updated_at': updatedAt, 'chapter_count': len(chapters), 'level': stage,
                'periods': ['2026-2027'], 'chapters': chapters, 'materials': [],
            }))
            db.execute("""
                INSERT INTO zg.admin_course_version
                    (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
                VALUES (%s, %s, 1, %s, %s, CAST(%s AS jsonb), 'sample')
            """, (courseId, versionId, draft.draft_revision, name,
                  draft.model_dump_json(exclude={'draft_revision'})))
            courses.append({'course_id': courseId, 'name': name, 'course_version_id': versionId})
        published.append({'name': stage, 'courses': courses})

    release = {'name': '卓工协会学习路线', 'stages': published}
    db.execute("INSERT INTO zg.learning_route_release VALUES ('a', CAST(%s AS jsonb))", (json.dumps(release),))
    second = {'name': '路线乙', 'stages': [{'name': '初阶', 'courses': [published[0]['courses'][0]]}]}
    db.execute("UPDATE zg.learning_route_release SET snapshot = CAST(%s AS jsonb) WHERE route_id = 'b'",
               (json.dumps(second),))
    db.execute('UPDATE zg.enrollment_data SET admin_course_version_id = %s', (VERSION,))
    db.execute('GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader')


def seedOverview(db):
    """为概览与组织路由补充临时库中的档案、任期和认证记录。"""
    db.execute("""
        ALTER TYPE zg.personal ADD ATTRIBUTE name text;
        CREATE TYPE zg.duties AS (department text);
        ALTER TABLE zg.account ADD COLUMN "职务" zg.duties;
        UPDATE zg.account SET personal.name = name WHERE account_id <> 't';
        UPDATE zg.account SET personal.school = '成员学校' WHERE account_id = 'a';
        UPDATE zg.account SET camp_periods = ARRAY[2026] WHERE account_id IN ('a','b','c','d','f');
        UPDATE zg.account SET personal.grade = '2025级', camp_periods = ARRAY[2025] WHERE account_id = 'e';
        UPDATE zg.account SET personal = ROW(NULL,'档案学校',NULL,NULL,NULL,name), camp_periods = ARRAY[2025]
            WHERE account_id = 't';
        UPDATE zg.account SET "职务" = ROW('组织部') WHERE account_id IN ('a','c');
        UPDATE zg.account SET "职务" = ROW('培训部') WHERE account_id IN ('b','d','e');
        INSERT INTO zg.member_identity (account_id, school, department)
            SELECT account_id, (personal).school, ("职务").department FROM zg.account WHERE account_id <> 'a';

        CREATE TABLE zg.account_term (
            term_id text PRIMARY KEY DEFAULT gen_random_uuid()::text, account_id text, kind text,
            title text, department_at_start text, ended_at timestamptz
        );
        INSERT INTO zg.account_term (account_id, kind, title)
            SELECT account_id, 'student', '学员' FROM zg.account WHERE account_id IN ('a','b','c','d','e');
        INSERT INTO zg.account_term (account_id, kind, title, ended_at) VALUES ('f','student','学员',now());
        INSERT INTO zg.account_term (account_id, kind, title, department_at_start)
            VALUES ('a','department_head','部长','组织部'), ('d','department_officer','干事','培训部');
        INSERT INTO zg.account_term (term_id, account_id, kind) VALUES
            ('ta-course','t','ta'), ('ta-camp','c','ta'), ('ta-unassigned','d','ta');
        CREATE TABLE zg.teaching_assignment (term_id text, course_id text, ended_at timestamptz);
        INSERT INTO zg.teaching_assignment VALUES ('ta-course','a',NULL);
        CREATE TABLE zg.admin_assistant_scope_revision (term_id text, revision bigint, classroom_ids text[]);
        INSERT INTO zg.admin_assistant_scope_revision VALUES ('ta-camp',1,ARRAY['A']);

        CREATE TABLE zg.account_certifications (account_id text, level text, granted boolean);
        INSERT INTO zg.account_certifications VALUES
            ('a','初阶',true), ('c','初阶',true), ('d','初阶',true), ('e','初阶',true),
            ('d','中阶',true), ('e','中阶',true), ('e','高阶',true), ('f','卓越',false);
        CREATE TABLE zg.certification (
            certification_id text PRIMARY KEY, student_id text, status text, submitted_at bigint
        );
        INSERT INTO zg.certification VALUES ('pending-a','a','minister_approved',1),
            ('pending-c','c','minister_approved',1), ('pending-e','e','minister_approved',1),
            ('draft-d','d','minister_approved',NULL), ('processing-b','b','processing',1);

        -- 让任务进度与学习专项的完成状态一致，概览只计一位进行中的 C 语言学员。
        INSERT INTO zg.task VALUES ('a','1','sample-unstarted','综合练习','required',true,3);
        INSERT INTO zg.task_progress (account_id, course_id, chapter_id, task_id, done, updated_at)
            SELECT learners.account_id, t.course_id, t.chapter_id, t.task_id, true, now()
            FROM (VALUES ('c'),('d'),('e'),('f')) AS learners(account_id) CROSS JOIN zg.task t
            WHERE t.course_id = 'a' AND t.counts_toward_progress;
    """)
    db.execute('GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader')


@widgets.get(OVERVIEW_PATH + '/sample-widgets')
def getSampleWidgets(admin: Admin) -> dict:
    """为已登录管理员返回验收用的热点问题及近七日活跃样例。"""
    today = datetime.now(ZoneInfo('Asia/Shanghai')).date()
    counts = (24, 31, 27, 35, 29, 32, 36)
    days = [
        {'label': (today - timedelta(days=6 - index)).strftime('%m-%d'), 'count': count}
        for index, count in enumerate(counts)
    ]
    return {
        'route_conflicts': 2,
        'manual_accounts': 1,
        'questions': {
            'day': {'total': 246, 'items': [
                {'question': 'C 语言作业如何提交？', 'count': 54},
                {'question': '如何查看课程进度？', 'count': 39},
                {'question': '认证材料在哪里上传？', 'count': 27},
            ]},
            'week': {'total': 1468, 'items': [
                {'question': '如何查看课程进度？', 'count': 231},
                {'question': 'STM32 学习需要准备什么？', 'count': 184},
                {'question': '训练营如何报名？', 'count': 149},
            ]},
        },
        'activity': {'days': days, 'today': 36, 'rate': 28.1, 'change_percent': 12.5},
    }


def setupSampleSettings(adminId):
    """仅把验收写权限指向当前临时 PostgreSQL 的 Unix socket。"""
    owner = make_url(os.environ['DATABASE_URL'])
    socket = Path(owner.query['host']).resolve()
    if owner.host or owner.database != 'postgres' or socket.parent != Path('/tmp') or not socket.name.startswith('zg-regression-'):
        raise RuntimeError('验收写入仅允许临时 PostgreSQL socket')
    writer = owner.set(username='acceptance_writer').render_as_string(hide_password=False)
    prefixes = (
        'ADMIN_MEMBER_WRITE', 'ADMIN_MEMBER_ACCOUNT_IMPORT', 'SEATING_WRITE', 'ADMIN_LIBRARY_WRITE',
        'ADMIN_NOTIFICATION_WRITE', 'ADMIN_BADGE_WRITE', 'LEARNING_COURSE_VERSION_WRITE',
        'LEARNING_COURSE_CONFIRMATION_WRITE',
    )
    for prefix in prefixes:
        os.environ[prefix + '_ENABLED'] = 'true'
        os.environ[prefix + '_DATABASE_URL'] = writer
    os.environ.update(
        AUTH_ORIGINS=ORIGIN, JWT_SECRET=uuid4().hex + uuid4().hex,
        LEARNING_DATABASE_URL=writer, LEARNING_ROUTE_WRITE_ENABLED='true',
        LEARNING_COURSE_CREATOR_MAP=json.dumps({adminId: 'a'}),
        ADMIN_ENGAGEMENT_OPERATOR_MAP=json.dumps({adminId: adminId}),
        ADMIN_APPOINTMENT_WRITE_ENABLED='true',
        ADMIN_APPOINTMENT_WRITE_DATABASE_URL=owner.set(username='admin_appointment_writer')
        .render_as_string(hide_password=False),
    )


def serveSample(db):
    """装配验收路由，并仅监听本机回环地址。"""
    from v104_certification_integration import (
        mountIntegratedCertification, seedIntegratedCertification, seedManualAwardFiles,
    )
    from v104_fixture_assets import seedAssets
    from v104_fixture_course import seedRealCourse
    from v104_fixture_people import seedPeople
    from v104_fixture_records import seedCertificateFiles, seedRecords

    seedLearning(db)
    seedOverview(db)
    seedPeople(db)
    migration = ROOT / 'migrations/shared/admin_course_material_notes.sql'
    db.execute(migration.read_text())
    seedAssets(db)
    adminId = '00000000-0000-4000-8000-000000000101'
    passwordHash = password_hasher.hash('SampleV104-2026!')
    db.execute("""
        CREATE SCHEMA admin_auth;
        CREATE ROLE admin_login;
        CREATE ROLE admin_appointment_writer LOGIN;
        CREATE ROLE acceptance_writer LOGIN;
        CREATE TABLE IF NOT EXISTS zg.admin_account (
            admin_account_id text PRIMARY KEY, account text UNIQUE, name text, role text, password_hash text
        );
    """)
    db.execute("INSERT INTO zg.admin_account VALUES (%s,'sampleadmin','样例管理员','super_admin',%s)",
               (adminId, passwordHash))
    seedRecords(db)
    realCourse = os.getenv('V104_REAL_COURSE_SNAPSHOT')
    if realCourse:
        seedRealCourse(db, Path(realCourse))
    certificationWriters = seedIntegratedCertification(db)
    db.execute("""
        GRANT USAGE ON SCHEMA zg TO progress_reader, acceptance_writer;
        GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA zg TO acceptance_writer;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA zg TO acceptance_writer;
    """)
    db.execute("ANALYZE")
    migrate_auth()
    db.execute("""
        INSERT INTO admin_auth.admin_account (admin_account_id, account, name, password_hash, role,
                                             member_account_id, disabled_at)
        VALUES (%s,'sampleadmin','样例管理员',%s,'super_admin',NULL,NULL),
               (%s,'sampleops','样例运营管理员',%s,'admin','d',NULL),
               (%s,'sampleformer','样例历任管理员',%s,'admin','f',now())
    """, (adminId, passwordHash, uuid4(), passwordHash, uuid4(), passwordHash))
    setupSampleSettings(adminId)

    from app.main import app
    from app.core.config import Settings
    from scripts.demo_teaching_assistants import mount_demo_teaching_assistants

    app.state.settings = Settings(_env_file=None)
    app.include_router(widgets)
    mountIntegratedCertification(app, *certificationWriters)

    @app.get('/api/v104/health', include_in_schema=False)
    def isolatedHealth():
        """供浏览器验收脚本确认临时预览。"""
        return {'isolated': True}

    @app.middleware('http')
    async def addSampleMarker(request: Request, call_next):
        """标记隔离响应及成功概览中的样例组件。"""
        response = await call_next(request)
        response.headers['X-V104-Isolated'] = 'true'
        if request.method != 'GET' or request.url.path != OVERVIEW_PATH or response.status_code != 200:
            return response
        payload = json.loads(b''.join([chunk async for chunk in response.body_iterator]))
        headers = dict(response.headers)
        headers.pop('content-length', None)
        return JSONResponse({**payload, 'sample_widgets': True}, headers=headers)

    with TemporaryDirectory(prefix='v104-certificates-') as directory:
        mount_demo_teaching_assistants(app, Path(directory) / 'teaching-assistants.sqlite3')
        seedCertificateFiles(Path(directory))
        seedManualAwardFiles(Path(directory))
        os.environ['CERTIFICATION_PDF_DIRECTORY'] = directory
        uvicorn.run(app, host='127.0.0.1', port=8073)


if __name__ == '__main__':
    run_isolated(serveSample, learning_user='progress_reader')
