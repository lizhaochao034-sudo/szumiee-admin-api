"""验证成员只读路由的权限、分页和详情契约。"""

import asyncio
import json
from types import SimpleNamespace
from urllib.parse import urlencode
from contextlib import contextmanager
from unittest import TestCase
from unittest.mock import MagicMock, patch

from fastapi import FastAPI, HTTPException

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.members.router import router


class MembersTests(TestCase):
    """只使用独立应用及模拟连接执行成员 HTTP 请求。"""

    def setUp(self):
        """装配路由和模拟共享库查询。"""
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[current_admin] = lambda: Identity(id="admin", name="管理员", role="admin")
        self.app = app
        self.connection = MagicMock()
        self.rows = self.connection.execute.return_value.mappings.return_value
        self.member = dict(account_id="camp/u1", username="u1", name="示例成员", school="学校",
                           grade=None, department=None, roles=["student"], training_status="active",
                           association_status="non_association", camp_departments=["宣传部"])

        @contextmanager
        def connection(request, admin):
            """提供测试连接，避免访问共享库。"""
            yield self.connection

        self.enterContext(patch("app.members.router.learning_connection", connection))

    def get(self, path, params=None):
        """通过 ASGI 协议执行 HTTP 查询。

        Args:
            path: HTTP 路径，可附带查询字符串。
            params: 可选的独立查询参数。

        Returns:
            带状态码、响应头和 JSON 读取接口的测试响应。
        """
        path, _, query_string = path.partition("?")
        if params is not None:
            query_string = urlencode(params)
        events = []

        async def receive():
            """返回空请求体。"""
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(event):
            """保存应用发出的 ASGI 消息。"""
            events.append(event)

        asyncio.run(self.app({"type": "http", "method": "GET", "path": path, "headers": [],
                              "query_string": query_string.encode(), "scheme": "http", "root_path": ""},
                             receive, send))
        headers = {key.decode(): value.decode() for key, value in events[0]["headers"]}
        body = events[1]["body"].decode()
        return SimpleNamespace(status_code=events[0]["status"], headers=headers, text=body,
                               json=lambda: json.loads(body))

    def test_list(self):
        """组合筛选按绑定参数传入，探测行只用于分页。"""
        self.rows.all.return_value = [self.member, {**self.member, "account_id": "camp/u2"}]
        self.connection.execute.return_value.scalar_one.return_value = 2
        response = self.get("/api/auth/members", params={"school": "学校", "identity": "student",
                                                         "grade": "2025", "department": "宣传部", "limit": 1})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.json(), {"items": [self.member], "next_offset": 1, "matched_count": 2})
        self.assertEqual(self.connection.execute.call_args.args[1]["school"], "学校")
        self.assertEqual(self.connection.execute.call_args.args[1]["fetch"], 2)
        self.assertEqual(self.connection.execute.call_args.args[1]["grade"], "2025")
        self.assertEqual(self.connection.execute.call_args.args[1]["department"], "宣传部")

    def test_detail(self):
        """带斜杠的账号 ID 作为完整文本传入，且排除额外字段。"""
        self.connection.scalar.side_effect = [None, '正式课程']
        self.rows.one_or_none.return_value = dict(self.member, major=None, student_number=None,
                                                   avatar_url=None, engineer_level=None, camp_years=None,
                                                   ignored_column="示例")
        response = self.get("/api/auth/members/camp/u1")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.connection.execute.call_args_list[0].args[1], {"account_id": "camp/u1"})
        self.assertIsNone(response.json()["camp_years"])
        self.assertEqual(response.json()["association_status"], "non_association")
        self.assertEqual(response.json()["camp_departments"], ["宣传部"])
        self.assertEqual(response.json()["current_course"], '正式课程')
        self.assertNotIn("ignored_column", response.json())

    def test_missing(self):
        """缺少档案时统一返回 404。"""
        self.rows.one_or_none.return_value = None
        self.assertEqual(self.get("/api/auth/members/missing").status_code, 404)

    def test_invalid_filter(self):
        """非法分页参数由认证路由统一转换。"""
        response = self.get("/api/auth/members?limit=0")
        self.assertEqual(response.status_code, 422)
        self.connection.execute.assert_not_called()

    def test_unauthorized(self):
        """未认证时不会访问成员库。"""
        def denied():
            """模拟会话失效。"""
            raise HTTPException(status_code=401, detail="请先登录")

        self.app.dependency_overrides[current_admin] = denied
        self.assertEqual(self.get("/api/auth/members").status_code, 401)
        self.connection.execute.assert_not_called()
