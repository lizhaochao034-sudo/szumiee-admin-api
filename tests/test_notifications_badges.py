"""在自建 Unix socket PostgreSQL 实例验证 A47–A54。"""

import asyncio
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from sqlalchemy import text

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.badges.router import router as badge_router
from app.core.config import Settings
from app.core.database import database_engine
from app.learning.dependencies import learning_engine
from app.notifications.router import router as notification_router

PG_BIN = Path(os.environ.get("TEST_ENGAGEMENT_PG_BIN", "/usr/lib/postgresql/18/bin"))
BASE = """
CREATE SCHEMA zg;
CREATE DOMAIN zg.epoch_ms AS numeric CHECK (VALUE >= 0);
CREATE TYPE zg.acct_achievements AS (badge_ids text[], other text);
CREATE TABLE zg.account (account_id text PRIMARY KEY, name text, username text, achievements zg.acct_achievements);
CREATE TABLE zg.admin_account (admin_account_id text PRIMARY KEY);
CREATE TABLE zg.account_term (account_id text, kind text, ended_at timestamptz);
CREATE VIEW zg.member_identity AS SELECT account_id, '工程'::text AS department FROM zg.account;
CREATE TABLE zg.message (id text PRIMARY KEY CHECK(left(id, 4) = 'msg_'), title text NOT NULL,
    content text NOT NULL, sender_id text NOT NULL, sent_at numeric NOT NULL);
CREATE TABLE zg.received_message (account_id text REFERENCES zg.account, message_id text REFERENCES zg.message,
    is_read boolean NOT NULL, is_deleted boolean NOT NULL, PRIMARY KEY(account_id, message_id));
CREATE TABLE zg.badge (badge_id text PRIMARY KEY, name text NOT NULL, type text NOT NULL,
    image_url text NOT NULL, intro text NOT NULL);
CREATE TABLE zg.badge_award (badge_award_id text PRIMARY KEY, badge_id text REFERENCES zg.badge,
    owner_id text REFERENCES zg.account, operator_id text REFERENCES zg.admin_account, awarded_at zg.epoch_ms,
    UNIQUE (badge_id, owner_id));
INSERT INTO zg.account VALUES
    ('u1', '成员一', 'user1', ROW(ARRAY['historic'], '保留')::zg.acct_achievements),
    ('u2', '成员二', 'user2', ROW(ARRAY[]::text[], '保留')::zg.acct_achievements);
INSERT INTO zg.admin_account VALUES ('admin_A');
INSERT INTO zg.account_term VALUES ('u1', 'ta', NULL), ('u2', 'ta', now());
INSERT INTO zg.message VALUES ('msg_legacy', '存量', '历史消息', 'admin_A', 1234);
INSERT INTO zg.received_message VALUES ('u1', 'msg_legacy', true, false);
INSERT INTO zg.badge VALUES ('legacy', '存量徽章', 'study', '/old.png', '历史');
INSERT INTO zg.badge_award VALUES ('historic', 'legacy', 'u1', 'admin_A', 1234);
"""


class EngagementPostgresTests(TestCase):
    """从 HTTP 入口进行测试，数据库固定为新建临时实例。"""

    @classmethod
    def setUpClass(cls):
        """创建仅监听独立临时 Unix socket 的 PostgreSQL。"""
        if not all((PG_BIN / name).is_file() for name in ("pg_ctl", "initdb")) or os.getuid() == 0:
            raise __import__("unittest").SkipTest("需要非 root 用户和本机 PostgreSQL 服务端工具")
        directory = cls.enterClassContext(TemporaryDirectory(prefix="admin-awards-"))
        data = Path(directory) / "data"
        subprocess.run([PG_BIN / "initdb", "-D", data, "-A", "trust", "-U", "fixture"],
                       check=True, capture_output=True)
        subprocess.run([PG_BIN / "pg_ctl", "-D", data, "-l", Path(directory) / "pg.log", "-o",
                        f"-c listen_addresses= -k {directory}", "-w", "start"], check=True, capture_output=True)
        cls.addClassCleanup(subprocess.run, [PG_BIN / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop"],
                            check=True, capture_output=True)
        cls.url = f"postgresql+psycopg://fixture@/postgres?host={directory}"
        cls.engine = database_engine(cls.url)
        cls.addClassCleanup(cls.engine.dispose)
        cls.addClassCleanup(learning_engine(cls.url).dispose)

    def setUp(self):
        """重建最小基线与独立 FastAPI 测试应用。"""
        with self.engine.begin() as connection:
            connection.exec_driver_sql("DROP SCHEMA IF EXISTS zg CASCADE")
            connection.exec_driver_sql(BASE)
        self.app = FastAPI()
        self.app.state.settings = Settings(_env_file=None, auth_mode="shared", learning_database_url=self.url)
        self.app.include_router(notification_router)
        self.app.include_router(badge_router)
        self.app.dependency_overrides[current_admin] = lambda: Identity(id="admin_A", name="管理员", role="admin")
        self.enterContext(patch.dict(os.environ, {"ADMIN_NOTIFICATION_WRITE_ENABLED": "true",
                                                "ADMIN_BADGE_WRITE_ENABLED": "true",
                                                "ADMIN_NOTIFICATION_WRITE_DATABASE_URL": self.url,
                                                "ADMIN_BADGE_WRITE_DATABASE_URL": self.url}))

    def install(self, module):
        """在隔离库应用指定后台扩展草稿。"""
        script = Path(f"migrations/shared/admin_{module}.sql").read_text()
        with self.engine.connect() as connection:
            connection.exec_driver_sql(script)
            connection.commit()

    def request(self, method, path, body=None, *, origin=True):
        """在内存执行一条 ASGI 请求并取得状态码和响应体。"""
        clean, _, query = path.partition("?")
        headers = [(b"content-type", b"application/json")]
        if origin:
            headers.append((b"origin", b"http://localhost:5173"))
        output = []

        async def receive():
            """返回 JSON 请求体。"""
            return {"type": "http.request", "body": json.dumps(body).encode(), "more_body": False}

        async def send(message):
            """收集响应事件。"""
            output.append(message)

        asyncio.run(self.app({"type": "http", "method": method, "path": clean, "query_string": query.encode(),
                              "headers": headers, "scheme": "http", "root_path": ""}, receive, send))
        self.assertIn((b"cache-control", b"no-store"), output[0]["headers"])
        payload = output[1]["body"]
        if dict(output[0]["headers"]).get(b"content-type") == b"application/json":
            payload = json.loads(payload)
        return output[0]["status"], payload

    def scalar(self, sql):
        """从新开的隔离库事务读取已提交的数据。"""
        with self.engine.connect() as connection:
            return connection.scalar(text(sql))

    def test_legacy_read(self):
        """无需扩展表即可查询三种基线存量数据。"""
        code, data = self.request("GET", "/api/auth/notifications?kind=legacy&limit=1")
        self.assertEqual((code, data["items"][0]["read_count"], data["items"][0]["kind"]), (200, 1, "legacy"))
        code, data = self.request("GET", "/api/auth/badges?type=study&q=%E5%AD%98%E9%87%8F")
        self.assertEqual((code, data["items"][0]["version"]), (200, 0))
        code, data = self.request("GET", "/api/auth/badge-awards?account_id=u1&awarded_from=1234&awarded_before=1235")
        self.assertEqual((code, data["items"][0]["reason"]), (200, None))
        self.assertEqual(data["items"][0]["operator_id"], "admin_A")
        self.assertIsNone(data["items"][0]["operator_name"])
        self.assertEqual(self.request("GET", "/api/auth/badge-awards?awarded_from=1234&awarded_before=1234")[0], 422)

    def test_award_history_operator_name(self):
        """沿用只读角色的列权限，缺少显示名时仍返回原操作人标识。"""
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                CREATE ROLE award_history_reader LOGIN;
                GRANT USAGE ON SCHEMA zg TO award_history_reader;
                GRANT SELECT ON zg.badge_award, zg.badge, zg.account TO award_history_reader;
                GRANT SELECT (admin_account_id) ON zg.admin_account TO award_history_reader;
                ALTER TABLE zg.admin_account ADD COLUMN name text;
                UPDATE zg.admin_account SET name = '隔离管理员';
            """)
        reader_url = self.url.replace("fixture@", "award_history_reader@")
        self.addCleanup(learning_engine(reader_url).dispose)
        self.app.state.settings = Settings(_env_file=None, auth_mode="shared", learning_database_url=reader_url)
        path = "/api/auth/badge-awards"
        code, history = self.request("GET", path)
        self.assertEqual(code, 200)
        self.assertEqual([(item["operator_id"], item["operator_name"]) for item in history["items"]],
                         [("admin_A", None)])

        with self.engine.begin() as connection:
            connection.exec_driver_sql("GRANT SELECT (name) ON zg.admin_account TO award_history_reader")
        code, history = self.request("GET", path)
        self.assertEqual(code, 200)
        self.assertEqual([(item["operator_id"], item["operator_name"]) for item in history["items"]],
                         [("admin_A", "隔离管理员")])

        for blank_name in (None, "", " \t "):
            with self.subTest(blank_name=blank_name):
                with self.engine.begin() as connection:
                    connection.exec_driver_sql("UPDATE zg.admin_account SET name = %s", (blank_name,))
                self.assertEqual(self.request("GET", path),
                                 (200, {**history, "items": [dict(history["items"][0], operator_name=None)]}))

        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                UPDATE zg.admin_account SET name = '隔离管理员';
                ALTER TABLE zg.admin_account ENABLE ROW LEVEL SECURITY;
            """)
        self.assertEqual(self.request("GET", path),
                         (200, {**history, "items": [dict(history["items"][0], operator_name=None)]}))

    def test_notification_receipts(self):
        """列表读取可用的发送人名称，详情以实际收件回执为准。"""
        with self.engine.begin() as connection:
            connection.exec_driver_sql("ALTER TABLE zg.admin_account ADD COLUMN name text")
            connection.exec_driver_sql("UPDATE zg.admin_account SET name = '隔离管理员'")
        root = "/api/auth/notifications"
        code, history = self.request("GET", root)
        self.assertEqual((code, history["items"][0]["sender_name"]), (200, "隔离管理员"))
        code, receipts = self.request("GET", root + "/msg_legacy/recipients?limit=1")
        self.assertEqual((code, receipts), (200, {"items": [dict(
            account_id="u1", name="成员一", is_read=True, is_deleted=False,
        )], "next_offset": None}))
        self.assertEqual(self.request("GET", root + "/msg_unknown/recipients")[0], 404)

    def test_send_and_retry(self):
        """预览及发送复用受众口径，幂等重试只提交一次。"""
        self.install("notifications")
        root = "/api/auth/notifications"
        audience = {"account_ids": ["u2", "u2", "missing"], "roles": ["ta"], "department": "工程"}
        code, preview = self.request("POST", root + "/recipients/preview", audience)
        self.assertEqual(code, 200, preview)
        self.assertEqual([r["account_id"] for r in preview["recipients"]], ["u1", "u2"])
        self.assertEqual(preview["unreachable_account_ids"], ["missing"])
        payload = dict(kind="ta_task", title="打卡", content="提交", audience=audience,
                       deadline_at=253402300799999, idempotency_key="notify")
        with ThreadPoolExecutor(max_workers=2) as threads:
            responses = list(threads.map(lambda _: self.request("POST", root, payload), range(2)))
        code, response = responses[0]
        self.assertEqual(code, 201, response)
        self.assertEqual(responses[0], responses[1])
        self.assertEqual(response["notification"]["recipient_count"], preview["recipient_count"])
        self.assertEqual(self.scalar("SELECT count(*) FROM zg.received_message WHERE NOT is_read AND NOT is_deleted"), 2)
        self.assertEqual(self.request("POST", root, dict(payload, title="同键异参"))[0], 409)
        code, listed = self.request("GET", root + "?kind=ta_task&status=partially_sent")
        self.assertEqual((code, listed["items"]), (200, [dict(response["notification"], sender_name=None)]))

        message_id = response["notification"]["id"]
        with self.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE zg.account_term SET ended_at = now() WHERE account_id = 'u1'")
            connection.exec_driver_sql("UPDATE zg.account SET name = '' WHERE account_id = 'u2'")
            connection.execute(text("""
                UPDATE zg.received_message SET is_read = true, is_deleted = true
                WHERE message_id = :message_id AND account_id = 'u1'
            """), {"message_id": message_id})
        code, listed = self.request("GET", root + "?status=partially_sent")
        self.assertEqual(code, 200)
        self.assertEqual(listed["items"], [dict(
            response["notification"], sender_name=None, read_count=1, deleted_count=1,
        )])
        receipts = root + f"/{message_id}/recipients"
        self.assertEqual(self.request("GET", receipts + "?limit=1"), (200, {
            "items": [dict(account_id="u1", name="成员一", is_read=True, is_deleted=True)], "next_offset": 1,
        }))
        self.assertEqual(self.request("GET", receipts + "?offset=1&limit=1"), (200, {
            "items": [dict(account_id="u2", name="user2", is_read=False, is_deleted=False)], "next_offset": None,
        }))

    def test_invalid_send_rolls_back(self):
        """逾期和无受众失败后的消息和幂等预留均回滚。"""
        self.install("notifications")
        root = "/api/auth/notifications"
        payload = dict(kind="ta_task", title="任务", content="正文", audience={"account_ids": ["u1"]},
                       deadline_at=1, idempotency_key="retry")
        self.assertEqual(self.request("POST", root, payload, origin=False)[0], 403)
        self.assertEqual(self.request("POST", root, payload)[0], 422)
        unreachable = dict(payload, audience={"account_ids": ["missing"]}, deadline_at=253402300799999)
        self.assertEqual(self.request("POST", root, unreachable)[0], 422)
        self.assertEqual(self.scalar("SELECT count(*) FROM zg.admin_notification_request"), 0)
        self.assertEqual(self.scalar("SELECT count(*) FROM zg.message"), 1)

    def test_badge_text_limits(self):
        """创建和编辑请求都验证名称及介绍的最大字符数。"""
        self.install("badges")
        root = "/api/auth/badges"
        body = dict(name="章" * 40, intro="介" * 500, type="study", image_url="https://example.test/icon.png")
        self.assertEqual(self.request("POST", root, dict(body, name="章" * 41))[0], 422)
        self.assertEqual(self.request("POST", root, dict(body, intro="介" * 501))[0], 422)
        code, created = self.request("POST", root, body)
        self.assertEqual(code, 201)
        path = root + "/" + created["badge_id"]
        self.assertEqual(self.request("PATCH", path, dict(expected_version=1, name="章" * 41))[0], 422)
        self.assertEqual(self.request("PATCH", path, dict(expected_version=1, intro="介" * 501))[0], 422)

    def test_award_and_disable(self):
        """颁发索引存放流水 ID，停用后旧记录及旧幂等响应可读。"""
        self.install("badges")
        root = "/api/auth/badges"
        code, created = self.request("POST", root, dict(name="组徽", intro="依据", type="project",
                                                       image_url="https://example.test/badge.png"))
        self.assertEqual(code, 201, created)
        path = root + "/" + created["badge_id"]
        code, updated = self.request("PATCH", path, dict(expected_version=1, image_url="https://example.test/v2.png"))
        self.assertEqual((code, updated["version"]), (200, 2))
        body = dict(account_ids=["u1", "u1"], reason="规则", idempotency_key="award")
        code, result = self.request("POST", path + "/awards", body)
        self.assertEqual(code, 201, result)
        award, = result["created"]
        self.assertNotIn("operator_name", award)
        self.assertEqual(self.scalar("SELECT (achievements).badge_ids FROM zg.account WHERE account_id='u1'"),
                         ["historic", award["badge_award_id"]])
        self.assertEqual(self.scalar("SELECT (achievements).other FROM zg.account WHERE account_id='u1'"), "保留")
        self.assertEqual(self.request("POST", path + "/awards", dict(body, idempotency_key="duplicate")),
                         (201, {"created": [], "already_awarded": [award]}))
        self.assertEqual(self.request("PATCH", path, dict(expected_version=1, status="disabled"))[0], 409)
        self.assertEqual(self.request("PATCH", path, dict(expected_version=2, status="disabled"))[0], 200)
        self.assertEqual(self.request("POST", path + "/awards", dict(body, idempotency_key="new"))[0], 409)
        self.assertEqual(self.request("POST", path + "/awards", body), (201, result))
        code, history = self.request("GET", "/api/auth/badge-awards?badge_id=" + created["badge_id"])
        self.assertEqual((code, history["items"]), (200, [dict(
            award, owner_name="成员一", username="user1", badge_name="组徽", operator_name=None,
        )]))

    def test_award_rollback_and_concurrent_versions(self):
        """混入无效成员不产生部分数据，并发修改只有一项成功。"""
        self.install("badges")
        path = "/api/auth/badges/legacy"
        body = dict(account_ids=["u2", "absent"], reason="规则", idempotency_key="award")
        self.assertEqual(self.request("POST", path + "/awards", body)[0], 422)
        self.assertEqual(self.scalar("SELECT count(*) FROM zg.badge_award"), 1)
        self.assertEqual(self.scalar("SELECT count(*) FROM zg.admin_badge_award_request"), 0)
        with ThreadPoolExecutor(max_workers=2) as threads:
            results = list(threads.map(lambda name: self.request("PATCH", path, dict(expected_version=0, name=name)),
                                       ["改一", "改二"]))
        self.assertEqual(sorted(code for code, _ in results), [200, 409])

    def test_library_icon(self):
        """验证图标来源互斥、资料所有权、固定版本以及解除绑定。"""
        self.install("badges")
        base = "/api/auth/badges"
        file_id = "00000000-0000-0000-0000-000000000033"
        body = {"name": "图标徽章", "type": "study", "intro": "说明", "icon_file_id": file_id}
        self.assertEqual(self.request("POST", base, body)[0], 503)
        self.assertEqual(self.request("POST", base, {**body, "image_url": "https://example.test/a.png"})[0], 422)
        for name in ("library_folders", "library", "badge_icons"):
            self.install(name)
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                INSERT INTO zg.admin_library_file (file_id, owner_id, title, purpose)
                VALUES (%s, 'shared:other', '图标', 'general')
            """, (file_id,))
            connection.exec_driver_sql("""
                INSERT INTO zg.admin_library_file_version VALUES
                (%s, 1, 'a.png', 'image/png', 3, 'old'::bytea, 'shared:other', now()),
                (%s, 2, 'a.png', 'image/png', 3, 'new'::bytea, 'shared:other', now())
            """, (file_id, file_id))
        self.assertEqual(self.request("POST", base, body)[0], 404)
        with self.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE zg.admin_library_file SET owner_id = 'shared:admin_A'")
        code, badge = self.request("POST", base, body)
        self.assertEqual((code, badge.get("icon_content_version")), (201, 1), badge)
        image = badge["image_url"]
        path = base + "/" + badge["badge_id"]
        with self.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE zg.admin_library_file SET content_version = 2, version = 2")
        self.assertEqual(self.request("GET", image), (200, b"old"))
        code, listing = self.request("GET", base)
        self.assertEqual(code, 200)
        self.assertEqual(next(b for b in listing["items"] if b["badge_id"] == badge["badge_id"])["icon_file_id"], file_id)
        self.assertEqual(self.request("PATCH", path, {"expected_version": 0, "icon_file_id": file_id})[0], 409)
        self.assertEqual(self.request("PATCH", path, {"expected_version": 1, "icon_file_id": file_id})[1]["icon_content_version"], 2)
        self.assertEqual(self.request("GET", image), (200, b"new"))
        code, updated = self.request("PATCH", path, {"expected_version": 2, "image_url": "https://example.test/a.png"})
        self.assertEqual((code, updated.get("icon_file_id")), (200, None))
        self.assertEqual(self.request("GET", image)[0], 404)

    def test_local_operator_mapping(self):
        """本地管理员仅通过当前映射执行通知和徽章写入，不借用共享身份。"""
        self.install("notifications")
        self.install("badges")
        self.app.dependency_overrides[current_admin] = lambda: Identity(id="local", name="管理员", role="admin")
        settings = Settings(_env_file=None, auth_mode="local", production_strict=True)
        self.app.state.settings = settings
        payload = dict(
            kind="notification",
            title="任务",
            content="正文",
            audience={"account_ids": ["u1"]},
            idempotency_key="mapped",
        )
        badge = dict(name="组徽", intro="依据", type="project", image_url="https://example.test/badge.png")
        for path, body in (("/api/auth/notifications", payload), ("/api/auth/badges", badge)):
            settings.admin_engagement_operator_map = {"other": "admin_A"}
            self.assertEqual(self.request("POST", path, body)[0], 403)
            settings.admin_engagement_operator_map = {"local": "admin_A"}
            self.assertEqual(self.request("POST", path, body)[0], 201)
        self.assertEqual(self.scalar("SELECT sender_id FROM zg.message WHERE title = '任务'"), "admin_A")

    def test_write_switch(self):
        """写开关关闭时拒绝写入，预览仍能使用只读口径。"""
        with patch.dict(os.environ, {"ADMIN_NOTIFICATION_WRITE_ENABLED": "false", "ADMIN_BADGE_WRITE_ENABLED": "false"}):
            root = "/api/auth/notifications"
            audience = {"account_ids": ["u1"]}
            payload = dict(kind="notification", title="任务", content="正文", audience=audience, idempotency_key="x")
            self.assertEqual(self.request("POST", root, payload)[0], 403)
            self.assertEqual(self.request("POST", root + "/recipients/preview", audience)[0], 200)
            self.assertEqual(self.request("POST", "/api/auth/badges", dict(
                name="组徽", intro="依据", type="project", image_url="https://example.test/badge.png"))[0], 403)
