"""在临时 PostgreSQL 集群中回归测试共享课程创建。

提供共享学习测试建表 SQL 和 ASGI JSON 请求助手。
"""

import asyncio
import json
import os
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4


from postgres_fixture import ROOT, migrate_auth, run_isolated, ORIGIN
from pydantic import SecretStr

from app.core.security import password_hasher

SCHEMA = """
CREATE SCHEMA admin_auth;
CREATE ROLE admin_login;
CREATE SCHEMA zg;
CREATE ROLE course_writer LOGIN;
CREATE TABLE zg.account (account_id text PRIMARY KEY);
INSERT INTO zg.account VALUES ('mapped');
CREATE TABLE zg.course (
  course_id text PRIMARY KEY, name text NOT NULL, description text, level text NOT NULL,
  status text NOT NULL, created_by text NOT NULL REFERENCES zg.account,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE zg.course_cohort (
  course_id text REFERENCES zg.course, cohort_id text NOT NULL, pos integer NOT NULL,
  PRIMARY KEY (course_id, cohort_id)
);
CREATE TABLE zg.chapter (
  course_id text REFERENCES zg.course, chapter_id text NOT NULL, pos integer NOT NULL,
  name text NOT NULL CHECK (name <> 'ROLLBACK'), no text NOT NULL, PRIMARY KEY (course_id, chapter_id),
  CONSTRAINT chapter_position UNIQUE (course_id, pos), CONSTRAINT test_conflict UNIQUE (name)
);
CREATE TABLE zg.task (course_id text, chapter_id text, task_id text, name text, no text, pos int,
  description text, estimated_minutes int, counts_toward_progress bool,
  requirement text DEFAULT 'required' CHECK (requirement IN ('required', 'optional')));
CREATE TABLE zg.course_material (course_id text, pos int, name text, oss_key text, url text);
GRANT USAGE ON SCHEMA zg TO course_writer;
GRANT SELECT(account_id) ON zg.account TO course_writer;
GRANT SELECT(course_id,name,description,status,level,updated_at) ON zg.course TO course_writer;
GRANT SELECT(course_id,cohort_id,pos) ON zg.course_cohort TO course_writer;
GRANT SELECT(course_id,chapter_id,name,no,pos) ON zg.chapter TO course_writer;
GRANT SELECT ON zg.task,zg.course_material TO course_writer;
GRANT INSERT(course_id,name,description,level,status,created_by,created_at,updated_at) ON zg.course TO course_writer;
GRANT INSERT(course_id,cohort_id,pos) ON zg.course_cohort TO course_writer;
GRANT INSERT(course_id,chapter_id,pos,name,no) ON zg.chapter TO course_writer;
"""
COURSES = "/api/auth/learning/courses"
BODY = {"name": " C 语言 ", "description": " 描述 ", "level": "初阶", "period": "2026-2027",
        "chapters": [{"name": "入门"}, {"name": "运算符"}, {"name": "分支与循环"}]}


def request(app, method, path, expected, *, body=None, cookie=b"", origin=ORIGIN, query_string=b""):
    """在进程内执行 ASGI 请求并检查状态码和禁止缓存响应头。

    Args:
        app: 待调用的 ASGI 应用。
        method: HTTP 方法。
        path: 请求路径。
        expected: 单个预期状态码或允许的状态码集合。
        body: 可序列化为 JSON 的请求数据，None 表示空正文。
        cookie: Cookie 头的字节值。
        origin: Origin 头的字节值，None 表示省略该头。
        query_string: 查询字符串的字节值。

    Returns:
        解析后的 JSON 或二进制响应体，以及字节响应头字典。无正文时响应体为 None。

    Raises:
        AssertionError: 状态码不符合预期或缓存控制头的值不是 no-store。
    """
    payload = b"" if body is None else json.dumps(body).encode()
    headers = [(b"content-type", b"application/json"), (b"cookie", cookie)]
    if origin is not None:
        headers.append((b"origin", origin))
    events = []

    async def receive():
        """返回包含完整请求正文的 ASGI 事件，并标记正文已结束。"""
        return {"type": "http.request", "body": payload, "more_body": False}

    async def send(event):
        """将应用发出的 ASGI 事件 event 追加到响应事件列表。"""
        events.append(event)

    asyncio.run(app({"type": "http", "method": method, "path": path, "headers": headers,
                     "query_string": query_string, "scheme": "http", "root_path": ""}, receive, send))
    status = events[0]["status"]
    response_headers = dict(events[0]["headers"])
    response_body = b"".join(event.get("body", b"") for event in events[1:])
    response = (json.loads(response_body) if response_headers.get(b"content-type") == b"application/json"
                else response_body or None)
    allowed_statuses = (expected,) if isinstance(expected, int) else expected
    assert status in allowed_statuses, (method, path, status, response)
    assert response_headers[b"cache-control"] == b"no-store"
    return response, response_headers


def run(db):
    """在临时库验证管理员身份归属、课程创建权限、回读及事务回滚。"""
    db.execute(SCHEMA)
    db.execute("INSERT INTO zg.account VALUES ('legacy-owner')")
    db.execute("""
        INSERT INTO zg.course (course_id, name, level, status, created_by, created_at, updated_at)
        VALUES ('legacy', '历史课程', '初阶', 'active', 'legacy-owner', now(), now())
    """)
    migration = (ROOT / "migrations/shared/course_admin_actor.sql").read_text(encoding="utf-8")
    db.execute(migration)
    db.execute(migration)
    legacy = db.execute("""
        SELECT created_by, created_by_admin_actor_id
        FROM zg.course WHERE course_id = 'legacy'
    """).fetchone()
    assert legacy == ("legacy-owner", None)
    rollback = (ROOT / "migrations/shared/course_admin_actor_rollback.sql").read_text(encoding="utf-8")
    db.execute(rollback)
    assert db.execute("SELECT to_regclass('zg.admin_actor')").fetchone() == (None,)
    assert db.execute("""
        SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'zg' AND table_name = 'course' AND column_name = 'created_by'
    """).fetchone() == ("NO",)
    db.execute(migration)
    legacy = db.execute("""
        SELECT created_by, created_by_admin_actor_id
        FROM zg.course WHERE course_id = 'legacy'
    """).fetchone()
    assert legacy == ("legacy-owner", None)
    db.execute("DELETE FROM zg.course WHERE course_id = 'legacy'")
    db.execute("CREATE ROLE course_reader LOGIN; GRANT USAGE ON SCHEMA zg TO course_reader; "
               "GRANT SELECT ON ALL TABLES IN SCHEMA zg TO course_reader")
    db.execute("""
        GRANT SELECT, INSERT ON zg.admin_actor TO course_writer;
        GRANT UPDATE (display_name, last_seen_at) ON zg.admin_actor TO course_writer;
        GRANT SELECT ON zg.admin_actor TO course_reader;
        GRANT INSERT (created_by_admin_actor_id) ON zg.course TO course_writer;
        GRANT SELECT (created_at, created_by_admin_actor_id) ON zg.course TO course_writer;
    """)
    migrate_auth()
    ids = {}
    for account, role in (("writer", "super_admin"), ("unmapped", "super_admin"), ("reader", "admin")):
        ids[account] = str(db.execute("""
            INSERT INTO admin_auth.admin_account (admin_account_id, name, account, password_hash, role)
            VALUES (%s,%s,%s,%s,%s) RETURNING admin_account_id
        """, (uuid4(), account, account, password_hasher.hash("test-only-password"), role)).fetchone()[0])
    from app.main import app

    def login(account):
        """用测试密码为账号 account 发起登录请求并返回响应 Cookie 的首段字节。"""
        _, headers = request(app, "POST", "/api/auth/login", 200,
                             body={"account": account, "password": "test-only-password"})
        return headers[b"set-cookie"].split(b";", 1)[0]

    writer, reader, unmapped = (login(account) for account in ("writer", "reader", "unmapped"))
    settings = app.state.settings
    for url, expected, error_type in (
        (None, "共享学习数据库尚未配置", "-"),
        (SecretStr("invalid-url-with-private-value"), "共享学习数据暂不可用", "ArgumentError"),
    ):
        with patch.object(settings, "learning_database_url", url), TestCase().assertLogs(
            "app.learning.diagnostics", level="WARNING",
        ) as logs:
            response, headers = request(app, "GET", COURSES, 503, cookie=reader)
        request_id = headers[b"x-request-id"].decode()
        assert response == {"detail": expected} and len(request_id) == 32
        line, = logs.output
        assert f"request_id={request_id}" in line and "operation=learning.read route=list_courses" in line, line
        assert "elapsed_ms=" in line and f"category=configuration error_type={error_type}" in line, line
        assert "private-value" not in line
    settings = app.state.settings
    settings.learning_course_write_enabled = False
    request(app, "POST", COURSES, 403, body=BODY, cookie=writer)
    settings.learning_course_write_enabled = True
    request(app, "POST", COURSES, 401, body=BODY)
    request(app, "POST", COURSES, 403, body=BODY, cookie=reader)
    request(app, "POST", COURSES, 403, body=BODY, cookie=writer, origin=None)
    request(app, "POST", COURSES, 403, body=BODY, cookie=writer, origin=b"http://wrong.test")
    for invalid in ({"name": " "}, {"name": "x" * 121}, {"description": "x" * 2001}, {"name": "a" + chr(0)},
                    {"period": "2027-2028"}, {"level": "invalid"}, {"created_by": "forged"},
                    {"chapters": [{"name": "n", "tasks": []}]}, {"chapters": [{"name": "n"}] * 101}):
        request(app, "POST", COURSES, 422, body=BODY | invalid, cookie=writer)
    assert db.execute("SELECT count(*) FROM zg.course").fetchone() == (0,)
    # 创建和回读使用两个真实角色，读取角色无写权限。
    write_url = os.environ['LEARNING_DATABASE_URL']
    settings.learning_database_url = SecretStr(write_url.replace('course_writer@', 'course_reader@'))
    settings.learning_course_write_database_url = SecretStr(write_url)
    settings.learning_course_write_enabled = True
    settings.production_strict = True
    # 独立编辑器的后续正文保存无法使用时，不能留下空课程或登记创建者。
    standalone = BODY | {"chapters": [], "require_course_version": True}
    request(app, "POST", COURSES, 503, cookie=writer, body=standalone)
    request(app, "POST", COURSES, 403, cookie=reader, body=standalone)
    assert db.execute("SELECT count(*) FROM zg.course").fetchone() == (0,)
    request(app, "POST", COURSES, 503, cookie=writer, body=BODY | {"chapters": [
        {"name": "first inserted chapter"}, {"name": "ROLLBACK"}
    ]})
    assert db.execute("SELECT count(*) FROM zg.admin_actor WHERE source_admin_id = %s",
                      (ids["writer"],)).fetchone() == (0,)
    created, _ = request(app, "POST", COURSES, 201, body=BODY, cookie=writer)
    cid = created["course_id"]
    assert (created["name"], created["description"], created["status"], created["level"], created["period"]) == (
        "C 语言", "描述", "active", "初阶", "2026-2027")
    assert [c["no"] for c in created["chapters"]] == ["01", "02", "03"]
    assert all(c["tasks"] == [] for c in created["chapters"])
    course_row = db.execute("""
        SELECT c.created_by, c.created_by_admin_actor_id, c.level,
               a.auth_mode, a.source_admin_id, a.display_name
        FROM zg.course c JOIN zg.admin_actor a ON a.admin_actor_id = c.created_by_admin_actor_id
        WHERE c.course_id = %s
    """, (cid,)).fetchone()
    assert course_row[0] is None and course_row[1]
    assert course_row[2:] == ("初阶", "local", ids["writer"], "writer")
    first_seen = db.execute("""
        SELECT first_seen_at, last_seen_at FROM zg.admin_actor WHERE admin_actor_id = %s
    """, (course_row[1],)).fetchone()
    from app.learning.course.storage import ensureAdminActor
    from app.learning.dependencies import learning_engine
    with learning_engine(write_url).begin() as connection:
        shared_actor_id = ensureAdminActor(
            connection, auth_mode="shared", source_admin_id=ids["writer"], display_name="writer",
        )
        assert ensureAdminActor(
            connection, auth_mode="shared", source_admin_id=ids["writer"], display_name="writer updated",
        ) == shared_actor_id
    assert shared_actor_id != course_row[1]
    assert db.execute("SELECT display_name FROM zg.admin_actor WHERE admin_actor_id = %s",
                      (shared_actor_id,)).fetchone() == ("writer updated",)
    local_actor = db.execute("""
        SELECT first_seen_at, last_seen_at, display_name
        FROM zg.admin_actor WHERE admin_actor_id = %s
    """, (course_row[1],)).fetchone()
    assert local_actor[0] == first_seen[0] and local_actor[1] >= first_seen[1]
    assert local_actor[2] == "writer"
    cohort = db.execute("SELECT cohort_id, pos FROM zg.course_cohort WHERE course_id=%s", (cid,)).fetchone()
    assert cohort == ("2026-2027", 1)
    detail, _ = request(app, "GET", f"{COURSES}/{cid}", 200, cookie=reader)
    assert len(detail["draft_revision"]) == 64
    assert {key: value for key, value in detail.items() if key != "draft_revision"} == {
        key: value for key, value in created.items() if key != "period"
    }
    page, _ = request(app, "GET", COURSES, 200, cookie=reader)
    assert page["items"][0]["course_id"] == cid
    request(app, "POST", COURSES, 409, body=BODY, cookie=writer)
    request(app, "POST", COURSES, 503, cookie=unmapped, body=BODY | {"chapters": [
        {"name": "first inserted chapter"}, {"name": "ROLLBACK"}
    ]})
    counts = db.execute("""SELECT (SELECT count(*) FROM zg.course),
        (SELECT count(*) FROM zg.course_cohort), (SELECT count(*) FROM zg.chapter)""").fetchone()
    assert counts == (1, 1, 3)
    assert db.execute("SELECT count(*) FROM zg.admin_actor WHERE source_admin_id = %s",
                      (ids["unmapped"],)).fetchone() == (0,)
    empty, _ = request(app, "POST", COURSES, 201, cookie=writer, body={
        "name": "空课程", "level": "高阶", "period": "2026-2027"})
    assert empty["chapters"] == [] and empty["chapter_count"] == 0

    # 开关已开但版本写连接缺失时仍应拒绝，配置齐备后允许独立编辑器开始保存。
    settings.learning_course_version_write_enabled = True
    settings.learning_course_version_write_database_url = None
    guarded = standalone | {
        "name": "带版本校验的独立课程",
        "client_request_id": "bc2b890f-1503-40e6-a92e-077534654b84",
    }
    request(app, "POST", COURSES, 503, cookie=writer, body=guarded)
    settings.learning_course_version_write_database_url = SecretStr(write_url)
    request(app, "POST", COURSES, 403, cookie=reader, body=guarded)
    initial, _ = request(app, "POST", COURSES, 201, cookie=writer, body=guarded)
    assert initial["name"] == guarded["name"]
    # 模拟服务端已经提交但第一次响应丢失，重试不重复写入。
    replay, _ = request(app, "POST", COURSES, 201, cookie=writer, body=guarded)
    assert replay == initial
    request(app, "POST", COURSES, 409, cookie=writer, body=guarded | {"name": "同键不同内容"})
    request(app, "POST", COURSES, 422, cookie=writer, body=guarded | {"client_request_id": "bad"})
    db.execute("UPDATE zg.course SET updated_at=clock_timestamp() WHERE course_id=%s", (initial["course_id"],))
    request(app, "POST", COURSES, 409, cookie=writer, body=guarded)
    assert db.execute("SELECT count(*) FROM zg.course WHERE name = %s", (guarded["name"],)).fetchone() == (1,)


if __name__ == "__main__":
    run_isolated(run)
    print("PASS shared course API auth, validation, readback, and rollback")
