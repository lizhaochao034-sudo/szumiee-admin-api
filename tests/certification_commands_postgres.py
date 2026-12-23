"""通过真实共享登录和隔离 PostgreSQL 验证后台终审。"""

import json
import os
from hashlib import sha256
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from subprocess import run
from urllib.parse import urlencode
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZipFile

from fastapi import FastAPI, HTTPException
from sqlalchemy.exc import IntegrityError
from psycopg import connect, errors
from postgres_fixture import ROOT, migrate_auth, run_isolated
from shared_course_create import request

from app.auth.router import router as auth_router
from app.certification.commands import router as command_router
from app.certification.exports import router as export_router
from app.certification.router import router as read_router
from app.certification.issuance import register_issuance
from app.core.config import Settings
from app.core.database import database_engine
from app.core.security import password_hasher


PREFIX = "/api/auth/certification"
RETURN = PREFIX + "/applications/camp/return/returns"
RETURN_BODY = {"stage": "admin_review", "expected_status": "minister_approved", "reason": " 补全报告 ",
               "supplement_items": [{"field": "report", "description": "补充签名"}]}


def seed_review(owner):
    """为隔离终审测试准备登录管理员、学员和申请。

    Args:
        owner: 隔离集群的初始化连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE SCHEMA admin_auth;
        CREATE ROLE admin_login;
        CREATE ROLE course_writer LOGIN;
        CREATE DOMAIN zg.epoch_ms AS numeric CHECK (VALUE >= 0 AND VALUE = trunc(VALUE));
        CREATE TYPE zg.personal AS (name text, school text, engineer_level text);
        CREATE TYPE zg.acct_certification_ref AS (certification_id text, level text, granted boolean,
            granted_at timestamptz, approved_by_name text, certificate text);
        CREATE TYPE zg.achievements AS (certifications zg.acct_certification_ref[], badge_ids text[]);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal, achievements zg.achievements, username text);
        CREATE TABLE zg.admin_account (admin_account_id text PRIMARY KEY, account text UNIQUE NOT NULL,
            name text NOT NULL, role text NOT NULL, password_hash text NOT NULL);
        CREATE TABLE zg.certification (certification_id text PRIMARY KEY, student_id text REFERENCES zg.account,
            level text NOT NULL, status text NOT NULL, submitted_at zg.epoch_ms,
            minister_id text, minister_name text, minister_at zg.epoch_ms,
            admin_id text REFERENCES zg.admin_account, admin_name text, admin_at zg.epoch_ms, cert_url text,
            reject_reason text, rejected_by text, rejected_at zg.epoch_ms,
            CHECK (status IN ('submitted', 'minister_approved', 'processing', 'rejected', 'passed')),
            CHECK (status <> 'rejected' OR (reject_reason IS NOT NULL AND rejected_by IS NOT NULL
                   AND rejected_at IS NOT NULL)));
        INSERT INTO zg.account VALUES ('student', ROW('学员','甲校',NULL), ROW(NULL,ARRAY['badge']));
        INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at,
                                      minister_id, minister_name, minister_at)
        VALUES ('camp/return','student','初阶','minister_approved',100,'department','初审人',200);
        GRANT USAGE ON SCHEMA zg TO course_writer;
        GRANT SELECT ON zg.account, zg.certification TO course_writer;
        GRANT SELECT (admin_account_id, name, role) ON zg.admin_account TO course_writer;
        GRANT UPDATE (status, admin_id, admin_name, admin_at, reject_reason, rejected_by, rejected_at)
            ON zg.certification TO course_writer;
    """)
    migrate_auth()
    owner.execute("INSERT INTO zg.admin_account VALUES ('shared/admin', 'writer', '终审人', 'admin', %s)",
                  (password_hasher.hash("test-only-password"),))


def scenario(owner):
    """验证退回写入、认证快照及幂等回执。"""
    seed_review(owner)
    os.environ["CERTIFICATION_WRITE_DATABASE_URL"] = os.environ["LEARNING_DATABASE_URL"]
    auth = FastAPI()
    auth.state.settings = Settings(auth_mode="shared")
    auth.include_router(auth_router)
    auth.include_router(command_router)
    auth.include_router(read_router)
    auth.include_router(export_router)
    _, headers = request(auth, "POST", "/api/auth/login", 200,
                         body={"account": "writer", "password": "test-only-password"})
    cookie = headers[b"set-cookie"].split(b";", 1)[0]
    os.environ["CERTIFICATION_WRITE_ENABLED"] = "false"
    request(auth, "POST", RETURN, 503, body=RETURN_BODY, cookie=cookie)
    os.environ["CERTIFICATION_WRITE_ENABLED"] = "true"
    os.environ["CERTIFICATION_DATABASE_URL"] = os.environ["LEARNING_DATABASE_URL"]
    os.environ["CERTIFICATION_WRITE_DATABASE_URL"] = ""
    request(auth, "POST", RETURN, 503, body=RETURN_BODY, cookie=cookie)
    os.environ["CERTIFICATION_WRITE_DATABASE_URL"] = os.environ["LEARNING_DATABASE_URL"]
    owner.execute((Path(__file__).resolve().parents[1] /
                   "migrations/shared/admin_certification_audit.sql").read_text())
    owner.execute("GRANT SELECT, INSERT ON zg.admin_certification_audit TO course_writer")
    verify_write_identity(owner, auth, cookie)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(request, auth, "POST", RETURN, 200, body=RETURN_BODY, cookie=cookie)
        second = pool.submit(request, auth, "POST", RETURN, 200, body=RETURN_BODY, cookie=cookie)
        result, _ = first.result()
        assert second.result()[0] == result
    assert result["status"] == "rejected" and result["application_id"] == "camp/return"
    replay, _ = request(auth, "POST", RETURN, 200, body=RETURN_BODY, cookie=cookie)
    assert replay == result
    detail, _ = request(auth, "GET", PREFIX + "/applications/camp/return", 200, cookie=cookie)
    assert detail["admin_review"] == {"reviewer_id": "shared/admin", "reviewer_name": "终审人",
                                      "at_ms": result["reviewed_at_ms"]}
    assert detail["rejection"] == {"reason": "补全报告", "operator_id": "shared/admin",
                                   "at_ms": result["reviewed_at_ms"]}
    assert detail["final_review_audit"] == {
        "action": "return", "reviewer_id": "shared/admin", "reviewer_name": "终审人",
        "from_status": "minister_approved", "to_status": "rejected",
        "reviewed_at_ms": result["reviewed_at_ms"], "reason": "补全报告",
        "supplement_items": [{"field": "report", "description": "补充签名"}],
    }
    owner.execute("REVOKE SELECT ON zg.admin_certification_audit FROM course_writer")
    limited, _ = request(auth, "GET", PREFIX + "/applications/camp/return", 200, cookie=cookie)
    assert limited["final_review_audit"] is None and limited["rejection"] == detail["rejection"]
    owner.execute("GRANT SELECT ON zg.admin_certification_audit TO course_writer")
    assert detail["department_review"]["reviewer_id"] == "department"
    assert owner.execute("SELECT supplement_items FROM zg.admin_certification_audit").fetchall() == [
        ([{"field": "report", "description": "补充签名"}],)]
    verify_material_permissions(owner, auth, cookie)
    verify_resubmission_readback(owner, auth, cookie)
    verify_batch(owner, auth, cookie)
    read_after_issuance = verify_learner_readback(owner)
    verify_issuance_handoff(owner, auth, cookie)
    read_after_issuance()
    verify_repeated_returns(owner, auth, cookie)


def verify_learner_readback(owner):
    """通过真实培养路由验证退回和终审状态仅向本人可见。

    Args:
        owner: 已提交真实管理端审核结果的隔离库连接。

    Returns:
        签发后重新调用培养端本人列表并校验已通过状态的函数。
    """
    owner.execute("""
        CREATE ROLE certification_reader LOGIN;
        CREATE TABLE zg.service_account (account_id uuid PRIMARY KEY, name text, roles text[], session_id uuid);
        CREATE TABLE zg.learning_student_identity (service_account_id uuid PRIMARY KEY, student_id text UNIQUE);
        INSERT INTO zg.service_account SELECT lpad(to_hex(n), 32, '0')::uuid,
            '学员', ARRAY['student'], lpad(to_hex(n+10), 32, '0')::uuid FROM generate_series(1,3) AS n;
        INSERT INTO zg.account (account_id) VALUES ('other-learner');
        INSERT INTO zg.learning_student_identity VALUES
            ('00000000-0000-0000-0000-000000000001', 'student'),
            ('00000000-0000-0000-0000-000000000002', 'other-learner');
        GRANT USAGE ON SCHEMA zg TO certification_reader;
        GRANT SELECT ON zg.service_account, zg.learning_student_identity TO certification_reader;
        GRANT SELECT (certification_id, student_id, level, status, submitted_at, reject_reason)
            ON zg.certification TO certification_reader;
    """)
    service = ROOT.parent / 'szumiee-service-api'
    socket = urlencode({'host': owner.info.host, 'port': owner.info.port})
    env = dict(os.environ, AUTH_MODE='shared', DATABASE_URL=f'postgresql://certification_reader@/postgres?{socket}')
    script = r'''
import asyncio
import json
import sys
from uuid import UUID
from app.core.security import COOKIE_NAME, create_token
from app.main import app

async def check(user, status=200, query=b''):
    headers = []
    if user is not None:
        token = create_token(UUID(int=user), UUID(int=user + 10), 'x' * 40)
        headers.append((b'cookie', f'{COOKIE_NAME}={token}'.encode()))
    events = []
    async def receive():
        return {'type': 'http.request', 'body': b'', 'more_body': False}
    async def send(event):
        events.append(event)
    await app(dict(type='http', method='GET', path='/api/me/certification/applications',
                   headers=headers, root_path='', query_string=query, scheme='http'), receive, send)
    assert events[0]['status'] == status, events
    assert (b'cache-control', b'no-store') in events[0]['headers']
    return json.loads(b''.join(event.get('body', b'') for event in events[1:]))

async def scenario():
    await check(None, 401)
    await check(1, 422, b'limit=101')
    for user in (2, 3):
        assert await check(user, query=b'account_id=student') == {'items': [], 'next_offset': None}
    page = await check(1, query=b'limit=1')
    assert page['next_offset'] == 1
    items = {item['application_id']: item for item in (await check(1))['items']}
    assert items['camp/return'] == {'application_id': 'camp/return', 'level': '初阶',
                                   'status': 'rejected', 'submitted_at_ms': 100, 'rejection_reason': '补全报告',
                                   'supplement_items': ([{'field': 'report', 'description': '补充签名'}]
                                                        if 'supplements' in sys.argv else None),
                                   'previous_application_id': None,
                                   'material_refs': ([{'course_id': 'course/1', 'submission_id': 'submission/1'}]
                                                     if 'materials' in sys.argv else None)}
    expected_status = 'passed' if 'issued' in sys.argv else 'processing'
    assert items['batch/yes']['status'] == 'processing'
    assert items['batch/yes']['rejection_reason'] is None
    assert items['batch/yes']['supplement_items'] is None
    assert items['camp/resubmission']['status'] == expected_status
    assert items['camp/resubmission']['rejection_reason'] is None
    assert items['camp/resubmission']['supplement_items'] is None
    assert items['camp/resubmission']['previous_application_id'] == (
        'camp/return' if 'previous' in sys.argv else None)
    assert items['batch/yes']['material_refs'] is None
    assert items['camp/resubmission']['material_refs'] == (
        [{'course_id': 'course/1', 'submission_id': 'submission/2'}] if 'materials' in sys.argv else None)
    assert 'get' in app.openapi()['paths']['/api/me/certification/applications']

asyncio.run(scenario())
'''
    run([service / '.venv/bin/python', '-c', script, 'ungranted'], cwd=service, env=env, check=True, timeout=20)
    owner.execute('GRANT SELECT ON zg.service_certification_return TO certification_reader')
    assert owner.execute("SELECT NOT has_table_privilege('certification_reader',"
                         " 'zg.admin_certification_audit', 'SELECT')").fetchone() == (True,)
    run([service / '.venv/bin/python', '-c', script, 'supplements'], cwd=service, env=env, check=True, timeout=20)
    view_migration = ROOT / 'migrations/shared/admin_certification_resubmission_view.sql'
    view_sql = view_migration.read_text(encoding='utf-8')
    assert owner.execute("SELECT to_regclass('zg.service_certification_resubmission')").fetchone() == (None,)
    owner.execute(view_sql)
    owner.execute('GRANT SELECT ON zg.service_certification_resubmission TO certification_reader')
    # 已有补交记录和视图授权在重跑时继续可用。
    owner.execute(view_sql)
    assert owner.execute("SELECT NOT has_table_privilege('certification_reader',"
                         " 'zg.certification_resubmission', 'SELECT')").fetchone() == (True,)
    run([service / '.venv/bin/python', '-c', script, 'supplements', 'previous'],
        cwd=service, env=env, check=True, timeout=20)
    material_view = ROOT / 'migrations/shared/service_certification_material_view.sql'
    owner.execute(material_view.read_text(encoding='utf-8'))
    owner.execute('GRANT SELECT ON zg.service_certification_material TO certification_reader')
    assert owner.execute("SELECT NOT has_table_privilege('certification_reader',"
                         " 'zg.certification_application_material', 'SELECT')").fetchone() == (True,)
    run([service / '.venv/bin/python', '-c', script, 'supplements', 'previous', 'materials'],
        cwd=service, env=env, check=True, timeout=20)
    owner.execute('DROP VIEW zg.service_certification_material')
    owner.execute('DROP VIEW zg.service_certification_resubmission')
    run([service / '.venv/bin/python', '-c', script, 'supplements'], cwd=service, env=env, check=True, timeout=20)

    def read_after_issuance():
        """在证书事务提交后复用本人、其他成员和匿名会话断言。"""
        owner.execute(view_sql)
        owner.execute(material_view.read_text(encoding='utf-8'))
        owner.execute('GRANT SELECT ON zg.service_certification_resubmission, '
                      'zg.service_certification_material TO certification_reader')
        run([service / '.venv/bin/python', '-c', script, 'supplements', 'previous', 'materials', 'issued'],
            cwd=service, env=env, check=True, timeout=20)

    return read_after_issuance


def verify_material_permissions(owner, app, cookie):
    """验证材料引用权限独立于审核流水与提交原件权限。

    Args:
        owner: 隔离集群初始化连接。
        app: 挂载认证查询的 ASGI 应用。
        cookie: 真实共享管理员的会话 Cookie。
    """
    owner.execute("""
        CREATE TABLE zg.submission (
            submission_id text PRIMARY KEY, student_account_id text NOT NULL,
            course_id text NOT NULL, student_pdf_oss_key text,
            UNIQUE (submission_id, student_account_id, course_id)
        );
        INSERT INTO zg.submission VALUES ('submission/1', 'student', 'course/1', 'private-file');
    """)
    migration = Path(__file__).resolve().parents[1] / "migrations/shared/admin_certification_materials.sql"
    owner.execute(migration.read_text(encoding="utf-8"))
    owner.execute("""
        INSERT INTO zg.certification_application_material
        VALUES ('camp/return', 'student', 'course/1', 'submission/1');
    """)
    detail_path = PREFIX + "/applications/camp/return"
    without_grant, headers = request(app, "GET", detail_path, 200, cookie=cookie)
    assert headers[b"cache-control"] == b"no-store"
    assert without_grant["material_status"] == "association_unavailable"
    assert without_grant["material_refs"] is None
    assert without_grant["final_review_audit"]["action"] == "return"
    owner.execute("GRANT SELECT ON zg.certification_application_material TO course_writer")
    linked, _ = request(app, "GET", detail_path, 200, cookie=cookie)
    assert linked["material_status"] == "linked"
    assert linked["material_refs"] == [{"course_id": "course/1", "submission_id": "submission/1"}]
    assert linked["final_review_audit"] == without_grant["final_review_audit"]


def verify_resubmission_readback(owner, app, cookie):
    """验证退回后的新申请单独回读材料和审核状态。

    Args:
        owner: 模拟培养端提交的隔离集群初始化连接。
        app: 挂载认证查询和终审的管理 ASGI 应用。
        cookie: 已登录共享管理员的会话 Cookie。
    """
    old_path = PREFIX + "/applications/camp/return"
    new_id = "camp/resubmission"
    new_path = PREFIX + "/applications/" + new_id
    original, _ = request(app, "GET", old_path, 200, cookie=cookie)
    with owner.transaction():
        owner.execute("""
            INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at)
            VALUES (%s, 'student', '初阶', 'submitted', 300);
        """, (new_id,))
        owner.execute("""
            INSERT INTO zg.submission VALUES ('submission/2', 'student', 'course/1', 'replacement-file');
            INSERT INTO zg.certification_application_material
            VALUES ('camp/resubmission', 'student', 'course/1', 'submission/2');
        """)
    unlinked, _ = request(app, "GET", new_path, 200, cookie=cookie)
    assert unlinked["previous_application_id"] is None
    migration = Path(__file__).resolve().parents[1] / "migrations/shared/admin_certification_resubmissions.sql"
    owner.execute(migration.read_text(encoding="utf-8"))
    owner.execute("""
        CREATE ROLE certification_submitter;
        GRANT USAGE ON SCHEMA zg TO certification_submitter;
        GRANT INSERT ON zg.certification_resubmission TO certification_submitter;
        GRANT SELECT (certification_id, status) ON zg.certification TO certification_submitter;
    """)
    insert_link = """
        INSERT INTO zg.certification_resubmission
        VALUES ('camp/resubmission', 'camp/return', 'student', '初阶')
    """
    try:
        with owner.transaction():
            owner.execute("SET LOCAL ROLE certification_submitter")
            owner.execute(insert_link)
    except errors.InsufficientPrivilege:
        pass
    else:
        raise AssertionError("补交登记的 FOR SHARE 必须校验行锁权限")
    owner.execute("GRANT UPDATE (certification_id) ON zg.certification TO certification_submitter")
    with owner.transaction():
        owner.execute("SET LOCAL ROLE certification_submitter")
        assert owner.execute("""
            SELECT NOT has_column_privilege('zg.certification', 'status', 'UPDATE')
        """).fetchone() == (True,)
        owner.execute(insert_link)
        assert owner.execute("""
            SELECT NOT has_table_privilege('zg.certification_resubmission', 'UPDATE'),
                   NOT has_table_privilege('zg.certification_resubmission', 'DELETE')
        """).fetchone() == (True, True)
    owner.execute("""
        INSERT INTO zg.certification
            (certification_id, student_id, level, status, reject_reason, rejected_by, rejected_at)
        VALUES ('camp/another-rejected', 'student', '初阶', 'rejected', '原因', 'reviewer', 299)
    """)
    try:
        with owner.transaction():
            owner.execute("SET LOCAL ROLE certification_submitter")
            owner.execute("""
                INSERT INTO zg.certification_resubmission
                VALUES ('camp/resubmission', 'camp/another-rejected', 'student', '初阶')
            """)
    except errors.UniqueViolation:
        pass
    else:
        raise AssertionError("一份补交申请只能关联一个直接前序")
    assert owner.execute("""
        SELECT previous_certification_id FROM zg.certification_resubmission
        WHERE certification_id = 'camp/resubmission'
    """).fetchone() == ('camp/return',)
    owner.execute("DELETE FROM zg.certification WHERE certification_id = 'camp/another-rejected'")
    verify_resubmission_transaction_rollback(owner)
    verify_resubmission_constraints(owner)
    verify_resubmission_serializes_with_review(owner)
    hidden, _ = request(app, "GET", new_path, 200, cookie=cookie)
    assert hidden["previous_application_id"] is None
    owner.execute("GRANT SELECT ON zg.certification_resubmission TO course_writer")
    new, _ = request(app, "GET", new_path, 200, cookie=cookie)
    assert new["previous_application_id"] == "camp/return"
    assert new["status"] == "submitted"
    assert new["material_refs"] == [{"course_id": "course/1", "submission_id": "submission/2"}]
    assert new["final_review_audit"] is None and new["rejection"] is None
    result, _ = request(app, "POST", PREFIX + "/reviews", 200, cookie=cookie, body={"items": [{
        "application_id": new_id, "stage": "admin_review", "decision": "approve",
        "expected_status": "minister_approved",
    }]})
    assert result["items"][0]["status_code"] == 409
    old_after, _ = request(app, "GET", old_path, 200, cookie=cookie)
    new_after, _ = request(app, "GET", new_path, 200, cookie=cookie)
    assert original["status"] == "rejected" and original["final_review_audit"]["action"] == "return"
    assert old_after == original and new_after == new

    # 隔离库预设部长初审结果，由真实管理接口执行终审。
    owner.execute("""
        UPDATE zg.certification SET status = 'minister_approved', minister_id = 'department',
            minister_name = '补交初审人', minister_at = 400
        WHERE certification_id = %s AND status = 'submitted'
    """, (new_id,))
    reviewed, _ = request(app, "POST", PREFIX + "/reviews", 200, cookie=cookie, body={"items": [{
        "application_id": new_id, "stage": "admin_review", "decision": "approve",
        "expected_status": "minister_approved",
    }]})
    assert reviewed["items"][0]["status"] == "processing"
    advanced, _ = request(app, "GET", new_path, 200, cookie=cookie)
    assert advanced["status"] == "processing"
    assert advanced["previous_application_id"] == "camp/return"
    assert advanced["material_refs"] == new["material_refs"]
    assert advanced["department_review"]["reviewer_name"] == "补交初审人"
    assert advanced["final_review_audit"]["action"] == "approve"
    assert advanced["final_review_audit"]["to_status"] == "processing"
    old_after_review, _ = request(app, "GET", old_path, 200, cookie=cookie)
    assert old_after_review == original


def verify_repeated_returns(owner, app, cookie):
    """验证连续退回后，每次补交只继承直接前序并保留旧审核记录。

    Args:
        owner: 模拟培养端补交与部长初审的隔离库连接。
        app: 挂载认证详情和真实终审退回入口的管理应用。
        cookie: 已登录共享管理员的会话 Cookie。
    """
    previous_id = "camp/return"
    previous_path = PREFIX + "/applications/" + previous_id
    original, _ = request(app, "GET", previous_path, 200, cookie=cookie)
    history = {previous_id: original}
    for index in (1, 2):
        application_id = f"camp/repeated-{index}"
        with owner.transaction():
            owner.execute("""
                INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at)
                VALUES (%s, 'student', '初阶', 'submitted', %s)
            """, (application_id, 500 + index))
            owner.execute("""
                INSERT INTO zg.certification_resubmission
                VALUES (%s, %s, 'student', '初阶')
            """, (application_id, previous_id))
        owner.execute("""
            UPDATE zg.certification SET status = 'minister_approved', minister_id = 'department',
                minister_name = '初审人', minister_at = 600 WHERE certification_id = %s
        """, (application_id,))
        path = PREFIX + "/applications/" + application_id
        returned, _ = request(app, "POST", path + "/returns", 200, cookie=cookie,
                              body=RETURN_BODY | {"reason": f"第 {index} 次补交需补充材料"})
        detail, _ = request(app, "GET", path, 200, cookie=cookie)
        assert detail["status"] == returned["status"] == "rejected"
        assert detail["previous_application_id"] == previous_id
        assert detail["rejection"]["reason"] == f"第 {index} 次补交需补充材料"
        assert detail["final_review_audit"]["action"] == "return"
        history[application_id] = detail
        previous_id = application_id
    for application_id, expected in history.items():
        detail, _ = request(app, "GET", PREFIX + "/applications/" + application_id, 200, cookie=cookie)
        assert detail == expected


def verify_resubmission_transaction_rollback(owner):
    """验证前序关联被拒绝时，新申请和材料引用在同一事务回滚。

    Args:
        owner: 已安装认证材料和补交迁移的隔离库连接。
    """
    try:
        with owner.transaction():
            owner.execute("""
                INSERT INTO zg.certification
                    (certification_id, student_id, level, status, submitted_at)
                VALUES ('camp/rolled-back', 'student', '初阶', 'submitted', 301);
                INSERT INTO zg.certification_application_material
                VALUES ('camp/rolled-back', 'student', 'course/1', 'submission/2');
            """)
            # 选择尚未被驳回的同一学员申请，验证最后一步拒绝后的回滚。
            owner.execute("""
                INSERT INTO zg.certification_resubmission
                VALUES ('camp/rolled-back', 'camp/resubmission', 'student', '初阶')
            """)
    except errors.CheckViolation as error:
        assert '认证补交须关联已驳回申请及新提交申请' in error.diag.message_primary
    else:
        raise AssertionError('未驳回的申请不得成为补交前序')
    assert owner.execute("""
        SELECT EXISTS (SELECT 1 FROM zg.certification WHERE certification_id = 'camp/rolled-back'),
               EXISTS (SELECT 1 FROM zg.certification_application_material
                       WHERE certification_id = 'camp/rolled-back'),
               EXISTS (SELECT 1 FROM zg.certification_resubmission WHERE certification_id = 'camp/rolled-back')
    """).fetchone() == (False, False, False)


def verify_resubmission_constraints(owner):
    """验证关联登记拒绝未驳回前序、跨学员及跨等级记录。

    Args:
        owner: 已应用补交迁移的隔离库连接。
    """
    owner.execute("""
        INSERT INTO zg.account (account_id) VALUES ('resubmit/other');
        INSERT INTO zg.certification
            (certification_id, student_id, level, status, reject_reason, rejected_by, rejected_at)
        VALUES
            ('resubmit/pending', 'student', '初阶', 'submitted', NULL, NULL, NULL),
            ('resubmit/new', 'student', '初阶', 'submitted', NULL, NULL, NULL),
            ('resubmit/wrong-level', 'student', '中阶', 'rejected', '原因', 'reviewer', 200),
            ('resubmit/wrong-student', 'resubmit/other', '初阶', 'rejected', '原因', 'reviewer', 200);
    """)
    for previous, expected in (
        ('resubmit/pending', errors.CheckViolation),
        ('resubmit/new', errors.CheckViolation),
        ('resubmit/wrong-level', errors.ForeignKeyViolation),
        ('resubmit/wrong-student', errors.ForeignKeyViolation),
    ):
        try:
            with owner.transaction():
                owner.execute("""
                    INSERT INTO zg.certification_resubmission
                    VALUES ('resubmit/new', %s, 'student', '初阶')
                """, (previous,))
        except expected:
            continue
        raise AssertionError(f"补交前序约束未拒绝 {previous}")


def verify_resubmission_serializes_with_review(owner):
    """验证补交登记等待审核事务，并按审核提交后的状态判断。

    Args:
        owner: 已应用补交迁移的隔离库连接。
    """
    owner.execute("""
        INSERT INTO zg.certification
            (certification_id, student_id, level, status, reject_reason, rejected_by, rejected_at)
        VALUES ('resubmit/lock-old', 'student', '初阶', 'rejected', '原因', 'reviewer', 200),
               ('resubmit/lock-new', 'student', '初阶', 'submitted', NULL, NULL, NULL)
    """)
    insert_link = """
        INSERT INTO zg.certification_resubmission
        VALUES ('resubmit/lock-new', 'resubmit/lock-old', 'student', '初阶')
    """
    with connect(os.environ["DATABASE_URL"], autocommit=True) as applicant:
        applicant.execute("SET lock_timeout = '250ms'")
        with owner.transaction():
            owner.execute("""
                UPDATE zg.certification SET status = 'minister_approved'
                WHERE certification_id = 'resubmit/lock-new'
            """)
            try:
                applicant.execute(insert_link)
            except errors.LockNotAvailable:
                pass
            else:
                raise AssertionError("补交登记必须等待审核持有的行锁")
        try:
            applicant.execute(insert_link)
        except errors.CheckViolation:
            pass
        else:
            raise AssertionError("审核后的申请不能登记为新补交")
        assert applicant.execute("""
            SELECT count(*) FROM zg.certification_resubmission
            WHERE certification_id = 'resubmit/lock-new'
        """).fetchone() == (0,)


def verify_write_identity(owner, app, cookie):
    """验证来源和服务端共享会话均为终审前置条件。

    Args:
        owner: 隔离集群初始化连接。
        app: 已挂载命令和登录的 ASGI 应用。
        cookie: 通过真实共享登录获取的会话 Cookie。
    """
    request(app, "POST", RETURN, 401, body=RETURN_BODY)
    for origin in (None, b"null", b"https://external.invalid"):
        request(app, "POST", RETURN, 403, body=RETURN_BODY, cookie=cookie, origin=origin)
    # 认证源可识别该管理员，但写库角色看不到账号时必须拒绝操作。
    owner.execute("ALTER TABLE zg.admin_account ENABLE ROW LEVEL SECURITY")
    request(app, "POST", RETURN, 403, body=RETURN_BODY, cookie=cookie)
    owner.execute("ALTER TABLE zg.admin_account DISABLE ROW LEVEL SECURITY")
    owner.execute("""
        INSERT INTO admin_auth.admin_account (admin_account_id, name, account, password_hash, role)
        VALUES (%s, '本地管理员', 'local_writer', %s, 'super_admin');
    """, (uuid4(), password_hasher.hash("test-only-password")))
    local = FastAPI()
    local.state.settings = Settings(auth_mode="local")
    local.include_router(auth_router)
    local.include_router(command_router)
    _, headers = request(local, "POST", "/api/auth/login", 200,
                         body={"account": "local_writer", "password": "test-only-password"})
    local_cookie = headers[b"set-cookie"].split(b";", 1)[0]
    request(local, "POST", RETURN, 403, body=RETURN_BODY, cookie=local_cookie)
    untouched, _ = request(app, "GET", PREFIX + "/applications/camp/return", 200, cookie=cookie)
    assert untouched["status"] == "minister_approved" and untouched["admin_review"] is None


def verify_batch(owner, app, cookie):
    """验证多项后台审核、业务错误及整批回滚。

    Args:
        owner: 隔离集群初始化连接。
        app: 挂载认证写入和查询路由的 ASGI 应用。
        cookie: 已登录共享管理员的会话 Cookie。
    """
    owner.execute("""
        INSERT INTO zg.certification (certification_id, student_id, level, status) VALUES
            ('batch/yes','student','初阶','minister_approved'),
            ('batch/no','student','初阶','minister_approved'),
            ('batch/wait','student','初阶','submitted'),
            ('roll/first','student','初阶','minister_approved'),
            ('roll/second','student','初阶','minister_approved');
    """)
    reviews = PREFIX + "/reviews"
    approve = {"application_id": "batch/yes", "stage": "admin_review", "decision": "approve",
               "expected_status": "minister_approved"}
    reject = dict(approve, application_id="batch/no", decision="reject", reason="材料不完整")
    batch = {"items": [approve, dict(approve, application_id="missing"), reject,
                        dict(approve, application_id="batch/wait")]}
    result, _ = request(app, "POST", reviews, 200, body=batch, cookie=cookie)
    assert [item["application_id"] for item in result["items"]] == [
        "batch/yes", "missing", "batch/no", "batch/wait"]
    yes, missing, no, wait = result["items"]
    assert yes["status"] == "processing" and no["status"] == "rejected"
    assert (missing["status_code"], wait["status_code"]) == (404, 409)
    detail, _ = request(app, "GET", PREFIX + "/applications/batch/yes", 200, cookie=cookie)
    assert detail["status"] == "processing" and detail["rejection"] is None
    certificates, _ = request(app, "GET", PREFIX + "/certificates", 200, cookie=cookie)
    assert certificates["items"] == []
    replay, _ = request(app, "POST", reviews, 200, body=batch, cookie=cookie)
    assert replay == result
    request(app, "POST", reviews, 422, body={"items": [approve, approve]}, cookie=cookie)
    request(app, "POST", reviews, 422, body={"items": [dict(reject, reason=" ")]}, cookie=cookie)
    request(app, "POST", reviews, 422, body={"items": [dict(approve, stage="department_review")]}, cookie=cookie)
    request(app, "POST", reviews, 422, body={"items": [dict(approve, stage="presentation_review")]}, cookie=cookie)
    conflict, _ = request(app, "POST", reviews, 200, cookie=cookie,
                          body={"items": [dict(reject, application_id="batch/yes")]})
    assert conflict["items"][0]["status_code"] == 409
    owner.execute("""
        ALTER TABLE zg.admin_certification_audit ADD CONSTRAINT regression_audit_failure
        CHECK (certification_id <> 'roll/second');
    """)
    request(app, "POST", reviews, 503, cookie=cookie, body={
        "items": [dict(approve, application_id="roll/first"), dict(approve, application_id="roll/second")]})
    for application in ("roll/first", "roll/second"):
        row, _ = request(app, "GET", PREFIX + "/applications/" + application, 200, cookie=cookie)
        assert row["status"] == "minister_approved" and row["admin_review"] is None
    audited = owner.execute("""
        SELECT certification_id FROM zg.admin_certification_audit
        WHERE certification_id IN ('batch/yes', 'batch/no', 'batch/wait', 'roll/first', 'roll/second')
        ORDER BY certification_id
    """).fetchall()
    assert audited == [("batch/no",), ("batch/yes",)]



def verify_issuance_handoff(owner, app, cookie):
    """验证终审与出具方回填之间的状态边界，以及证书交付回读。

    Args:
        owner: 用于配置夹具和核对提交结果的隔离集群初始化连接。
        app: 挂载审核、查询和导出的管理 ASGI 应用。
        cookie: 已登录共享管理员的会话 Cookie。
    """
    application_id = "camp/resubmission"
    detail_path = PREFIX + "/applications/" + application_id
    export_path = PREFIX + "/certificate-exports"
    body = {"certificate_ids": [application_id]}
    with TemporaryDirectory() as folder:
        os.environ["CERTIFICATION_PDF_DIRECTORY"] = folder
        try:
            pdf = b"%PDF-1.4\n% issuance handoff fixture\n%%EOF\n"
            artifact_id = uuid4()
            (Path(folder) / f"{artifact_id}.pdf").write_bytes(pdf)
            manifest = Path(folder) / f"{artifact_id}.json"
            facts = {"account_id": "student", "level": "初阶", "sha256": sha256(pdf).hexdigest()}
            request(app, "POST", export_path, 404, body=body, cookie=cookie)
            before, _ = request(app, "GET", detail_path, 200, cookie=cookie)
            assert before["status"] == "processing"
            assert before["final_review_audit"]["to_status"] == "processing"
            owner.execute("""
                CREATE ROLE ordinary_issuer LOGIN;
                GRANT USAGE ON SCHEMA zg TO ordinary_issuer;
                GRANT SELECT (certification_id, student_id, level, status, admin_name, cert_url),
                      UPDATE (cert_url, status) ON zg.certification TO ordinary_issuer;
                GRANT SELECT (account_id, achievements), UPDATE (personal, achievements) ON zg.account TO ordinary_issuer;
                ALTER TABLE zg.account ADD CONSTRAINT fixture_block_issuance
                    CHECK ((personal).engineer_level IS NULL);
            """)
            socket = urlencode({"host": owner.info.host, "port": owner.info.port})
            engine = database_engine(f"postgresql://ordinary_issuer@/postgres?{socket}")
            manifest.write_text(json.dumps(facts | {"application_id": "different"}), encoding="utf-8")
            try:
                with engine.begin() as writer:
                    register_issuance(writer, application_id, artifact_id)
            except HTTPException as error:
                assert error.status_code == 409
            else:
                raise AssertionError("必须拒绝另一申请的文件")
            manifest.write_text(json.dumps(facts | {"application_id": application_id}), encoding="utf-8")
            try:
                with engine.begin() as writer:
                    register_issuance(writer, application_id, artifact_id)
            except IntegrityError as error:
                assert error.orig.sqlstate == "23514"
            else:
                raise AssertionError("档案回写失败必须回滚")
            assert owner.execute("SELECT status, cert_url FROM zg.certification WHERE certification_id=%s",
                                 (application_id,)).fetchone() == ("processing", None)
            assert owner.execute("SELECT (achievements).certifications IS NULL FROM zg.account "
                                 "WHERE account_id='student'").fetchone() == (True,)
            owner.execute("ALTER TABLE zg.account DROP CONSTRAINT fixture_block_issuance")
            with engine.begin() as writer:
                expected_ref = f"certificate-pdf:{artifact_id}.pdf"
                assert register_issuance(writer, application_id, artifact_id) == expected_ref
            with engine.begin() as writer:
                assert register_issuance(writer, application_id, artifact_id) == expected_ref
            assert owner.execute("""
                SELECT (personal).engineer_level, ((achievements).certifications[1]).certification_id,
                       cardinality((achievements).certifications), (achievements).badge_ids
                  FROM zg.account WHERE account_id='student'
            """).fetchone() == ("初阶", application_id, 1, ["badge"])
            after, _ = request(app, "GET", detail_path, 200, cookie=cookie)
            assert after["status"] == "passed"
            for field in ("department_review", "admin_review", "final_review_audit",
                          "previous_application_id", "material_refs"):
                assert after[field] == before[field], field
            listed, _ = request(app, "GET", PREFIX + "/certificates", 200, cookie=cookie)
            assert [item["certificate_id"] for item in listed["items"]] == [application_id]
            archive_bytes, headers = request(app, "POST", export_path, 200, body=body, cookie=cookie)
            assert headers[b"content-type"] == b"application/zip"
            with ZipFile(BytesIO(archive_bytes)) as archive:
                assert archive.namelist() == ["certificate-01.pdf"]
                assert archive.read("certificate-01.pdf") == pdf
            # 先签发高阶再补签中阶，档案等级应取已通过记录的最高值。
            for new_id, new_level in (("extra/high", "高阶"), ("extra/mid", "中阶")):
                owner.execute("""
                    INSERT INTO zg.certification (certification_id, student_id, level, status, admin_name)
                    VALUES (%s, 'student', %s, 'processing', '终审人')
                """, (new_id, new_level))
                new_artifact = uuid4()
                (Path(folder) / f"{new_artifact}.pdf").write_bytes(pdf)
                (Path(folder) / f"{new_artifact}.json").write_text(
                    json.dumps(facts | {"application_id": new_id, "level": new_level}), encoding="utf-8")
                with engine.begin() as writer:
                    register_issuance(writer, new_id, new_artifact)
                assert owner.execute("""
                    SELECT (personal).engineer_level, (achievements).badge_ids
                    FROM zg.account WHERE account_id = 'student'
                """).fetchone() == ("高阶", ["badge"])
            assert owner.execute("""
                SELECT ref.certification_id, ref.level, ref.granted
                FROM zg.account a CROSS JOIN LATERAL unnest((a.achievements).certifications) AS ref
                WHERE a.account_id = 'student'
                ORDER BY ref.certification_id
            """).fetchall() == [(application_id, "初阶", True), ("extra/high", "高阶", True), ("extra/mid", "中阶", True)]
        finally:
            os.environ.pop("CERTIFICATION_PDF_DIRECTORY", None)


if __name__ == "__main__":
    run_isolated(scenario)
    print("认证终审隔离 PostgreSQL 回归通过")
