"""在临时 PostgreSQL 集群中回归测试路线名单改派、发布与草稿快照隔离。

通过实际学员行锁验证同时改派同一学员时的并发冲突。
"""

from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime
import json
import os
import subprocess
from threading import Event
from time import monotonic, sleep
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from postgres_fixture import ORIGIN, ROOT, migrate_auth, run_isolated
from shared_course_create import SCHEMA, password_hasher, request
from shared_route_draft import PERIOD, ROUTES, ROUTE_SCHEMA, stage

ACCOUNTS = """
ALTER TABLE zg.account
  ADD COLUMN username text,
  ADD COLUMN name text,
  ADD COLUMN roles text[],
  ADD COLUMN personal jsonb,
  ADD COLUMN camp_periods integer[];
CREATE TABLE zg.account_term (account_id text, kind text, ended_at timestamptz);
CREATE TABLE zg.admin_camp_group (leader_account_id text);
CREATE TABLE zg.member_identity (account_id text PRIMARY KEY, school text, department text);
"""
WRITABLE_ROUTE = """
ALTER TABLE zg.account ADD COLUMN route_id text REFERENCES zg.route;
GRANT UPDATE (route_id) ON zg.account TO course_writer;
"""
GENERATED_ROUTE = """
CREATE TYPE zg.acct_learning_course AS (course_id text);
CREATE TYPE zg.acct_learning AS (courses zg.acct_learning_course[], route_id text);
ALTER TABLE zg.account
  ADD COLUMN learning zg.acct_learning,
  ADD COLUMN route_id text GENERATED ALWAYS AS ((learning).route_id) STORED
      REFERENCES zg.route DEFERRABLE INITIALLY DEFERRED;
GRANT SELECT (learning), UPDATE (learning) ON zg.account TO course_writer;

-- 以固定的课程记录模拟共享库重建 learning 的触发器，并检查收到的课程字段。
CREATE FUNCTION zg.fill_account_collections() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    study zg.acct_learning;
BEGIN
    study := ROW(ARRAY[ROW(NEW.account_id || '_course')::zg.acct_learning_course],
                 (NEW.learning).route_id)::zg.acct_learning;
    IF TG_OP = 'UPDATE' AND (NEW.learning).courses IS DISTINCT FROM study.courses THEN
        RAISE EXCEPTION 'learning.courses changed before the trigger';
    END IF;
    NEW.learning := study;
    RETURN NEW;
END;
$$;
CREATE TRIGGER fill_account_collections BEFORE INSERT OR UPDATE OF learning ON zg.account
FOR EACH ROW EXECUTE FUNCTION zg.fill_account_collections();
"""
GRANTS = """
GRANT SELECT (username, name, roles, route_id, personal, camp_periods, account_id) ON zg.account TO course_writer;
GRANT SELECT ON zg.account_term TO course_writer;
GRANT SELECT ON zg.admin_camp_group TO course_writer;
GRANT SELECT ON zg.member_identity TO course_writer;
GRANT SELECT ON zg.learning_student_identity TO course_writer;
GRANT SELECT, INSERT, UPDATE ON zg.learning_route_release TO course_writer;
"""


SERVICE_ROUTE_CHECK = r'''
import asyncio
import json
import os
import sys
from uuid import UUID
from app.core.security import COOKIE_NAME, create_token
from app.main import app


async def read_routes(account_id, expected_status=200):
    """以临时库中的学员会话调用培养端路线入口。"""
    headers = []
    if account_id:
        token = create_token(UUID(int=account_id), UUID(int=account_id + 10), os.environ['JWT_SECRET'])
        headers.append((b'cookie', f'{COOKIE_NAME}={token}'.encode()))
    events = []

    async def receive():
        return {'type': 'http.request', 'body': b'', 'more_body': False}

    async def send(event):
        events.append(event)

    await app(dict(type='http', method='GET', path='/api/learning/routes', headers=headers,
                   root_path='', query_string=b'', scheme='http'), receive, send)
    assert events[0]['status'] == expected_status, events
    return json.loads(b''.join(event.get('body', b'') for event in events[1:]))


async def scenario():
    route_id, courses = json.loads(sys.argv[1])
    await read_routes(None, 401)
    assert (await read_routes(2))['routes'] == []
    bound = (await read_routes(1))['routes']
    assert len(bound) == 1 and bound[0]['route_id'] == route_id
    assert bound[0]['stages'][0]['courses'] == courses


asyncio.run(scenario())
'''


def verify_service_route(db, route_id, courses):
    """验证培养端以数据库中的学员会话回读同一份快照。

    Args:
        db: 临时数据库的初始化连接。
        route_id: 学员当前分配的已发布路线编号。
        courses: 培养端应读回的课程名称和版本。
    """
    socket = urlencode({'host': db.info.host, 'port': db.info.port})
    service = ROOT.parent / 'szumiee-service-api'
    env = {key: value for key, value in os.environ.items() if key not in {'PYTHONPATH', 'PYTHONHOME'}}
    env.update(AUTH_MODE='shared', DATABASE_URL=f'postgresql://route_reader@/postgres?{socket}')
    subprocess.run([service / '.venv/bin/python', '-c', SERVICE_ROUTE_CHECK, json.dumps([route_id, courses])],
                   cwd=service, env=env, check=True, timeout=15)


def race_reassignments(db, first_request, second_request):
    """并发执行两笔改派，确认第二笔等待第一笔持有的 PostgreSQL 行锁。

    临时替换加锁函数以协调两个线程，检查阻塞关系后放行首笔请求。

    Args:
        db: 用于查询 PostgreSQL 会话阻塞关系的数据库连接。
        first_request: 先取得学员行锁的无参请求回调。
        second_request: 随后尝试取得同一行锁的无参请求回调。

    Returns:
        按回调传入顺序排列的两个请求结果。

    Raises:
        AssertionError: 未观察到预期的阻塞关系，或首笔请求等待放行超时。
        TimeoutError: 等待请求线程上报会话号或返回结果超时。
    """
    from app.learning.route import distribution

    lock_assignments = distribution.lock_student_assignments
    holder_pid = Future()
    waiter_pid = Future()
    release_holder = Event()

    def observe_lock(connection, ids):
        """记录加锁请求的 PostgreSQL 会话号，并暂停先取得行锁的请求直至放行。

        Args:
            connection: 当前改派事务的数据库连接。
            ids: 待加锁的学员 ID。

        Returns:
            原加锁函数返回的学员分配数据。
        """
        pid = connection.exec_driver_sql("SELECT pg_backend_pid()").scalar_one()
        if holder_pid.done():
            waiter_pid.set_result(pid)
            return lock_assignments(connection, ids)
        assignments = lock_assignments(connection, ids)
        # 首笔请求已取得真实学员行锁，此时让第二笔进入同一行的加锁查询。
        holder_pid.set_result(pid)
        assert release_holder.wait(timeout=15), "首笔改派等待释放超时"
        return assignments

    with (
        patch.object(distribution, "lock_student_assignments", observe_lock),
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        first = pool.submit(first_request)
        try:
            holder = holder_pid.result(timeout=5)
            second = pool.submit(second_request)
            waiter = waiter_pid.result(timeout=5)
            assert holder != waiter
            deadline = monotonic() + 3
            while True:
                blockers, = db.execute("SELECT pg_blocking_pids(%s)", (waiter,)).fetchone()
                if holder in blockers:
                    break
                if second.done():
                    raise AssertionError(("第二笔改派未等待首笔请求的学员行锁", second.result()))
                assert monotonic() < deadline, "未观察到两笔改派的 PostgreSQL 锁竞争"
                sleep(0.01)
        finally:
            release_holder.set()
        return first.result(timeout=10), second.result(timeout=10)


def run(db, *, generated=False):
    """在临时库中验证分发、发布、快照隔离以及并发改派冲突。

    Args:
        db: 用于建表、准备数据和核查写入副作用的临时库连接。
        generated: 是否使用共享库的复合字段和存储生成列。
    """
    db.execute(SCHEMA + ROUTE_SCHEMA + ACCOUNTS + (GENERATED_ROUTE if generated else WRITABLE_ROUTE))
    db.execute((ROOT / "migrations/shared/route_distribution.sql").read_text(encoding="utf-8"))
    db.execute(GRANTS)
    migrate_auth()
    from app.core.config import Settings
    from app.learning.permissions import course_write_settings
    from app.main import app

    # 第二个场景复用已导入的应用，重新读取当前临时集群的连接配置。
    app.state.settings = Settings()
    cookies = {}
    for account, role in (("writer", "super_admin"), ("reader", "admin")):
        admin_id = uuid4()
        db.execute("""
            INSERT INTO admin_auth.admin_account (admin_account_id, name, account, password_hash, role)
            VALUES (%s,%s,%s,%s,%s)
        """, (admin_id, account, account, password_hasher.hash("test-only-password"), role))
        _, headers = request(app, "POST", "/api/auth/login", 200,
                             body={"account": account, "password": "test-only-password"})
        cookies[account] = headers[b"set-cookie"].split(b";", 1)[0]
        if account == "writer":
            os.environ["LEARNING_COURSE_CREATOR_MAP"] = json.dumps({str(admin_id): "mapped"})

    course_write_settings.cache_clear()

    def api(method, path, status=200, body=None, *, role="writer", origin=ORIGIN, query=b""):
        """以指定管理员身份执行路线分发相关的 JSON 请求。

        Args:
            method: HTTP 方法。
            path: 请求路径。
            status: 预期 HTTP 状态码。
            body: 可序列化为 JSON 的请求数据。
            role: 用于取登录 Cookie 的账号别名，未知别名按未登录处理。
            origin: 请求的 Origin 头值。
            query: 查询字符串的字节值。

        Returns:
            解码后的 JSON 响应体，响应无正文时为 None。
        """
        return request(app, method, path, status, body=body, cookie=cookies.get(role, b""),
                       origin=origin, query_string=query)[0]

    def roster(route):
        """以只读管理员身份请求路线 route 的接收人接口，返回名单响应。"""
        return api("GET", f"{ROUTES}/{route}/recipients", role="reader")

    def student_ids(roster_response):
        """按响应中的顺序提取名单或搜索结果 roster_response 里的学员 ID 列表。"""
        return [student["student_id"] for student in roster_response["students"]]

    def assign(route, selected, expected, revision, status=200, **kw):
        """提交路线接收名单写入请求，成功时更新学员的路线分配。

        Args:
            route: 目标路线 ID。
            selected: 提交的新名单中的学员 ID。
            expected: 待确认改派的学员 ID 到预期原路线 ID 的映射。
            revision: 预期的当前名单版本。
            status: 预期 HTTP 状态码。
            **kw: 转发给 api 的请求选项，如 origin。

        Returns:
            更新后的名单或错误响应。
        """
        return api("PUT", f"{ROUTES}/{route}/recipients", status, {
            "student_ids": selected, "expected_assignments": expected, "expected_revision": revision,
        }, **kw)

    def publish(route, draft, recipients, status=200):
        """用草稿和名单版本发起发布请求，成功时写入发布快照。

        Args:
            route: 要发布的路线 ID。
            draft: 提供草稿更新时间的草稿响应。
            recipients: 提供名单版本的接收人响应。
            status: 预期 HTTP 状态码。

        Returns:
            带发布信息的名单响应或错误响应。
        """
        return api("POST", f"{ROUTES}/{route}/publish", status, {
            "expected_updated_at": draft["updated_at"], "expected_revision": recipients["revision"],
        })

    def release(route):
        """查询路线 route 的发布记录，返回快照、已发布草稿更新时间和发布时间的元组。
        未找到记录时返回 None。
        """
        return db.execute("""
            SELECT snapshot, published_updated_at, published_at
            FROM zg.learning_route_release WHERE route_id = %s
        """, (route,)).fetchone()

    body = {"name": "第一版路线", "description": "第一版说明", "period": PERIOD,
            "stages": [stage("初阶", "b", "a")]}
    target_draft = api("POST", ROUTES, 201, body)
    target = target_draft["route_id"]
    source = api("POST", ROUTES, 201, body | {"name": "原分配路线"})["route_id"]
    route_column = "learning" if generated else "route_id"
    route_value = "ROW(NULL, %s)::zg.acct_learning" if generated else "%s"
    db.execute(f"""
        INSERT INTO zg.account (account_id, username, name, roles, {route_column}) VALUES
            ('s1', 'Learner1', '甲学员', ARRAY['student'], {route_value}),
            ('s2', 'Learner2', '乙学员', ARRAY['student'], {route_value}),
            ('staff', 'LearnerStaff', '工作人员', ARRAY['admin'], {route_value}),
            ('member', 'MemberMgmt', '兼任部长成员', ARRAY['mgmt'], {route_value}),
            ('student3', 'Learner3', '带身份学员', ARRAY['student'], {route_value})
    """, (source, None, source, None, None))
    db.execute("""
        INSERT INTO zg.account_term VALUES
            ('s1','student',NULL),('s2','student',NULL),('member','department_head',NULL),
            ('student3','student',NULL),('student3','ta',NULL)
    """)
    db.execute("INSERT INTO zg.member_identity VALUES ('student3','深圳大学','工程部')")
    db.execute("UPDATE zg.account SET camp_periods='{2025,2026,2026}' WHERE account_id='s2'")
    db.execute("INSERT INTO zg.admin_camp_group VALUES ('s2')")
    db.execute("INSERT INTO zg.account_term VALUES ('s2','ta',now())")

    def courses():
        """读取所有账号的课程子字段，确认复合字段的其他成员未变化。"""
        return db.execute("""
            SELECT account_id, to_jsonb((learning).courses) FROM zg.account ORDER BY account_id
        """).fetchall()

    initial_courses = courses() if generated else None
    if generated:
        assert dict(initial_courses) == {"mapped": None} | {
            account_id: [{"course_id": account_id + "_course"}]
            for account_id in ("s1", "s2", "staff", "member", "student3")
        }
    db.execute("INSERT INTO zg.learning_student_identity VALUES (%s, 's1')", (uuid4(),))
    db.execute("INSERT INTO zg.learning_student_identity VALUES (%s, 's2')",
               ('00000000-0000-0000-0000-000000000001',))

    # 仅搜索学员，并展示绑定状态和候选人确认改派所需的原路线。
    search = "/api/auth/learning/students"
    api("GET", search, 403, role="reader", query=b"q=learner")
    found = api("GET", search, query=b"q=learner")
    assert student_ids(found) == ["s1", "s2", "student3"]
    default_candidates = api("GET", search)
    assert student_ids(default_candidates) == ["s1", "s2", "student3", "member"]
    assert default_candidates["students"][2]["school"] == "深圳大学"
    camp = default_candidates["students"][1]
    assert camp["department"] == "2026 年训练营"
    assert camp["camp_departments"] == ["2026 年训练营", "2025 年训练营"]
    assert camp["identities"] == ["camp_leader", "student"]
    assert default_candidates["students"][2]["department"] == "工程部"
    assert default_candidates["students"][2]["identities"] == ["student", "ta"]
    first_page = api("GET", search, query=b"limit=2")
    assert student_ids(first_page) == ["s1", "s2"] and first_page["next_offset"] == 2
    second_page = api("GET", search, query=b"offset=2&limit=2")
    assert student_ids(second_page) == ["student3", "member"] and second_page["next_offset"] is None
    assert found["students"][0] == {
        "student_id": "s1", "account": "Learner1", "name": "甲学员", "linked": True,
        "route_id": source, "route_name": "原分配路线",
        "school": None, "grade": None, "department": None, "identities": ["student"], "camp_departments": [],
    }
    source_before = roster(source)
    before = roster(target)
    assert student_ids(source_before) == ["s1"] and student_ids(before) == []
    assert before["published_at"] is None and before["published_updated_at"] is None

    # 未发布路线不能接收改派。失败的多学员写入不得部分提交。
    assign(target, ["s1", "s2"], {"s1": source, "s2": None}, before["revision"], 409)
    assert roster(source) == source_before and roster(target) == before
    assign(target, ["s2"], {}, before["revision"], 422)
    assign(target, ["s2"], {"s2": None}, before["revision"], 403, origin=b"https://wrong.test")
    assert assign("missing", ["s2"], {"s2": None}, before["revision"], 404)["detail"] == "路线不存在"
    assign(target, ["missing"], {"missing": None}, before["revision"], 409)
    first_roster = assign(target, ["s2"], {"s2": None}, before["revision"])
    assert student_ids(first_roster) == ["s2"] and first_roster["revision"] != before["revision"]

    # 发布同时检查草稿版本和名单版本。第一份快照保持课程顺序。
    publish(target, target_draft, before, 409)
    assert release(target) is None
    first = publish(target, target_draft, first_roster)
    snapshot_v1 = {"name": body["name"], "description": body["description"], "stages": [{
        "name": "初阶", "courses": [{"course_id": "b", "name": "b"}, {"course_id": "a", "name": "a"}],
    }]}
    first_release = release(target)
    assert first["published_updated_at"] == target_draft["updated_at"]
    assert first_release == (snapshot_v1, datetime.fromisoformat(first["published_updated_at"]),
                             datetime.fromisoformat(first["published_at"]))

    db.execute("""
        CREATE ROLE route_reader LOGIN;
        CREATE TABLE zg.service_account (account_id uuid PRIMARY KEY, name text, roles text[], session_id uuid);
        INSERT INTO zg.service_account SELECT lpad(to_hex(n), 32, '0')::uuid, '学员',
            ARRAY['student'], lpad(to_hex(n + 10), 32, '0')::uuid FROM generate_series(1,2) AS n;
        GRANT USAGE ON SCHEMA zg TO route_reader;
        GRANT SELECT (account_id, name, roles, session_id) ON zg.service_account TO route_reader;
        GRANT SELECT (account_id, route_id, roles) ON zg.account TO route_reader;
        GRANT SELECT ON zg.learning_student_identity, zg.learning_route_release TO route_reader;
    """)
    verify_service_route(db, target, [{"name": "b"}, {"name": "a"}])

    # 拒绝编辑期间已变化的分配。确认改派后，源名单立即变化，现有发布内容不变。
    assign(target, ["s1", "s2"], {"s1": None}, first["revision"], 409)
    assert roster(source) == source_before and roster(target) == first
    moved = assign(target, ["s1", "s2"], {"s1": source}, first["revision"])
    assert student_ids(moved) == ["s1", "s2"] and moved["revision"] != first["revision"]
    assert student_ids(roster(source)) == []
    assert all(student["route_id"] == target for student in moved["students"])
    assert db.execute("SELECT route_id FROM zg.account WHERE account_id='staff'").fetchone() == (source,)
    assign(source, ["s1"], {"s1": target}, source_before["revision"], 409)
    assert release(target) == first_release

    second_draft = api("PUT", f"{ROUTES}/{target}/draft", body={
        "name": "第二版路线", "period": PERIOD, "expected_updated_at": target_draft["updated_at"],
        "stages": [stage("高阶", "c")],
    })
    assert second_draft["updated_at"] != target_draft["updated_at"] and second_draft["status"] == "draft"
    assert api("GET", f"{ROUTES}/{target}", role="reader") == second_draft
    after_edit = roster(target)
    assert after_edit == moved | {
        "students": [student | {"route_name": second_draft["name"]} for student in moved["students"]],
    }
    assert release(target) == first_release
    publish(target, target_draft, moved, 409)  # 名单版本正确，只有草稿版本过期。
    publish(target, second_draft, first, 409)  # 草稿版本正确，只有名单版本过期。
    assert release(target) == first_release

    db.execute((ROOT / "migrations/shared/admin_course_versions.sql").read_text(encoding="utf-8"))
    db.execute("GRANT SELECT ON zg.admin_course_version TO course_writer")
    original_version = "00000000-0000-4000-8000-000000000001"
    db.execute("""
        INSERT INTO zg.admin_course_version
            (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
        VALUES ('c', %s, 1, repeat('a', 64), '课程发布一版', '{}', 'fixture');
    """, (original_version,))
    second = publish(target, second_draft, moved)
    snapshot_v2 = {"name": "第二版路线", "description": "", "stages": [{
        "name": "高阶", "courses": [{"course_id": "c", "name": "课程发布一版", "course_version_id": original_version}],
    }]}
    assert second["published_updated_at"] == second_draft["updated_at"]
    assert release(target) == (snapshot_v2, datetime.fromisoformat(second["published_updated_at"]),
                               datetime.fromisoformat(second["published_at"]))
    db.execute("""
        INSERT INTO zg.admin_course_version
            (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
        VALUES ('c', '00000000-0000-4000-8000-000000000002', 2, repeat('b', 64), '课程发布二版', '{}', 'fixture');
    """)
    assert release(target)[0] == snapshot_v2
    preview = api("GET", f"{ROUTES}/{target}/release", role="reader")
    assert preview["snapshot"] == snapshot_v2
    verify_service_route(db, target, [{"name": "课程发布一版", "course_version_id": original_version}])
    assert db.execute("SELECT count(*) FROM zg.learning_route_release").fetchone() == (1,)
    assert roster(target) == second and student_ids(second) == ["s1", "s2"]

    # 明确采用旧版本后，即使新版本已存在，重新发布也使用旧版本。
    pin_migration = (ROOT / "migrations/shared/admin_route_course_version.sql").read_text(encoding="utf-8")
    db.execute(pin_migration)
    db.execute(pin_migration)
    draft_body = {"name": "第二版路线", "period": PERIOD, "expected_updated_at": second_draft["updated_at"]}
    invalid = stage("高阶", "c")
    invalid["courses"][0]["course_version_id"] = "00000000-0000-4000-8000-000000000999"
    api("PUT", f"{ROUTES}/{target}/draft", 422, draft_body | {"stages": [invalid]})
    valid = stage("高阶", "c")
    valid["courses"][0]["course_version_id"] = original_version
    pinned = api("PUT", f"{ROUTES}/{target}/draft", body=draft_body | {"stages": [valid]})
    assert pinned["stages"][0]["courses"][0] == {
        "course_id": "c", "name": "课程发布一版", "pos": 1,
        "course_version_id": original_version, "course_version_number": 1,
    }
    second_draft = api("PUT", f"{ROUTES}/{target}/draft", body=draft_body | {
        "expected_updated_at": pinned["updated_at"], "stages": [stage("高阶", "c")],
    })
    assert second_draft["stages"][0]["courses"] == pinned["stages"][0]["courses"]
    second = publish(target, second_draft, roster(target))
    assert release(target)[0] == snapshot_v2

    # 撤销名单即时生效，且不会重写第二版快照。
    second_release = release(target)
    removed = assign(target, ["s2"], {}, second["revision"])
    assert student_ids(removed) == ["s2"] and release(target) == second_release
    assert db.execute("SELECT route_id FROM zg.account WHERE account_id='s1'").fetchone() == (None,)

    if generated:
        assert courses() == initial_courses

    # 两个已发布的目的路线各用自己的名单版本，同时确认同一学员仍在原路线。
    alternate_draft = api("POST", ROUTES, 201, body | {"name": "另一目的路线"})
    alternate = alternate_draft["route_id"]
    alternate_before = publish(alternate, alternate_draft, roster(alternate))
    assignment = "learning.route_id" if generated else "route_id"
    db.execute(f"UPDATE zg.account SET {assignment} = %s WHERE account_id = 's1'", (source,))
    assert student_ids(roster(source)) == ["s1"]
    assert student_ids(roster(target)) == ["s2"]
    assert student_ids(alternate_before) == []

    winner, conflict = race_reassignments(
        db,
        lambda: assign(target, ["s1", "s2"], {"s1": source}, removed["revision"]),
        lambda: assign(alternate, ["s1"], {"s1": source}, alternate_before["revision"], 409),
    )
    assert conflict["detail"] == "学员当前路线已变化，请重新读取并确认"
    assert student_ids(roster(source)) == []
    assert roster(target) == winner and student_ids(winner) == ["s1", "s2"]
    assert winner["revision"] != removed["revision"]
    assert roster(alternate) == alternate_before
    assert db.execute("SELECT route_id FROM zg.account WHERE account_id='s1'").fetchone() == (target,)

    if generated:
        assert courses() == initial_courses
        # 模拟触发器跳过一个更新。另一个学员的撤销必须一同回滚。
        db.execute("""
            CREATE FUNCTION zg.skip_s1() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                RETURN NULL;
            END;
            $$;
            CREATE TRIGGER skip_s1 BEFORE UPDATE OF learning ON zg.account
            FOR EACH ROW WHEN (OLD.account_id = 's1') EXECUTE FUNCTION zg.skip_s1();
        """)
        assign(target, [], {}, winner["revision"], 503)
        assert roster(target) == winner and release(target) == second_release
        assert courses() == initial_courses
        db.execute("DROP TRIGGER skip_s1 ON zg.account")

        # 同一复合类型的未知生成表达式只禁用改派，读名单和发布照常执行。
        db.execute("""
            ALTER TABLE zg.account DROP COLUMN route_id;
            ALTER TABLE zg.account ADD COLUMN route_id text
                GENERATED ALWAYS AS (COALESCE((learning).route_id, NULL::text)) STORED;
            GRANT SELECT (route_id) ON zg.account TO course_writer;
        """)
        assert roster(target) == winner
        assign(target, [], {}, winner["revision"], 503)
        assert roster(target) == winner and release(target) == second_release
        assert courses() == initial_courses
        assert publish(target, second_draft, winner)["revision"] == winner["revision"]


if __name__ == "__main__":
    run_isolated(run, route_write=True)
    print("PASS writable route_id: roster reassignment, concurrent locks, publish checks and release snapshots")
    run_isolated(lambda db: run(db, generated=True), route_write=True)
    print("PASS generated route_id: writable-mode scenarios, course preservation, rollback and fail-closed checks")
