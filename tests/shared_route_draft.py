"""在临时 PostgreSQL 集群中回归测试共享路线草稿接口。

覆盖权限开关、阶段和课程校验、并发版本冲突及写入回滚。
"""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4


from postgres_fixture import migrate_auth, run_isolated
from app.core.security import password_hasher
from shared_course_create import COURSES, ORIGIN, SCHEMA, request

ROUTES = "/api/auth/learning/routes"
CAPABILITIES = "/api/auth/learning/capabilities"
PERIOD = "2026-2027"
ROUTE_SCHEMA = """
CREATE TABLE zg.route (
  route_id text PRIMARY KEY, period text NOT NULL, name text NOT NULL, description text,
  level text NOT NULL, status text NOT NULL, created_by text NOT NULL REFERENCES zg.account,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, UNIQUE (route_id, period)
);
CREATE TABLE zg.route_stage (
  route_id text NOT NULL, period text NOT NULL, stage_id text NOT NULL,
  level text NOT NULL CHECK (level IN ('初阶', '中阶', '高阶')),
  PRIMARY KEY (route_id, period, stage_id), UNIQUE (route_id, period, level),
  FOREIGN KEY (route_id, period) REFERENCES zg.route (route_id, period)
);
CREATE TABLE zg.route_course (
  route_id text NOT NULL, period text NOT NULL, pos integer NOT NULL,
  course_id text NOT NULL, stage_id text NOT NULL, stage_pos integer NOT NULL CHECK (stage_pos > 0),
  PRIMARY KEY (route_id, pos), UNIQUE (route_id, period, stage_id, stage_pos) DEFERRABLE,
  FOREIGN KEY (route_id, period) REFERENCES zg.route (route_id, period),
  FOREIGN KEY (route_id, period, stage_id) REFERENCES zg.route_stage (route_id, period, stage_id),
  FOREIGN KEY (course_id, period) REFERENCES zg.course_cohort (course_id, cohort_id),
  CONSTRAINT force_failed_insert CHECK (course_id <> 'rollback')
);
GRANT SELECT, INSERT, UPDATE ON zg.route TO course_writer;
GRANT SELECT, INSERT, DELETE ON zg.route_stage, zg.route_course TO course_writer;
INSERT INTO zg.course (course_id, name, level, status, created_by, created_at, updated_at)
SELECT id, id, '初阶', 'active', 'mapped', now(), now()
FROM unnest(ARRAY['a', 'b', 'c', 'wrong-period', 'rollback']) AS id;
INSERT INTO zg.course_cohort (course_id, cohort_id, pos)
SELECT course_id, CASE WHEN course_id = 'wrong-period' THEN '2027-2028' ELSE '2026-2027' END, 1
FROM zg.course;
"""


def stage(level, *course_ids):
    """构建路线草稿请求中的阶段对象。

    Args:
        level: 阶段级别。
        *course_ids: 按所需课程顺序传入的课程 ID。

    Returns:
        包含级别和有序课程对象列表的字典。
    """
    return {"level": level, "courses": [{"course_id": cid} for cid in course_ids]}


def run(db):
    """在连接 db 指向的临时库中创建路线表并准备课程和认证账号。
    修改写入配置和测试数据，断言草稿创建、编辑、回滚及并发保存的结果。
    """
    from app.learning.permissions import course_write_settings

    db.execute(SCHEMA + ROUTE_SCHEMA)
    migrate_auth()
    ids = {}
    for account, role in (("writer", "super_admin"), ("unmapped", "super_admin"), ("reader", "admin")):
        ids[account] = str(db.execute("""
            INSERT INTO admin_auth.admin_account (admin_account_id, name, account, password_hash, role)
            VALUES (%s,%s,%s,%s,%s) RETURNING admin_account_id
        """, (uuid4(), account, account, password_hasher.hash("test-only-password"), role)).fetchone()[0])
    from app.main import app

    def configure(enabled=None, creator="mapped"):
        """更新路线写入开关和创作者映射，并清除课程写入设置缓存。

        Args:
            enabled: 是否开启路线写入，None 视为关闭。
            creator: 写入管理员对应的共享学习账号 ID。
        """
        if enabled is None:
            os.environ["LEARNING_ROUTE_WRITE_ENABLED"] = "false"
        else:
            os.environ["LEARNING_ROUTE_WRITE_ENABLED"] = str(enabled).lower()
        os.environ["LEARNING_COURSE_CREATOR_MAP"] = json.dumps({ids["writer"]: creator, ids["reader"]: "mapped"})
        course_write_settings.cache_clear()
        app.state.settings = type(app.state.settings)()

    def login(account):
        """用测试密码为账号 account 发起登录请求并返回响应 Cookie 的首段字节。"""
        _, headers = request(app, "POST", "/api/auth/login", 200,
                             body={"account": account, "password": "test-only-password"})
        return headers[b"set-cookie"].split(b";", 1)[0]

    writer, reader, unmapped = map(login, ("writer", "reader", "unmapped"))

    def capabilities(cookie, route):
        """核对路线映射有效性，未开放版本写入时独立课程入口也应关闭。"""
        assert request(app, "GET", CAPABILITIES, 200, cookie=cookie)[0] == {
            "can_create_course": False,
            "can_write_course_versions": False,
            "can_write_routes": route,
            "can_write_tasks": False,
        }

    body = {"name": " 演示路线 ", "description": " 描述 ", "period": PERIOD,
            "stages": [stage("高阶", "c"), stage("初阶", "b", "a"), stage("中阶")]}
    configure()
    request(app, "GET", CAPABILITIES, 401)
    capabilities(writer, False)
    request(app, "POST", ROUTES, 403, body=body, cookie=writer)
    configure(True, "nonexistent")
    capabilities(writer, False)
    request(app, "POST", ROUTES, 503, body=body, cookie=writer)
    configure(True)
    capabilities(writer, True)
    capabilities(reader, False)
    capabilities(unmapped, False)
    request(app, "POST", ROUTES, 401, body=body)
    request(app, "POST", ROUTES, 403, body=body, cookie=reader)
    request(app, "POST", ROUTES, 403, body=body, cookie=unmapped)
    request(app, "POST", ROUTES, 403, body=body, cookie=writer, origin=b"https://wrong.test")
    for invalid in ({"name": " "}, {"stages": [stage("其他")]}, {"status": "active"},
                    {"stages": [stage("初阶"), stage("初阶")]},
                    {"stages": [stage("初阶", "a"), stage("高阶", "a")]},
                    {"stages": [stage("中阶", "wrong-period")]}, {"stages": [stage("初阶", "missing")]},
                    {"stages": [{"level": "高阶", "courses": [{"course_id": "b", "prerequisite_id": "a"}]}]}):
        request(app, "POST", ROUTES, 422, body=body | invalid, cookie=writer)
    request(app, "POST", ROUTES, 503, body=body | {"stages": [stage("初阶", "a", "rollback")]}, cookie=writer)
    assert db.execute("SELECT count(*) FROM zg.route").fetchone() == (0,)

    created, _ = request(app, "POST", ROUTES, 201, body=body, cookie=writer)
    rid = created["route_id"]
    detail = f"{ROUTES}/{rid}"
    draft = f"{detail}/draft"
    assert (created["name"], created["description"], created["status"], created["course_count"]) == (
        "演示路线", "描述", "draft", 3,
    )
    assert [s["level"] for s in created["stages"]] == ["初阶", "中阶", "高阶"]
    assert db.execute("SELECT created_by, level FROM zg.route WHERE route_id=%s", (rid,)).fetchone() == ("mapped", "初阶")
    assert db.execute("SELECT course_id, pos, stage_pos FROM zg.route_course ORDER BY pos").fetchall() == [
        ("b", 1, 1), ("a", 2, 2), ("c", 3, 1),
    ]
    assert request(app, "GET", detail, 200, cookie=reader)[0] == created
    update = {"name": "新名称", "period": PERIOD, "expected_updated_at": created["updated_at"],
              "stages": [stage("初阶", "c", "a"), stage("高阶")]}
    request(app, "PUT", f"{ROUTES}/missing/draft", 404, body=update, cookie=writer)
    request(app, "PUT", draft, 409, body=update | {"period": "2027-2028"}, cookie=writer)
    request(app, "PUT", draft, 503, body=update | {"stages": [stage("初阶", "rollback")]}, cookie=writer)
    assert request(app, "GET", detail, 200, cookie=reader)[0] == created

    saved, _ = request(app, "PUT", draft, 200, body=update, cookie=writer)
    assert saved["updated_at"] != created["updated_at"] and saved["name"] == "新名称"
    assert [s["stage_id"] for s in saved["stages"]] == [created["stages"][i]["stage_id"] for i in (0, 2)]
    assert db.execute("SELECT course_id, pos, stage_pos FROM zg.route_course ORDER BY pos").fetchall() == [
        ("c", 1, 1), ("a", 2, 2),
    ]
    request(app, "PUT", draft, 409, body=update, cookie=writer)
    assert request(app, "GET", detail, 200, cookie=reader)[0] == saved

    db.execute("UPDATE zg.course SET status='disabled' WHERE course_id='a'")
    request(app, "POST", ROUTES, 422, body=body, cookie=writer)
    current_update = update | {"expected_updated_at": saved["updated_at"]}
    for stages in ([stage("初阶", "c"), stage("高阶", "a")],
                   [stage("初阶", "c", "a"), stage("中阶", "b")]):
        if stages[1]["level"] == "中阶":
            db.execute("UPDATE zg.course SET status='测试' WHERE course_id='b'")
        request(app, "PUT", draft, 422, body=current_update | {"stages": stages}, cookie=writer)
    assert request(app, "GET", detail, 200, cookie=reader)[0] == saved
    saved, _ = request(app, "PUT", draft, 200, body=current_update | {
        "stages": [stage("初阶", "a", "c"), stage("高阶")],
    }, cookie=writer)
    assert [c["course_id"] for c in saved["stages"][0]["courses"]] == ["a", "c"]

    # 用相同快照并发保存，锁等待完成后只有一个请求取得版本。
    def race(name):
        """用同一草稿版本提交新名称 name，返回写入成功或版本冲突的 JSON 响应体。"""
        payload = update | {"name": name, "expected_updated_at": saved["updated_at"]}
        return request(app, "PUT", draft, (200, 409), body=payload, cookie=writer)[0]

    with ThreadPoolExecutor(max_workers=2) as threads:
        outcomes = list(threads.map(race, ("并发一", "并发二")))
    assert sum("route_id" in result for result in outcomes) == 1
    assert sum("detail" in result for result in outcomes) == 1
    current = next(result for result in outcomes if "route_id" in result)
    assert request(app, "GET", detail, 200, cookie=reader)[0] == current
    final_update = update | {"expected_updated_at": current["updated_at"]}
    db.execute("UPDATE zg.route SET status='测试' WHERE route_id=%s", (rid,))
    request(app, "PUT", draft, 409, body=final_update, cookie=writer)
    empty, _ = request(app, "POST", ROUTES, 201, body={"name": "空草稿", "period": PERIOD}, cookie=writer)
    assert empty["stages"] == [] and empty["course_count"] == 0
    configure(False)
    capabilities(writer, False)
    request(app, "PUT", draft, 403, body=final_update, cookie=writer)
    request(app, "GET", COURSES, 200, cookie=reader)
    configure(True)
    db.execute("ALTER TABLE zg.route_stage RENAME TO route_stage_unavailable")
    request(app, "POST", ROUTES, 503, body={"name": "缺少迁移", "period": PERIOD}, cookie=writer)
    assert db.execute("SELECT count(*) FROM zg.route").fetchone() == (2,)


if __name__ == "__main__":
    run_isolated(run)
    print("PASS shared route capability, draft writes, concurrency, and rollback")
