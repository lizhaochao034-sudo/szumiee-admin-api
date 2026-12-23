"""在进程内用 mock 验证发布快照接口，无需数据库。"""

from datetime import UTC, datetime
import json
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import MagicMock, patch

from pydantic import SecretStr
from sqlalchemy.exc import OperationalError

from app.auth.dependencies import current_admin
from app.main import app


ROUTE_ID = "cohort/route"
RELEASE = f"/api/auth/learning/routes/{ROUTE_ID}/release"


class RouteReleaseTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.connection = MagicMock()
        self.engine = MagicMock()
        self.engine.begin.return_value.__enter__.return_value = self.connection
        self.enterContext(patch("app.auth.dependencies.auth_settings",
                                           return_value=(SimpleNamespace(auth_mode="local"), MagicMock(), "test")))
        self.learning = self.enterContext(patch("app.learning.dependencies.learning_engine", return_value=self.engine))
        self.enterContext(patch.dict(app.dependency_overrides))
        self.enterContext(patch.object(app.state.settings, "learning_database_url", SecretStr("mock-only")))
        self.enterContext(patch("psycopg.connect", side_effect=AssertionError("Real database access forbidden")))

    def role(self, role):
        app.dependency_overrides[current_admin] = lambda: SimpleNamespace(role=role)

    async def request(self, expected_status):
        events = []

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(event):
            events.append(event)

        await app({"type": "http", "method": "GET", "path": RELEASE, "headers": [],
                   "query_string": b"", "scheme": "http", "root_path": ""}, receive, send)
        self.assertEqual(events[0]["status"], expected_status, events)
        self.assertEqual(dict(events[0]["headers"])[b"cache-control"], b"no-store")
        return json.loads(events[1]["body"])

    def assert_read_only(self):
        calls = self.connection.execute.call_args_list
        self.assertEqual(len(calls), 3)
        self.assertIn("READ ONLY", str(calls[0].args[0]))
        self.assertTrue(str(calls[1].args[0]).startswith("SET LOCAL statement_timeout"))
        statement, params = calls[2].args
        sql = str(statement).strip().upper()
        self.assertTrue(sql.startswith("SELECT "))
        self.assertIn("ZG.LEARNING_ROUTE_RELEASE", sql)
        self.assertNotIn("FOR UPDATE", sql)
        self.assertEqual(params, {"id": ROUTE_ID})

    async def test_returns_the_published_snapshot_in_order(self):
        self.role("admin")
        snapshot = {"name": "发布时路线", "description": "", "stages": [
            {"name": "初阶", "courses": [{"course_id": "B", "name": "旧课名"},
                                      {"course_id": "A", "name": "另一门课"}]},
            {"name": "高阶", "courses": []},
        ]}
        self.connection.execute.return_value.mappings.return_value.one_or_none.return_value = {
            "route_id": ROUTE_ID, "snapshot": snapshot,
            "published_at": datetime(2026, 10, 4, tzinfo=UTC),
            "published_updated_at": datetime(2026, 10, 3, tzinfo=UTC),
        }
        self.assertEqual(await self.request(200), {
            "route_id": ROUTE_ID, "published_at": "2026-10-04T00:00:00Z",
            "published_updated_at": "2026-10-03T00:00:00Z", "snapshot": snapshot,
        })
        self.assert_read_only()

    async def test_unknown_route(self):
        self.role("super_admin")
        self.connection.execute.return_value.mappings.return_value.one_or_none.return_value = None
        self.assertEqual(await self.request(404), {"detail": "路线不存在"})
        self.assert_read_only()

    async def test_unpublished_route(self):
        self.role("admin")
        self.connection.execute.return_value.mappings.return_value.one_or_none.return_value = {
            "route_id": ROUTE_ID, "snapshot": None, "published_at": None, "published_updated_at": None,
        }
        self.assertEqual(await self.request(404), {"detail": "路线尚未发布"})
        self.assert_read_only()

    async def test_requires_admin_session(self):
        self.assertEqual(await self.request(401), {"detail": "请先登录"})
        self.learning.assert_not_called()

    async def test_disallowed_role_cannot_query_learning_data(self):
        self.role("student")
        self.assertEqual(await self.request(403), {"detail": "无权查看共享学习数据"})
        self.learning.assert_not_called()

    async def test_query_failure_uses_shared_read_error(self):
        self.role("admin")
        self.connection.execute.side_effect = [None, None, OperationalError("SELECT", {}, Exception("mock"))]
        self.assertEqual(await self.request(503), {"detail": "共享学习数据暂不可用"})
        self.assert_read_only()
