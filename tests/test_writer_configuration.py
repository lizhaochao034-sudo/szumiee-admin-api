"""比较应用启动配置与正常 HTTP 写入入口实际使用的开关和连接。"""

import os
from dataclasses import dataclass
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from shared_course_create import request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.core.readiness import validateStartup
from app.core.security import COOKIE_NAME, create_token
from app.main import app


ORIGIN = "https://admin.example.org"
SECRET = "synthetic-writer-configuration-signing-key"
STARTUP_URL = "postgresql:///fixture_startup_writer"
LIVE_URL = "postgresql:///fixture_live_writer"
READ_URL = "postgresql:///fixture_read_only"
ACCOUNT = uuid4()
REFERENCE = str(uuid4())


@dataclass(frozen=True)
class Writer:
    """描述实际路由、配置字段和数据库边界。"""

    method: str
    path: str
    body: dict | None
    flag: str
    url: str
    engine: str
    mode: str
    disabled_status: int


REVIEW = Writer(
    "POST", "/api/auth/certification/applications/example/returns",
    {"stage": "admin_review", "expected_status": "minister_approved", "reason": "夹具"},
    "certification_write_enabled", "certification_write_database_url",
    "app.certification.commands._write_engine", "shared", 503,
)
WRITERS = (
    REVIEW,
    Writer(
        "POST", "/api/auth/certification/manual-awards",
        {"account_id": "member", "level": "卓越", "evidence": "夹具",
         "certificate_id": REFERENCE, "idempotency_key": REFERENCE},
        "certification_manual_award_write_enabled", "certification_manual_award_database_url",
        "app.certification.manual_awards._write_engine", "shared", 503,
    ),
    Writer(
        "PATCH", "/api/auth/members/example", {"name": "测试成员", "expected_revision": "1"},
        "admin_member_write_enabled", "admin_member_write_database_url",
        "app.members.mutations.learning_engine", "local", 403,
    ),
    Writer(
        "DELETE", f"/api/auth/admin-appointments/{REFERENCE}", None,
        "admin_appointment_write_enabled", "admin_appointment_write_database_url",
        "app.admin_accounts.appointments._write_engine", "local", 403,
    ),
    Writer(
        "POST", "/api/auth/member-account-imports/preview",
        {"rows": [{"name": "测试成员", "school": "学院", "major": "专业", "grade": "2026", "student_number": "1001"}]},
        "admin_member_account_import_enabled", "admin_member_account_import_database_url",
        "app.members.account_provisioning._writer", "shared", 200,
    ),
    Writer(
        "POST", "/api/auth/member-account-imports/confirm", {"preview_id": REFERENCE, "idempotency_key": REFERENCE},
        "admin_member_account_import_enabled", "admin_member_account_import_database_url",
        "app.members.account_provisioning._writer", "shared", 403,
    ),
)


class WriterConfigurationTests(TestCase):
    def setUp(self):
        """使用合成会话，只在数据库边界替换连接，不访问外部服务。"""
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.dict(app.dependency_overrides, {current_admin: self._admin}))
        self.enterContext(patch("app.auth.dependencies.auth_engine"))
        self.enterContext(patch("app.members.account_imports.pooled_engine"))
        self.enterContext(patch("psycopg.connect", side_effect=AssertionError("禁止连接真实数据库")))

    def _admin(self):
        return Identity(id=str(ACCOUNT), name="测试超管", role="super_admin")

    def _exercise(self, case: Writer, strict: bool, startup_enabled: bool, env: dict, expected_url: str | None):
        settings = Settings(
            _env_file=None,
            production_strict=strict,
            auth_mode=case.mode,
            auth_origins=ORIGIN,
            cookie_secure=True,
            jwt_secret=SECRET,
            database_url=READ_URL,
            shared_auth_database_url=READ_URL,
            learning_database_url=READ_URL,
            **{case.flag: startup_enabled, case.url: STARTUP_URL if startup_enabled else None},
        )
        validateStartup(settings)
        token = create_token(ACCOUNT, uuid4(), SECRET)
        expected_status = case.disabled_status if expected_url is None else 503
        with (
            patch.object(app.state, "settings", settings),
            patch(case.engine, side_effect=ValueError("夹具停止在连接边界")) as writer,
            patch.dict(os.environ, env),
        ):
            response, _ = request(
                app, case.method, case.path, expected_status,
                body=case.body, cookie=f"{COOKIE_NAME}={token}".encode(), origin=ORIGIN.encode(),
            )
        if expected_url is None:
            writer.assert_not_called()
            if case.disabled_status == 200:
                self.assertTrue(response["valid"])
                self.assertFalse(response["can_confirm"])
        else:
            writer.assert_called_once_with(expected_url)

    def test_strict_enabled_writer_honors_startup_config(self):
        """启动后关闭开关或替换变量，均不改变该进程已校验的写连接。"""
        for case in WRITERS:
            for enabled in ("false", "true"):
                with self.subTest(path=case.path, live_enabled=enabled):
                    self._exercise(case, True, True, {case.flag.upper(): enabled, case.url.upper(): LIVE_URL}, STARTUP_URL)

    def test_strict_disabled_writer_stays_closed(self):
        """未启用的写入在运行期间仍关闭，开户预览仍提供只读校验。"""
        for case in WRITERS:
            with self.subTest(path=case.path):
                self._exercise(case, True, False, {case.flag.upper(): "true", case.url.upper(): LIVE_URL}, None)

    def test_development_still_reads_feature_environment(self):
        """开发兼容模式继续读取各功能的环境变量。"""
        for case in WRITERS:
            with self.subTest(path=case.path):
                self._exercise(case, False, False, {case.flag.upper(): "true", case.url.upper(): LIVE_URL}, LIVE_URL)

    def test_review_legacy_connection_only_when_development_url_is_absent(self):
        """终审兼容旧连接名，专用连接优先且显式空值停用。"""
        legacy = {REVIEW.flag.upper(): "true", "CERTIFICATION_DATABASE_URL": LIVE_URL}
        for current, expected in (({}, LIVE_URL), ({REVIEW.url.upper(): STARTUP_URL}, STARTUP_URL),
                                  ({REVIEW.url.upper(): ""}, None), ({REVIEW.url.upper(): " "}, None)):
            with self.subTest(supplied=current):
                self._exercise(REVIEW, False, False, legacy | current, expected)
        self._exercise(REVIEW, True, False, legacy, None)
