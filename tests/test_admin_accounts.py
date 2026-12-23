"""验证管理员账号目录的权限和字段范围。"""

import asyncio
import json
from contextlib import contextmanager
from unittest import TestCase
from unittest.mock import MagicMock, patch

from fastapi import FastAPI, HTTPException
from pydantic import ValidationError

from app.admin_accounts.lifecycle import NewAccount, StatusChange, create_account, change_status

from app.admin_accounts.router import router
from app.auth.dependencies import current_admin
from app.auth.schemas import Identity


class AdminAccountsTests(TestCase):
    """用模拟目录适配器从 HTTP 层验证两个只读入口。"""

    def setUp(self):
        """安装路由、会话及模拟连接。"""
        self.app = FastAPI()
        self.app.include_router(router)
        self.role = "super_admin"
        self.app.dependency_overrides[current_admin] = lambda: Identity(id="a", name="示例", role=self.role)
        self.connection = MagicMock()
        self.rows = self.connection.execute.return_value.mappings.return_value
        self.row = dict(admin_account_id="a", account="test-admin", name="示例", role="admin")

        @contextmanager
        def directory(request):
            """提供与当前认证模式相同的目录接口。"""
            yield self.connection, "zg.admin_account"

        self.enterContext(patch("app.admin_accounts.repository.directory_connection", directory))

    def get(self, path: str, query: bytes = b"") -> tuple[int, dict, dict]:
        """用 ASGI 发送目录 GET 请求。

        Args:
            path: 请求路径。
            query: 已编码的查询字符串。

        Returns:
            状态码、响应头与解析后的 JSON。
        """
        events = []

        async def receive():
            """返回空请求体。"""
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(event):
            """记录应用发送的消息。"""
            events.append(event)

        asyncio.run(self.app({"type": "http", "method": "GET", "path": path, "headers": [],
                              "query_string": query, "scheme": "http", "root_path": ""}, receive, send))
        return events[0]["status"], dict(events[0]["headers"]), json.loads(events[1]["body"])

    def test_admin_can_read_directory(self):
        """普通管理员可读取名单、详情，响应不包含凭据。"""
        self.role = "admin"
        self.rows.all.return_value = [self.row]
        self.rows.one_or_none.return_value = self.row
        for path in ("/api/auth/admin-accounts", "/api/auth/admin-accounts/a"):
            status, _, body = self.get(path)
            self.assertEqual(status, 200)
            self.assertNotIn('password', json.dumps({k: v for k, v in body.items() if k != 'must_change_password'}))

    def test_list(self):
        """按角色分页，响应和数据库投影不含凭据。"""
        self.rows.all.return_value = [self.row, {**self.row, "admin_account_id": "b"}]
        status, headers, body = self.get("/api/auth/admin-accounts", b"role=admin&limit=1")
        self.assertEqual(status, 200)
        self.assertEqual(headers[b"cache-control"], b"no-store")
        self.assertEqual(body, dict(items=[{**self.row, "status": "active"}], next_offset=1))
        statement, params = self.connection.execute.call_args.args
        self.assertNotIn("password_hash", str(statement))
        self.assertEqual(params["role"], "admin")

    def test_disabled(self):
        """停用筛选按真实状态查询。"""
        self.rows.all.return_value = []
        status, _, body = self.get("/api/auth/admin-accounts", b"status=disabled")
        self.assertEqual(status, 200)
        self.assertEqual(body, dict(items=[], next_offset=None))
        statement, params = self.connection.execute.call_args.args
        self.assertIn("disabled_at", str(statement))
        self.assertEqual(params["status"], "disabled")

    def test_detail_and_missing(self):
        """响应包含成员关联空值，找不到对应账号时返回 404。"""
        self.rows.one_or_none.return_value = self.row
        status, _, body = self.get("/api/auth/admin-accounts/a")
        self.assertEqual(status, 200)
        self.assertEqual(body, {**self.row, "status": "active", "member_account_id": None,
                                "role_version": None, "must_change_password": None})
        self.rows.one_or_none.return_value = None
        self.assertEqual(self.get("/api/auth/admin-accounts/a")[0], 404)


class AccountLifecycleTests(TestCase):
    """独立开户、状态变更和旧模式的边界。"""

    def test_create_fields(self):
        """禁止指定学员、角色、口令及空账号。"""
        values = dict(account=" test ", name=" 示例 ")
        self.assertEqual(NewAccount(**values).account, "test")
        for extra in (dict(member_account_id="1"), dict(role="admin"), dict(password="x"), dict(account="  ")):
            with self.subTest(keys=list(extra)), self.assertRaises(ValidationError):
                NewAccount(**(values | extra))

    def test_status_fields(self):
        """状态变更必须携带有效版本且不能夹带角色或重置参数。"""
        values = dict(status="active", expected_role_version=1)
        for extra in (dict(role="admin"), dict(reset=True), dict(expected_role_version=True), dict(status="deleted")):
            with self.subTest(keys=list(extra)), self.assertRaises(ValidationError):
                StatusChange(**(values | extra))

    def test_local_rejected(self):
        """旧模式下不可使用独立开户和停用。"""
        admin = Identity(id="a", name="示例", role="super_admin")
        with patch("app.admin_accounts.lifecycle.check_origin"), self.assertRaises(HTTPException) as error:
            create_account(MagicMock(), admin, NewAccount(account="b", name="测试"))
        self.assertEqual(error.exception.status_code, 403)
        body = StatusChange(status="disabled", expected_role_version=1)
        with patch("app.admin_accounts.changes.check_origin"), self.assertRaises(HTTPException) as error:
            change_status(MagicMock(), admin, "b", body)
        self.assertEqual(error.exception.status_code, 403)
