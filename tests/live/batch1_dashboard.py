"""用独占 PostgreSQL 和回环 API 提供概览浏览器测试数据。"""

import os
import socket
import sys
from pathlib import Path
from threading import Thread
from uuid import uuid4

import uvicorn
from fastapi import FastAPI

sys.path.insert(0, str(Path.cwd() / 'tests'))
from postgres_fixture import migrate_auth, run_isolated
from shared_course_create import password_hasher

from app.auth.router import router as auth
from app.certification.router import router as certification
from app.core.config import Settings
from app.organizations.router import router as organizations
from app.overview.router import router as overview


def seedDashboard(db):
    """种入两年度的在训及退出成员，以及课程、认证回读数据。"""
    db.execute('''
        CREATE SCHEMA admin_auth;
        CREATE ROLE admin_login;
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (name text, school text, grade text, training_status text);
        CREATE TABLE zg.account(account_id text PRIMARY KEY, username text, personal zg.personal, camp_periods int[]);
        CREATE VIEW zg.member_identity AS SELECT account_id, (personal).school AS school FROM zg.account;
        CREATE TABLE zg.account_term(account_id text, kind text, ended_at timestamptz);
        CREATE TABLE zg.account_certifications(account_id text, level text, granted boolean);
        CREATE TABLE zg.course(course_id text, name text);
        CREATE TABLE zg.admin_course_version(course_id text);
        CREATE TABLE zg.enrollment_data(account_id text, course_id text);
        CREATE TABLE zg.task(course_id text, chapter_id text, task_id text, counts_toward_progress boolean);
        CREATE TABLE zg.task_progress(account_id text, course_id text, chapter_id text, task_id text, done boolean);
        INSERT INTO zg.account VALUES
            ('a', 'camp-a', ROW('跨年在训学员', '甲校', '2026', '训练中'), '{2026,2027}'),
            ('b', 'camp-b', ROW('首年在训学员', '乙校', '2026', '培训中'), '{2026}'),
            ('c', 'camp-c', ROW('首年退出学员', '甲校', '2026', '退出训练'), '{2026}'),
            ('d', 'camp-d', ROW('次年退出学员', '乙校', '2027', '退出培训'), '{2027}'),
            ('e', 'non-camp', ROW('未参营在训学员', '甲校', '2027', '训练中'), '{}');
        INSERT INTO zg.account_term VALUES ('a','student',NULL), ('b','student',NULL),
            ('c','student',NULL), ('d','student',now()), ('e','student',NULL);
        INSERT INTO zg.account_certifications VALUES ('a','初阶',true), ('a','初阶',true);
        CREATE TABLE zg.certification(
            certification_id text, student_id text, status text, submitted_at bigint,
            level text DEFAULT '初阶', admin_name text, minister_name text
        );
        INSERT INTO zg.certification(certification_id, student_id, status, submitted_at) VALUES ('pending','e','minister_approved',1),
            ('unsubmitted','a','minister_approved',NULL), ('processed','b','processing',1),
            ('department','c','submitted',1);
        INSERT INTO zg.course VALUES ('course','隔离验证课程');
        INSERT INTO zg.admin_course_version VALUES ('course');
        INSERT INTO zg.enrollment_data VALUES ('a','course');
        INSERT INTO zg.task VALUES ('course','chapter','one',true), ('course','chapter','two',true);
        INSERT INTO zg.task_progress VALUES ('a','course','chapter','one',true);
    ''')
    db.execute('CREATE TYPE zg.post AS (department text); ALTER TABLE zg.account ADD COLUMN "职务" zg.post')
    db.execute("CREATE ROLE l NOLOGIN; ALTER TABLE zg.account ADD COLUMN IF NOT EXISTS camp_periods integer[] DEFAULT '{}'")
    for migration in ['admin_association_membership','admin_camp_groups']:
        db.execute(Path('migrations/shared/'+migration+'.sql').read_text())
    migrate_auth()
    db.execute(
        '''INSERT INTO admin_auth.admin_account (admin_account_id, account, name, password_hash, role)
           VALUES (%s, 'batch1-test', '隔离管理员', %s, 'admin')''',
        (uuid4(), password_hasher.hash('isolated-batch1-only')),
    )


def serveDashboard(db):
    """启动实际认证、概览及组织路由，等待测试关闭标准输入后退出。"""
    seedDashboard(db)
    app = FastAPI()
    # 只使用临时 PG 提供的 DSN，应用启动不读取项目 .env。
    app.state.settings = Settings(
        _env_file=None,
        database_url=os.environ['DATABASE_URL'],
        learning_database_url=os.environ['DATABASE_URL'],
        auth_origins=sys.argv[1],
    )
    for router in (auth, overview, organizations, certification):
        app.include_router(router)

    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        listener.listen(64)
        server = uvicorn.Server(uvicorn.Config(app, log_level='error', access_log=False))

        def stopOnEof():
            sys.stdin.read()
            server.should_exit = True

        Thread(target=stopOnEof, daemon=True).start()
        print('PORT=' + str(listener.getsockname()[1]), flush=True)
        server.run(sockets=[listener])


if __name__ == '__main__':
    run_isolated(serveDashboard)

