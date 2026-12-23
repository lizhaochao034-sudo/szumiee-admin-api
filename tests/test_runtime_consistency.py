"""验证应用配置、运行诊断与临时文件的一致性，不依赖外部服务。"""

import asyncio
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request

from app.auth.profile import writeCapabilities
from app.auth.schemas import Identity
from app.certification.exports import pack_certificates
from app.core.config import Settings
from app.core.readiness import validateStartup
from app.learning.permissions import learning_capabilities


class RuntimeConsistencyTests(TestCase):
    def setUp(self):
        """使用独立 FastAPI 实例和合成管理员。"""
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.app = FastAPI()
        self.request = Request({"type": "http", "app": self.app})
        self.admin = Identity(id="operator", name="测试", role="super_admin")

    def test_formal_read_responses_describe_existing_json(self):
        """正式 GET 的 OpenAPI 声明应匹配受保护读取错误和就绪探针正文。"""
        from app.main import app

        openapi = app.openapi()
        progress = '/api/auth/learning/progress'
        errors = {
            '/api/auth/me': ('401', '503'),
            '/api/auth/learning/capabilities': ('401', '503'),
            '/api/auth/learning/students': ('401', '403', '422', '503'),
            '/api/auth/learning/courses': ('401', '403', '422', '503'),
            progress + '/released-course-stats': ('401', '403', '422', '503'),
            progress + '/released-course-audit': ('401', '403', '404', '422', '503'),
            '/api/auth/camps/{camp_year}/leader-candidates': ('401', '403', '404', '422', '503'),
        }
        for route, statuses in errors.items():
            for status in statuses:
                with self.subTest(route=route, status=status):
                    response = openapi['paths'][route]['get']['responses'][status]
                    schema = response['content']['application/json']['schema']
                    ref = schema.get('$ref')
                    resolved = openapi['components']['schemas'][ref.rsplit('/', 1)[-1]] if ref else schema
                    self.assertEqual(resolved['required'], ['detail'])
                    self.assertEqual(resolved['properties']['detail']['type'], 'string')
        for route, method, statuses in (
            ('/api/auth/me', 'patch', ('401', '403', '404', '422', '503')),
            ('/api/auth/learning/courses', 'post', ('401', '403', '409', '422', '503')),
        ):
            responses = openapi['paths'][route][method]['responses']
            for status in statuses:
                self.assertIn('application/json', responses[status]['content'])
        for status, expected in (('200', 'ready'), ('503', 'not_ready')):
            with self.subTest(route='/ready', status=status):
                response = openapi['paths']['/ready']['get']['responses'][status]
                schema = response['content']['application/json']['schema']
                resolved = openapi['components']['schemas'][schema['$ref'].rsplit('/', 1)[-1]]
                self.assertEqual(resolved['required'], ['status'])
                self.assertEqual(resolved['properties']['status']['const'], expected)

    def test_standalone_course_needs_read_base_and_version_access(self):
        """只打开基础建课或只打开版本编辑都不能完成独立建课。"""
        url = "postgresql:///unused"
        base = {
            "learning_database_url": url,
            "learning_course_write_enabled": True,
            "learning_course_write_database_url": url,
            "learning_course_version_write_enabled": True,
            "learning_course_version_write_database_url": url,
        }
        for change, can_create, can_version in (
            ({}, True, True),
            ({"learning_database_url": None}, False, True),
            ({"learning_course_write_enabled": False}, False, True),
            ({"learning_course_write_database_url": None}, False, True),
            ({"learning_course_version_write_enabled": False}, False, False),
            ({"learning_course_version_write_database_url": " "}, False, False),
        ):
            with self.subTest(change=change):
                self.app.state.settings = Settings(_env_file=None, production_strict=True, **(base | change))
                caps = learning_capabilities(self.request, self.admin)
                self.assertEqual(caps.can_create_course, can_create)
                self.assertEqual(caps.can_write_course_versions, can_version)
                self.assertFalse(caps.can_write_routes)
                reader = self.admin.model_copy(update={"role": "admin"})
                self.assertFalse(any(learning_capabilities(self.request, reader).model_dump().values()))

    def test_route_creator_probe_fails_closed(self):
        """缺少映射时不访问数据库，有映射也须确认账号存在，查询不可用时隐藏入口。"""
        for mapping, exists in (({}, False), ({"operator": " "}, False), ({"operator": "actor"}, True)):
            with self.subTest(mapping=mapping), patch("app.learning.permissions.learning_engine") as engine:
                self.app.state.settings = Settings(
                    _env_file=None,
                    production_strict=True,
                    learning_route_write_database_url="postgresql:///unused",
                    learning_course_creator_map=mapping,
                    learning_route_write_enabled=True,
                )
                db = engine.return_value.begin.return_value.__enter__.return_value
                db.scalar.return_value = True
                self.assertEqual(learning_capabilities(self.request, self.admin).can_write_routes, exists)
                self.assertEqual(engine.called, exists)
                db.scalar.return_value = False
                self.assertFalse(learning_capabilities(self.request, self.admin).can_write_routes)
                engine.side_effect = ValueError("database unavailable")
                self.assertFalse(learning_capabilities(self.request, self.admin).can_write_routes)

    def test_profile_capabilities_match_mode_role_and_writer(self):
        """身份、业务开关和非空专用写连接须同时满足，不回传连接或操作人。"""
        url = "postgresql:///unused"
        reader = self.admin.model_copy(update={"role": "admin"})
        options = {
            "admin_member_write_enabled": True,
            "admin_member_write_database_url": url,
            "admin_member_account_import_enabled": True,
            "admin_member_account_import_database_url": url,
            "admin_appointment_write_enabled": True,
            "admin_appointment_write_database_url": url,
            "password_reset_enabled": True,
            "admin_password_reset_enabled": True, "admin_password_reset_database_url": url,
            "admin_account_create_enabled": True, "admin_account_create_database_url": url,
            "admin_account_status_enabled": True, "admin_account_status_database_url": url,
            "admin_role_change_enabled": True, "admin_role_change_database_url": url,
            "password_reset_database_url": url,
            "admin_library_write_enabled": True,
            "admin_library_write_database_url": url,
            "admin_notification_write_enabled": True,
            "admin_notification_write_database_url": url,
            "admin_badge_write_enabled": True,
            "admin_badge_write_database_url": " ",
            "certification_write_enabled": True,
            "certification_write_database_url": url,
            "certification_manual_award_write_enabled": True,
            "certification_manual_award_database_url": url,
            "learning_course_confirmation_write_enabled": True,
            "learning_course_confirmation_write_database_url": url,
            "learning_course_confirmation_teacher_map": {"shared": {"operator": "teacher"}},
            "seating_write_enabled": True,
            "seating_write_database_url": url,
        }
        self.app.state.settings = Settings(_env_file=None)
        closed = writeCapabilities(self.request, self.admin)
        self.assertTrue(closed.pop("business_admin"))
        self.assertEqual(len(closed), 19)
        self.assertTrue(all(value is False for value in closed.values()))

        def active_keys(identity):
            flags = writeCapabilities(self.request, identity)
            self.assertTrue(all(isinstance(value, bool) for value in flags.values()))
            return {key for key, enabled in flags.items() if enabled}

        self.app.state.settings = Settings(_env_file=None, auth_mode="shared", **options)
        shared = {
            "password_reset_member", "library_file_write", "notification_write",
            "certification_write", "manual_award_write", "course_confirmation_write",
        }
        shared.update({"admin_password_change_self", "admin_account_create", "admin_account_status"})
        business = {"business_admin", "member_write", "library_folder_write", "seating_write"}
        reader._shared_session = True
        self.assertEqual(active_keys(reader), shared | business | {"member_account_import"})
        reader._shared_session = False
        self.assertEqual(
            active_keys(self.admin),
            shared | business | {"password_reset_admin", "member_account_import", "admin_role_change"},
        )
        self.app.state.settings = Settings(_env_file=None, auth_mode="local", **options)
        self.assertEqual(active_keys(reader), {"library_file_write"})
        self.assertEqual(active_keys(self.admin), business | {"library_file_write", "admin_appointment"})
        self.assertFalse(active_keys(self.admin.model_copy(update={"role": "unknown"})))

    def test_certificate_capability_requires_open_directory_and_read_source(self):
        """证书目录不可达、无学习读取连接或角色无效时均不显示导出入口。"""
        self.app.state.settings = Settings(_env_file=None)
        with TemporaryDirectory() as folder, patch.dict(os.environ, CERTIFICATION_PDF_DIRECTORY=folder):
            self.assertFalse(writeCapabilities(self.request, self.admin)["certificate_export"])
            self.app.state.settings = Settings(_env_file=None, learning_database_url="postgresql:///unused")
            self.assertTrue(writeCapabilities(self.request, self.admin)["certificate_export"])
            unknown = self.admin.model_copy(update={"role": "unknown"})
            self.assertFalse(writeCapabilities(self.request, unknown)["certificate_export"])
            with patch.dict(os.environ, CERTIFICATION_PDF_DIRECTORY=folder + "/missing"):
                self.assertFalse(writeCapabilities(self.request, self.admin)["certificate_export"])

    def test_strict_business_writers_require_their_own_connections(self):
        """逐项验证非账号写开关的缺连接、正常启动及有明确约束的模式冲突。"""
        base = dict(
            _env_file=None,
            production_strict=True,
            cookie_secure=True,
            jwt_secret="x" * 40,
            auth_origins="https://example.org",
            database_url="postgresql:///unused",
            learning_database_url="postgresql:///unused",
            shared_auth_database_url="postgresql:///unused",
            learning_course_creator_map={"operator": "mapped"},
            learning_course_confirmation_teacher_map={"local": {"operator": "teacher"}},
            admin_engagement_operator_map={"operator": "mapped"},
        )
        for prefix in (
            "learning_course_write", "learning_route_write", "learning_task_write", "learning_assignment_write",
            "learning_course_version_write", "learning_course_confirmation_write", "admin_member_write",
            "admin_library_write", "admin_notification_write", "admin_badge_write", "seating_write",
            "certification_write", "certification_manual_award_write",
        ):
            with self.subTest(feature=prefix):
                shared_only = prefix.startswith("certification_")
                key = "certification_manual_award" if prefix == "certification_manual_award_write" else prefix
                connection = key + "_database_url"
                feature = {prefix + "_enabled": True, "auth_mode": "shared" if shared_only else "local"}
                self.assertIn(prefix + "_enabled", Settings.model_fields)
                self.assertIn(connection, Settings.model_fields)
                with self.assertRaisesRegex(ValueError, connection.upper()):
                    validateStartup(Settings(**base, **feature))
                feature[connection] = "postgresql:///unused"
                validateStartup(Settings(**base, **feature))
                if shared_only:
                    feature["auth_mode"] = "local"
                    with self.assertRaisesRegex(ValueError, "AUTH_MODE"):
                        validateStartup(Settings(**base, **feature))

    def test_confirmation_needs_a_usable_mapping_in_the_current_mode(self):
        """确认写入启用时，其他模式的映射和空白值不能满足严格启动条件。"""
        settings = Settings(
            _env_file=None,
            production_strict=True,
            cookie_secure=True,
            jwt_secret="x" * 40,
            auth_origins="https://example.org",
            database_url="postgresql:///unused",
            learning_database_url="postgresql:///unused",
            learning_course_confirmation_write_enabled=True,
            learning_course_confirmation_write_database_url="postgresql:///unused",
        )
        for mapping in ({}, {" ": "teacher"}, {"operator": "  "}):
            settings.learning_course_confirmation_teacher_map = {
                "shared": {"operator": "teacher"},
                "local": mapping,
            }
            with self.subTest(mapping=mapping), self.assertRaisesRegex(ValueError, "TEACHER_MAP"):
                validateStartup(settings)
        settings.learning_course_confirmation_teacher_map["local"] = {"operator": "teacher"}
        validateStartup(settings)

    def test_optional_writer_dependencies(self):
        """座位保持显式开启，通知及徽章在本地模式下必须配置有效操作人。"""
        base = dict(
            _env_file=None,
            production_strict=True,
            cookie_secure=True,
            jwt_secret="x" * 40,
            auth_origins="https://example.org",
            database_url="postgresql:///unused",
            learning_database_url="postgresql:///unused",
        )
        for token in ("false", "1", "yes", ""):
            with patch.dict(os.environ, SEATING_WRITE_ENABLED=token):
                validateStartup(Settings(**base))
        with patch.dict(os.environ, SEATING_WRITE_ENABLED="TRUE"):
            with self.assertRaisesRegex(ValueError, "SEATING_WRITE_DATABASE_URL"):
                validateStartup(Settings(**base))
            validateStartup(Settings(**base, seating_write_database_url="postgresql:///unused"))
        for prefix in ("admin_notification_write", "admin_badge_write"):
            feature = {prefix + "_enabled": True, prefix + "_database_url": "postgresql:///unused"}
            for mapping in ({}, {"operator": " "}):
                with self.subTest(feature=prefix, mapping=mapping), self.assertRaisesRegex(ValueError, "OPERATOR_MAP"):
                    validateStartup(Settings(**base, **feature, admin_engagement_operator_map=mapping))
            validateStartup(Settings(**base, **feature, admin_engagement_operator_map={"operator": "mapped"}))
            shared = Settings(
                **base,
                **feature,
                auth_mode="shared",
                shared_auth_database_url="postgresql:///unused",
            )
            validateStartup(shared)

    def test_export_closes_file_on_stream_failure(self):
        """目录已打开但创建文件流失败时，导出中止且文件描述符已释放。"""
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "sample.pdf").write_bytes(b"%PDF-1.7\n%%EOF\n")
            with patch.object(os, "fdopen", side_effect=OSError("file unavailable")) as stream:
                with self.assertRaises(HTTPException) as failure:
                    pack_certificates(folder, ["certificate-pdf:sample.pdf"])
            self.assertEqual(failure.exception.status_code, 503)
            descriptor = stream.call_args.args[0]
            try:
                os.fstat(descriptor)
            except OSError:
                return
            os.close(descriptor)
            self.fail("导出失败后仍持有文件描述符")

    def test_request_log_matches_error_header_without_logging_input(self):
        """就绪失败保留响应，使用服务端编号关联诊断，不记录查询串或客户端字段。"""
        from app.main import app

        events = []

        async def send(message):
            events.append(message)

        async def receive():
            return {"type": "http.request", "body": b""}

        async def visit():
            async with app.router.lifespan_context(app):
                await app(
                    {
                        "type": "http",
                        "method": "GET",
                        "path": "/ready",
                        "headers": [(b"x-request-id", b"sample-input")],
                        "query_string": b"test=sample-input",
                    },
                    receive,
                    send,
                )

        with patch.object(app.state, "settings", Settings(_env_file=None)), self.assertLogs("app", "INFO") as logs:
            asyncio.run(visit())
        self.assertEqual(events[0]["status"], 503)
        self.assertEqual(json.loads(events[1]["body"]), {"status": "not_ready"})
        identifier = dict(events[0]["headers"])[b"x-request-id"].decode()
        self.assertRegex(identifier, "^[a-f0-9]{32}$")
        output = "\n".join(logs.output)
        for value in (identifier, "status=503", "operation=ready", "elapsed_ms=", "startup", "shutdown"):
            self.assertIn(value, output)
        self.assertNotIn("sample-input", output)
