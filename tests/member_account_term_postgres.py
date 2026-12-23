"""验证开户事务所需的真实任期触发器与数据库授权。"""

import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlencode
from unittest.mock import patch
from uuid import UUID, uuid4

import psycopg
from fastapi import FastAPI
from postgres_fixture import ROOT, run_isolated
from shared_course_create import request
from sqlalchemy.engine import make_url

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.core.security import password_hasher
from app.members.account_imports import router


GRANTS = """
CREATE ROLE member_fixture_writer LOGIN;
CREATE ROLE member_fixture_service LOGIN;
GRANT USAGE ON SCHEMA zg TO member_fixture_service;
GRANT SELECT (account_id, username, name, roles, password_hash, session_id)
    ON zg.service_account TO member_fixture_service;
GRANT UPDATE (session_id) ON zg.service_account TO member_fixture_service;
GRANT USAGE ON SCHEMA zg TO member_fixture_writer;
GRANT INSERT (account_id, login, personal, settings) ON zg.account TO member_fixture_writer;
GRANT INSERT (account_id, username, name, password_hash, roles) ON zg.service_account TO member_fixture_writer;
GRANT INSERT (term_id, account_id, kind, started_at, legacy_start_unknown) ON zg.account_term TO member_fixture_writer;
GRANT INSERT (service_account_id, student_id) ON zg.learning_student_identity TO member_fixture_writer;
-- 首次 INSERT 档案时，fill_account_collections 以调用方权限读取这些业务列。
GRANT SELECT (term_id, account_id, kind, department_at_start, started_at, ended_at) ON zg.account_term TO member_fixture_writer;
GRANT SELECT ON zg.teaching_assignment, zg.teaching_member, zg.head_member, zg.chapter,
    zg.account_chapter_state, zg.submission, zg.enrollment_data, zg.certification,
    zg.badge_award, zg.received_message TO member_fixture_writer;
"""


def load_term_fixture(owner):
    """在临时集群载入触发器快照和开户角色授权。

    Args:
        owner: 临时集群的初始化连接。
    """
    script = Path(__file__).with_name("member_account_term_fixture.sql")
    owner.execute(script.read_text(encoding="utf-8"))
    owner.execute(GRANTS)


def create_fixture_account(writer, member_id, login_id, password_hash, start_sql, *, binding_id):
    """写入一组测试开户记录，由调用者持有事务。

    Args:
        writer: 仅具备测试开户权限的连接。
        member_id: 虚构的成员标识。
        login_id: 培养账号的 UUID。
        password_hash: 临时测试数据使用的 Argon2id 哈希。
        start_sql: 测试内部限定的任期起点 SQL 表达式。
        binding_id: 要绑定的成员标识，可传不存在的值验证回滚。
    """
    assert start_sql in {"clock_timestamp()", "NULL", "clock_timestamp() + interval '1 hour'"}
    writer.execute("""
        INSERT INTO zg.account (account_id, login, personal, settings)
        VALUES (%s, ROW(%s, %s)::zg.acct_login,
            ROW('隔离学员', NULL, '测试学校', '测试专业', '2026', %s, '训练中', '未认定')::zg.acct_personal,
            ROW('light', 'standard', ROW(false, false, false, false)::zg.acct_notification_prefs)::zg.acct_settings)
    """, (member_id, member_id, password_hash, member_id))
    writer.execute("""
        INSERT INTO zg.service_account(account_id, username, name, password_hash, roles)
        VALUES (%s, %s, '隔离学员', %s, ARRAY['student'])
    """, (login_id, member_id, password_hash))
    writer.execute(f"""
        INSERT INTO zg.account_term (term_id, account_id, kind, started_at, legacy_start_unknown)
        VALUES (%s, %s, 'student', {start_sql}, false)
    """, (member_id + "-term", member_id))
    writer.execute("""
        INSERT INTO zg.learning_student_identity(service_account_id, student_id) VALUES (%s, %s)
    """, (login_id, binding_id))



def verify_service_login(owner, login_id, initial_secret, username="new-student"):
    """用培养 API 的真实 ASGI 路由登录并回读会话。

    Args:
        owner: 提供独占 Unix socket 地址的隔离连接。
        login_id: 成功开户的培养账号标识。
        initial_secret: 仅通过子进程 stdin 提交的虚构初始口令。
        username: 隔离培养账号登录名。
    """
    service = Path(__file__).resolve().parents[2] / "szumiee-service-api"
    python = Path(os.environ.get("MEMBER_FIXTURE_SERVICE_PYTHON", str(service / ".venv/bin/python"))).absolute()
    query = urlencode({"host": owner.info.host, "port": owner.info.port})
    env = {key: value for key, value in os.environ.items() if key not in {"PYTHONPATH", "PYTHONHOME"}}
    env.update(AUTH_MODE="shared", DATABASE_URL=f"postgresql://member_fixture_service@/postgres?{query}")
    script = """
import asyncio
from http.cookies import SimpleCookie
import json
import sys
from app.main import app

async def request(method, path, payload=None, cookie=None):
    headers = [(b'origin', b'http://127.0.0.1:5173'), (b'content-type', b'application/json')]
    if cookie:
        headers.append((b'cookie', cookie.encode()))
    events = []
    async def receive():
        return {'type': 'http.request', 'body': json.dumps(payload).encode(), 'more_body': False}
    async def send(event):
        events.append(event)
    await app({'type': 'http', 'method': method, 'path': path, 'headers': headers,
               'query_string': b'', 'scheme': 'http', 'root_path': ''}, receive, send)
    body = json.loads(b''.join(event.get('body', b'') for event in events[1:]))
    return events[0]['status'], events[0]['headers'], body

async def check(payload):
    identity = {'id': payload['id'], 'name': '隔离学员', 'role': 'student'}
    login = {'username': payload['username'], 'password': payload['initial_secret']}
    status, headers, body = await request('POST', '/api/auth/login', login)
    assert status == 200, status
    assert body == identity
    jar = SimpleCookie()
    for name, value in headers:
        if name == b'set-cookie':
            jar.load(value.decode())
    cookie, = [f'{key}={entry.value}' for key, entry in jar.items() if entry.value]
    status, _, body = await request('GET', '/api/auth/me', cookie=cookie)
    assert status == 200, status
    assert body == identity

asyncio.run(check(json.load(sys.stdin)))
    """
    subprocess.run([python, "-c", script], cwd=service, env=env, text=True, check=True,
                   input=json.dumps({"id": str(login_id), "initial_secret": initial_secret, "username": username}), timeout=15)


def scenario(owner):
    """验证真实触发器、事务回滚及开户角色的授权边界。

    Args:
        owner: 临时集群的初始化连接。
    """
    load_term_fixture(owner)
    with psycopg.connect(host=owner.info.host, port=owner.info.port, dbname=owner.info.dbname,
                         user="member_fixture_writer", autocommit=True) as writer:
        initial_secret = "fixture-" + uuid4().hex
        hashed = password_hasher.hash(initial_secret)
        for label, start, binding, error in (
            ("missing-start", "NULL", "missing-start", psycopg.errors.CheckViolation),
            ("future-start", "clock_timestamp() + interval '1 hour'", "future-start", psycopg.errors.CheckViolation),
            ("bad-binding", "clock_timestamp()", "missing", psycopg.errors.ForeignKeyViolation),
        ):
            try:
                with writer.transaction():
                    create_fixture_account(writer, label, uuid4(), hashed, start, binding_id=binding)
            except error:
                pass
            else:
                raise AssertionError(f"无效输入未触发回滚：{label}")
        for count in owner.execute("""
            SELECT (SELECT count(*) FROM zg.account), (SELECT count(*) FROM zg.service_account),
                (SELECT count(*) FROM zg.account_term), (SELECT count(*) FROM zg.learning_student_identity)
        """).fetchone():
            assert count == 0
        login_id = uuid4()
        with writer.transaction():
            create_fixture_account(writer, "new-student", login_id, hashed, "clock_timestamp()", binding_id="new-student")
        assert owner.execute("""
            SELECT a.roles, t.title, t.legacy_start_unknown, i.service_account_id
            FROM zg.account a JOIN zg.account_term t USING (account_id)
            JOIN zg.learning_student_identity i ON i.student_id = a.account_id
        """).fetchone() == (["student"], "学员", False, login_id)
        verify_service_login(owner, login_id, initial_secret)
        for denied in (
            "SELECT password_hash FROM zg.service_account",
            "SELECT login FROM zg.account",
            "UPDATE zg.service_account SET password_hash = NULL",
            "DELETE FROM zg.account_term",
        ):
            try:
                writer.execute(denied)
            except psycopg.errors.InsufficientPrivilege:
                pass
            else:
                raise AssertionError("开户角色获得了额外授权")
    verify_confirm_endpoint(owner)


def verify_confirm_endpoint(owner):
    """使用真实任期夹具验证 A07/A08 和培养端回读。"""
    owner.execute("""
        CREATE ROLE member_account_import_writer LOGIN;
        CREATE ROLE member_fixture_reader LOGIN;
        ALTER TABLE zg.account ADD COLUMN IF NOT EXISTS camp_periods integer[] DEFAULT '{}';
        UPDATE zg.account SET camp_periods = '{2026}';
        GRANT SELECT (camp_periods) ON zg.account TO member_fixture_reader;
        GRANT USAGE ON SCHEMA zg TO member_fixture_reader;
        GRANT SELECT (username, personal) ON zg.account TO member_fixture_reader;
        GRANT SELECT (username) ON zg.service_account TO member_fixture_reader;
    """)
    for migration in ("member_account_username_unique.sql", "member_account_imports.sql", "member_import_camp.sql"):
        owner.execute((ROOT / "migrations/shared" / migration).read_text(encoding="utf-8"))
    base = make_url(os.environ["DATABASE_URL"])
    reader_url = base.set(username="member_fixture_reader").render_as_string()
    writer_url = base.set(username="member_account_import_writer").render_as_string()
    app = FastAPI()
    app.state.settings = Settings(auth_mode="shared", learning_database_url=reader_url)
    app.include_router(router)
    actor = Identity(id="super-a", name="测试管理员", role="super_admin")
    app.dependency_overrides[current_admin] = lambda: actor
    preview_path = "/api/auth/member-account-imports/preview"
    confirm_path = "/api/auth/member-account-imports/confirm"
    fresh = {"name": "隔离学员", "school": "测试学校", "major": "测试专业", "grade": "2026",
             "student_number": "011", "username": "via-http"}
    with patch.dict(os.environ, {"ADMIN_MEMBER_ACCOUNT_IMPORT_ENABLED": "true",
                                 "ADMIN_MEMBER_ACCOUNT_IMPORT_DATABASE_URL": writer_url}):
        draft, _ = request(app, "POST", preview_path, 200, body={"rows": [{**fresh, "name": ""}, fresh]})
        assert not draft["valid"] and not draft["can_confirm"]
        bad = {**fresh, "name": "", "username": "invalid", "student_number": "999"}
        request(app, "POST", preview_path, 422, body={"rows": [fresh], "affiliation": "camp"})
        request(app, "POST", preview_path, 422, body={"rows": [fresh], "affiliation": "camp", "camp_year": 2099})
        draft, _ = request(app, "POST", preview_path, 200, body={
            "rows": [bad, fresh], "affiliation": "camp", "camp_year": 2026})
        assert not draft["valid"] and draft["can_confirm"]
        assert owner.execute("SELECT count(*) FROM zg.service_account").fetchone() == (1,)
        command = {"preview_id": draft["preview_id"], "idempotency_key": str(uuid4())}
        request(app, "POST", confirm_path, 409, body=command)
        command["skip_invalid"] = True
        request(app, "POST", confirm_path, 403, origin=None, body=command)
        actor = Identity(id="super-b", name="第二位测试管理员", role="super_admin")
        request(app, "POST", confirm_path, 404, body=command)
        actor = Identity(id="super-a", name="测试管理员", role="super_admin")
        owner.execute("""
            ALTER TABLE zg.learning_student_identity ADD CONSTRAINT test_binding_rollback CHECK (false) NOT VALID
        """)
        request(app, "POST", confirm_path, 503, body=command)
        assert owner.execute("""
            SELECT (SELECT count(*) FROM zg.account), (SELECT count(*) FROM zg.service_account),
                (SELECT count(*) FROM zg.account_term), (SELECT count(*) FROM zg.learning_student_identity)
        """).fetchone() == (1, 1, 1, 1)
        owner.execute("ALTER TABLE zg.learning_student_identity DROP CONSTRAINT test_binding_rollback")
        created, _ = request(app, "POST", confirm_path, 200, body=command)
        assert created["result"] == "created" and created["batch_id"] == draft["preview_id"]
        item, = created["items"]
        assert item["username"] == fresh["username"] and item["row_number"] == 2
        verify_service_login(owner, UUID(item["service_account_id"]), item["initial_password"], item["username"])
        assert owner.execute("SELECT camp_periods FROM zg.account WHERE username=%s", (item["username"],)).fetchone()[0] == [2026]
        replay, _ = request(app, "POST", confirm_path, 200, body=command)
        assert replay["result"] == "replayed"
        assert replay["items"] == [{key: value for key, value in item.items() if key != "initial_password"}]
        assert owner.execute("""
            SELECT rows IS NULL, NOT jsonb_path_exists(receipt, '$[*].initial_password')
            FROM zg.admin_member_account_import
        """).fetchone() == (True, True)
        request(app, "POST", confirm_path, 409, body={**command, "idempotency_key": str(uuid4())})
        fresh2 = {**fresh, "username": "via-http-2", "student_number": "012"}
        draft2, _ = request(app, "POST", preview_path, 200, body={"rows": [fresh2]})
        request(app, "POST", confirm_path, 409, body={**command, "preview_id": draft2["preview_id"]})
        owner.execute("UPDATE zg.admin_member_account_import SET expires_at = now() WHERE preview_id = %s",
                      (draft2["preview_id"],))
        request(app, "POST", confirm_path, 409, body={"preview_id": draft2["preview_id"],
                                                       "idempotency_key": str(uuid4())})
    request(app, "POST", confirm_path, 403, body=command)


if __name__ == "__main__":
    run_isolated(scenario)
    print("成员开户真实任期触发器、末步回滚、最小权限及培养登录通过")

