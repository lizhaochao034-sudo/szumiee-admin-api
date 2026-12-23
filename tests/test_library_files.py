"""通过 ASGI 和临时 Unix socket PostgreSQL 验证 A41–A46。"""

import asyncio
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import SpooledTemporaryFile, TemporaryDirectory
from unittest import SkipTest, TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from sqlalchemy import event

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.core.database import database_engine
from app.learning.dependencies import learning_engine
from app.library.folder_router import router as folders
from app.library.router import route_archives_router, router

ROOT = "/api/auth/library/files"
ARCHIVES = "/api/auth/library/route-archives"
FOLDERS = "/api/auth/library/folders"
PG_BIN = Path(os.environ.get("TEST_LIBRARY_PG_BIN", "/usr/lib/postgresql/18/bin"))


class LibraryFileTests(TestCase):
    """完整文件生命周期在隔离库执行，不读取实际业务连接。"""

    @classmethod
    def setUpClass(cls):
        """初始化仅接受独立 Unix socket 连接的 PostgreSQL。"""
        if not all((PG_BIN / name).is_file() for name in ("pg_ctl", "initdb")) or os.getuid() == 0:
            raise SkipTest("需要本机 PostgreSQL 服务端工具和非 root 测试用户")
        directory = Path(cls.enterClassContext(TemporaryDirectory(prefix="admin-library-files-")))
        data = directory / "data"
        subprocess.run([PG_BIN / "initdb", "-D", data, "-A", "trust", "-U", "fixture"],
                       check=True, capture_output=True)
        subprocess.run([PG_BIN / "pg_ctl", "-D", data, "-l", directory / "pg.log", "-o",
                        f"-c listen_addresses= -k {directory}", "-w", "start"], check=True, capture_output=True)
        cls.addClassCleanup(subprocess.run, [PG_BIN / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop"],
                            check=True, capture_output=True)
        cls.url = f"postgresql+psycopg://fixture@/postgres?host={directory}"
        cls.engine = database_engine(cls.url)
        cls.addClassCleanup(cls.engine.dispose)
        cls.addClassCleanup(learning_engine(cls.url).dispose)

    def setUp(self):
        """为每项测试恢复最小基线和两份资料迁移。"""
        with self.engine.begin() as connection:
            connection.exec_driver_sql("DROP SCHEMA IF EXISTS zg CASCADE; CREATE SCHEMA zg")
        for name in ("admin_library_folders", "admin_library", "admin_library"):
            with self.engine.connect() as connection:
                connection.exec_driver_sql(Path(f"migrations/shared/{name}.sql").read_text())
                connection.commit()
        self.app = FastAPI()
        self.app.state.settings = Settings(_env_file=None, learning_database_url=self.url)
        self.app.include_router(router)
        self.app.include_router(folders)
        self.app.include_router(route_archives_router)
        self.admin = Identity(id="owner", name="管理员", role="admin")
        self.app.dependency_overrides[current_admin] = lambda: self.admin
        self.enterContext(patch.dict(os.environ, {"ADMIN_LIBRARY_WRITE_ENABLED": "true",
                                                "ADMIN_LIBRARY_WRITE_DATABASE_URL": self.url}))

    def request(self, method, path, payload=None, *, origin=True, mime="application/json", raw=False):
        """在内存发起请求，支持 JSON 及原样 multipart。"""
        clean, _, query = path.partition("?")
        headers = [(b"content-type", mime.encode())]
        if origin:
            headers.append((b"origin", b"http://localhost:5173"))
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        output = []

        async def receive():
            """提供本次 HTTP 请求的完整数据。"""
            return {"type": "http.request", "body": body, "more_body": False}

        async def send(message):
            """收集响应状态、标头及正文。"""
            output.append(message)

        asyncio.run(self.app({"type": "http", "method": method, "path": clean, "query_string": query.encode(),
                              "headers": headers, "scheme": "http", "root_path": ""}, receive, send))
        response_headers = dict(output[0]["headers"])
        self.assertEqual(response_headers[b"cache-control"], b"no-store")
        data = b"".join(event.get("body", b"") for event in output[1:])
        return output[0]["status"], data if raw else json.loads(data), response_headers

    def upload(self, filename="资料.txt", data=b"first", *, origin=True, **fields):
        """以独立边界编码一次上传并派发给 HTTP 接口。"""
        boundary = uuid4().hex
        parts = [f'Content-Disposition: form-data; name="{key}"\r\n\r\n{value}'.encode()
                 for key, value in {"purpose": "general", **fields}.items()]
        parts.append(f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
                     'Content-Type: text/html\r\n\r\n'.encode() + data)
        delimiter = f"--{boundary}".encode()
        body = b"".join(delimiter + b"\r\n" + part + b"\r\n" for part in parts) + delimiter + b"--\r\n"
        return self.request("POST", ROOT, body, mime=f"multipart/form-data; boundary={boundary}", origin=origin)

    def test_short_read_does_not_create_a_file(self):
        """临时文件短读时不生成资料及版本记录，重试可恢复。"""
        with patch.object(SpooledTemporaryFile, "read", return_value=b"fir"):
            status, _, headers = self.upload(data=b"first")
        self.assertEqual(status, 503)
        self.assertIn(b"x-request-id", headers)
        self.assertEqual(self.request("GET", ROOT)[1]["items"], [])
        self.assertEqual(self.upload(data=b"first")[0], 201)

    def test_strict_file_and_folder_switches_use_the_same_source(self):
        """环境与严格配置不同时，资料和目录均以启动配置为准。"""
        self.admin = Identity(id="owner", name="管理员", role="super_admin")
        self.app.state.settings = Settings(_env_file=None, production_strict=True, admin_library_write_enabled=False)
        self.assertEqual(self.upload()[0], 503)
        body = {"name": "资料目录", "kind": "general"}
        self.assertEqual(self.request("POST", FOLDERS, body)[0], 503)
        self.app.state.settings = Settings(_env_file=None, production_strict=True)
        with patch.dict(os.environ, ADMIN_LIBRARY_WRITE_ENABLED="false"):
            self.assertEqual(self.upload()[0], 201)
            self.assertEqual(self.request("POST", FOLDERS, body)[0], 201)

    def install_route_archive_sources(self):
        """在临时库落地归档查询用到的正式表结构。"""
        self.install_course_usage_schema()
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                CREATE TABLE zg.route (route_id text PRIMARY KEY, name text NOT NULL, status text NOT NULL);
                CREATE TABLE zg.account (account_id text PRIMARY KEY, route_id text);
                INSERT INTO zg.account (account_id) VALUES ('operator');
            """)
        for name in ("admin_route_workflow", "route_distribution"):
            with self.engine.connect() as connection:
                connection.exec_driver_sql(Path(f"migrations/shared/{name}.sql").read_text())
                connection.commit()

    def test_route_archives_pin_file_bytes_and_page_verified_rows(self):
        """归档查询固定课程和资料版本，过滤未归档路线并跨页去重。"""
        self.install_route_archive_sources()
        _, file, _ = self.upload(filename="旧文件.txt")
        file_id = file["file_id"]
        self.assertEqual(self.upload(filename="新文件.txt", data=b"second", replace_file_id=file_id,
                                     expected_version=1)[0], 201)
        old_pin = {"library_file_id": file_id, "library_content_version": 1}
        new_pin = {**old_pin, "library_content_version": 2}
        old_version, new_version = str(uuid4()), str(uuid4())
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                INSERT INTO zg.course VALUES ('course', '当前课程');
                INSERT INTO zg.route VALUES ('r', '当前路线', 'archived'), ('active', '当前路线', 'published');
                INSERT INTO zg.admin_route_archive VALUES ('r', '测试', 'operator', '2026-03-01Z');
            """)
            for number, version, snapshot, published_at in (
                (1, old_version, {"materials": [old_pin, {"url": "https://example.invalid/"}],
                                  "chapters": [{"library_materials": [old_pin, new_pin]}]}, "2026-01-01Z"),
                (2, new_version, {"materials": [new_pin], "chapters": []}, "2026-04-01Z"),
            ):
                connection.exec_driver_sql("""
                    INSERT INTO zg.admin_course_version
                        (course_id, version_id, version_number, draft_revision, name, snapshot, published_by, published_at)
                    VALUES ('course', %s, %s, %s, '课程', CAST(%s AS jsonb), 'operator', %s)
                """, (version, number, str(number) * 64, json.dumps(snapshot), published_at))
            release = {"name": "历史路线", "stages": [{"courses": [
                {"course_id": "course", "course_version_id": old_version},
            ]}]}
            connection.exec_driver_sql("""
                INSERT INTO zg.learning_route_release (route_id, snapshot, published_updated_at, published_at)
                SELECT route_id, CAST(%s AS jsonb), '2026-02-01Z', '2026-02-01Z' FROM zg.route
            """, (json.dumps(release),))

        self.assertEqual(self.request("GET", ARCHIVES)[0], 403)
        self.admin = Identity(id="someone-else", name="超管", role="super_admin")
        status, first, _ = self.request("GET", ARCHIVES + "?limit=1")
        self.assertEqual(status, 200, first)
        self.assertEqual(first, {"items": [{"route_id": "r", "route_name": "历史路线", "file_id": file_id,
                                          "title": file["title"], "filename": "旧文件.txt", "content_version": 1}],
                                 "next_offset": 1, "partial": False})
        _, second, _ = self.request("GET", ARCHIVES + "?limit=1&offset=1")
        self.assertEqual(second["items"][0]["filename"], "新文件.txt")
        self.assertEqual(second["items"][0]["content_version"], 2)
        self.assertIsNone(second["next_offset"])
        self.assertFalse(second["partial"])
        self.assertEqual(self.request("GET", f"{ROOT}/{file_id}/content?content_version=1", raw=True)[:2],
                         (200, b"first"))
        self.assertEqual(self.request("GET", ARCHIVES + "?offset=2")[1],
                         {"items": [], "next_offset": None, "partial": False})
        for query in ("limit=0", "limit=101", "offset=-1", "offset=1000001"):
            self.assertEqual(self.request("GET", f"{ARCHIVES}?{query}")[0], 422)

        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                INSERT INTO zg.route VALUES ('no-release', '无发布', 'archived');
                INSERT INTO zg.admin_route_archive VALUES ('no-release', '测试', 'operator', '2026-05-01Z');
            """)
            release["stages"][0]["courses"].extend([
                {"course_id": "other-course", "course_version_id": new_version},
                {"course_id": "course"},
            ])
            connection.exec_driver_sql("""
                UPDATE zg.learning_route_release SET snapshot = CAST(%s AS jsonb) WHERE route_id = 'r'
            """, (json.dumps(release),))
        _, partial, _ = self.request("GET", ARCHIVES)
        self.assertEqual(len(partial["items"]), 2)
        self.assertTrue(partial["partial"])
        self.assertTrue(self.request("GET", ARCHIVES + "?offset=1000000")[1]["partial"])
        with self.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE zg.admin_library_file SET archived_at = now()")
        self.assertEqual(self.request("GET", ARCHIVES)[1], {"items": [], "next_offset": None, "partial": True})

    def test_route_archives_require_readable_sources(self):
        """缺表或缺授权返回服务不可用，完整空库可验证为空。"""
        self.admin = Identity(id="owner", name="超管", role="super_admin")
        self.assertEqual(self.request("GET", ARCHIVES)[0], 503)
        self.install_route_archive_sources()
        self.assertEqual(self.request("GET", ARCHIVES)[:2], (200, {
            "items": [], "next_offset": None, "partial": False,
        }))
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                CREATE ROLE archive_reader LOGIN;
                GRANT USAGE ON SCHEMA zg TO archive_reader;
                GRANT SELECT ON ALL TABLES IN SCHEMA zg TO archive_reader;
                REVOKE SELECT ON zg.admin_course_version FROM archive_reader;
            """)
        reader_url = self.url.replace("fixture@", "archive_reader@")
        self.addCleanup(learning_engine(reader_url).dispose)
        self.app.state.settings = Settings(_env_file=None, learning_database_url=reader_url)
        self.assertEqual(self.request("GET", ARCHIVES)[0], 503)

    def test_course_usages_unknown_without_course_schema(self):
        """课程迁移缺失时，超管仍能读取现有资料详情。"""
        status, created, _ = self.upload()
        self.assertEqual(status, 201, created)
        self.assertNotIn("course_usages", created)
        self.admin = Identity(id="owner", name="管理员", role="super_admin")
        status, detail, _ = self.request("GET", f"{ROOT}/{created['file_id']}")
        self.assertEqual(status, 200, detail)
        self.assertIsNone(detail["course_usages"])
        self.assertEqual(detail["references"], [])

    def install_course_usage_schema(self):
        """在临时库中安装三种课程引用来源。"""
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                CREATE TABLE zg.course (course_id text PRIMARY KEY, name text NOT NULL);
                CREATE TABLE zg.chapter (course_id text, chapter_id text, name text NOT NULL,
                                         PRIMARY KEY (course_id, chapter_id));
                CREATE TABLE zg.course_material (course_id text, oss_key text, url text);
            """)
        for name in ("admin_course_library_material", "admin_chapter_library_material", "admin_course_versions"):
            with self.engine.connect() as connection:
                connection.exec_driver_sql(Path(f"migrations/shared/{name}.sql").read_text())
                connection.commit()

    def test_course_usages_preserve_draft_and_historical_pins(self):
        """同一资料替换后，草稿与多个历史发布定位各自绑定内容版本。"""
        self.install_course_usage_schema()
        _, file, _ = self.upload()
        file_id = file["file_id"]
        path = f"{ROOT}/{file_id}"
        status, patched, _ = self.request("PATCH", path, {
            "expected_version": 1, "add_references": [{"kind": "course", "target_id": "manual-only"}],
        })
        self.assertEqual(status, 200, patched)
        self.assertNotIn("course_usages", patched)
        self.assertEqual(self.upload(data=b"second", replace_file_id=file_id, expected_version=2)[0], 201)
        _, other, _ = self.upload(filename="其他.txt")
        version_one, version_two = str(uuid4()), str(uuid4())
        old_pin = {"library_file_id": file_id, "library_content_version": 1}
        new_pin = {**old_pin, "library_content_version": 2}
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                INSERT INTO zg.course VALUES ('course/one', '更名后课程'), ('course/two', '其他课程');
                INSERT INTO zg.chapter VALUES ('course/one', 'same-chapter', '更名后章节'),
                    ('course/two', 'same-chapter', '其他课程同编号章节');
            """)
            connection.exec_driver_sql("""
                INSERT INTO zg.course_material (course_id, library_file_id, library_content_version)
                VALUES ('course/one', %s, 2), ('course/one', %s, 2)
            """, (file_id, file_id))
            connection.exec_driver_sql("""
                INSERT INTO zg.admin_chapter_library_material
                VALUES ('course/one', 'same-chapter', 1, %s, 2, '资料')
            """, (file_id,))
            for number, version, name, snapshot in (
                (1, version_one, "旧版课程", {"materials": [old_pin, old_pin], "chapters": [
                    {"chapter_id": "removed-chapter", "name": "已移除章节", "library_materials": [old_pin]},
                ]}),
                (2, version_two, "新版课程", {"chapters": [
                    {"chapter_id": "same-chapter", "name": "发布时章节", "library_materials": [new_pin]},
                ]}),
            ):
                connection.exec_driver_sql("""
                    INSERT INTO zg.admin_course_version
                        (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
                    VALUES ('course/one', %s, %s, %s, %s, CAST(%s AS jsonb), 'different-owner')
                """, (version, number, str(number) * 64, name, json.dumps(snapshot)))

        status, own, _ = self.request("GET", path)
        self.assertEqual(status, 200, own)
        self.assertIsNone(own["course_usages"])
        self.assertEqual(own["references"], [{"kind": "course", "target_id": "manual-only"}])
        self.admin = Identity(id="someone-else", name="管理员", role="admin")
        self.assertEqual(self.request("GET", path)[0], 404)
        self.admin = Identity(id="someone-else", name="超级管理员", role="super_admin")
        status, detail, _ = self.request("GET", path)
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["content_version"], 2)
        self.assertEqual(detail["reference_count"], 1)
        self.assertEqual(detail["course_usages"], [
            {"source": source, "course_id": "course/one", "course_name": name, "course_version_id": version,
             "course_version_number": number, "chapter_id": chapter, "chapter_name": chapter_name,
             "content_version": content_version}
            for source, name, version, number, chapter, chapter_name, content_version in (
                ("draft", "更名后课程", None, None, None, None, 2),
                ("draft", "更名后课程", None, None, "same-chapter", "更名后章节", 2),
                ("published", "新版课程", version_two, 2, "same-chapter", "发布时章节", 2),
                ("published", "旧版课程", version_one, 1, None, None, 1),
                ("published", "旧版课程", version_one, 1, "removed-chapter", "已移除章节", 1),
            )
        ])
        self.assertEqual(self.request("GET", f"{ROOT}/{other['file_id']}")[1]["course_usages"], [])
        self.assertNotIn("course_usages", self.request("GET", ROOT)[1]["items"][0])
        status, _, _ = self.request("DELETE", f"{ROOT}/{other['file_id']}?expected_version=1")
        self.assertEqual(status, 200)
        self.assertEqual(self.request("GET", f"{ROOT}/{other['file_id']}")[0], 404)

    def test_course_usages_unknown_when_read_grant_is_missing(self):
        """资料读角色缺少其中一项课程来源权限时，返回不可用且保留资料详情。"""
        self.install_course_usage_schema()
        _, file, _ = self.upload()
        path = f"{ROOT}/{file['file_id']}"
        with self.engine.begin() as connection:
            connection.exec_driver_sql("""
                CREATE ROLE library_usage_reader LOGIN;
                GRANT USAGE ON SCHEMA zg TO library_usage_reader;
                GRANT SELECT ON ALL TABLES IN SCHEMA zg TO library_usage_reader;
                REVOKE SELECT ON zg.admin_chapter_library_material FROM library_usage_reader;
            """)
        read_url = self.url.replace("://fixture@", "://library_usage_reader@")
        self.addCleanup(learning_engine(read_url).dispose)
        self.app.state.settings = Settings(_env_file=None, learning_database_url=read_url)
        self.admin = Identity(id="owner", name="超级管理员", role="super_admin")
        status, detail, _ = self.request("GET", path)
        self.assertEqual(status, 200, detail)
        self.assertIsNone(detail["course_usages"])
        self.assertEqual(detail["file_id"], file["file_id"])
        with self.engine.begin() as connection:
            connection.exec_driver_sql("GRANT SELECT ON zg.admin_chapter_library_material TO library_usage_reader")
        status, detail, _ = self.request("GET", path)
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["course_usages"], [])

    def test_folder_counts_match_direct_visible_active_contents(self):
        """验证分页、直接子级、活跃状态、管理员范围及路径终点。"""
        self.admin = Identity(id="owner", name="管理员", role="super_admin")

        def folder(name, parent_id=None):
            """创建测试目录并返回 ID。"""
            code, result, _ = self.request("POST", FOLDERS, {"name": name, "kind": "general", "parent_id": parent_id})
            self.assertEqual(code, 201, result)
            self.assertNotIn("file_count", result)
            self.assertNotIn("subtree_file_count", result)
            return result["folder_id"]

        root = folder("a")
        child = folder("child", root)
        grandchild = folder("grandchild", child)
        hidden = folder("hidden", root)
        blocked = folder("blocked", hidden)
        empty = folder("b")
        folder("c")
        archived_root = folder("d")
        status, result, _ = self.request("PATCH", f"{FOLDERS}/{archived_root}", {
            "expected_version": 1, "archived": True,
        })
        self.assertEqual(status, 200, result)
        self.assertNotIn("subtree_file_count", result)

        self.assertEqual(self.upload(folder_id=blocked)[0], 201)
        # 模拟遗留数据在已归档祖先下仍有活跃文件。
        with self.engine.begin() as connection:
            connection.exec_driver_sql(
                "UPDATE zg.admin_library_folder SET archived_at = now() WHERE folder_id = %s", (hidden,),
            )
        for destination in (root, child, grandchild, None):
            fields = {} if destination is None else {"folder_id": destination}
            self.assertEqual(self.upload(**fields)[0], 201)
        code, archived, _ = self.upload(folder_id=root)
        self.assertEqual(code, 201, archived)
        self.assertEqual(self.request("DELETE", f"{ROOT}/{archived['file_id']}?expected_version=1")[0], 200)
        self.admin = Identity(id="other", name="其他管理员", role="admin")
        self.assertEqual(self.upload(folder_id=root)[0], 201)

        self.app.state.settings.auth_mode = "shared"
        self.assertEqual(self.upload(folder_id=grandchild)[0], 201)
        self.app.state.settings.auth_mode = "local"

        engine = learning_engine(self.url)
        grouped_ids = []

        def capture(connection, cursor, statement, parameters, context, executemany):
            """记录实际聚合语句传入的目录 ID。"""
            if "GROUP BY" in statement:
                grouped_ids.append([str(value) for value in parameters["ids"]])

        event.listen(engine, "before_cursor_execute", capture)
        try:
            code, page, _ = self.request("GET", FOLDERS + "?limit=2")
        finally:
            event.remove(engine, "before_cursor_execute", capture)
        self.assertEqual(code, 200, page)
        self.assertEqual(page["next_offset"], 2)
        self.assertEqual([(item["folder_id"], item["child_folder_count"], item["file_count"])
                          for item in page["items"]], [(root, 1, 1), (empty, 0, 0)])
        self.assertEqual([item["subtree_file_count"] for item in page["items"]], [1, 0])
        self.assertEqual(grouped_ids, [[root, empty], [root, empty], [root, empty]])
        files = self.request("GET", f"{ROOT}?folder_id={root}")[1]["items"]
        self.assertEqual(len(files), 1)
        self.assertEqual(self.request("GET", FOLDERS + "?include_archived=true")[0], 403)

        self.admin = Identity(id="owner", name="管理员", role="super_admin")
        page = self.request("GET", FOLDERS + "?include_archived=true&limit=1")[1]
        self.assertEqual((page["items"][0]["child_folder_count"], page["items"][0]["file_count"]), (1, 2))
        self.assertEqual(page["items"][0]["subtree_file_count"], 5)
        code, archived_page, _ = self.request("GET", FOLDERS + "?include_archived=true&offset=3&limit=1")
        self.assertEqual(code, 200, archived_page)
        self.assertEqual(archived_page["items"][0]["folder_id"], archived_root)
        self.assertEqual(archived_page["items"][0]["subtree_file_count"], 0)
        code, children, _ = self.request("GET", f"{FOLDERS}?parent_id={root}")
        self.assertEqual(code, 200, children)
        self.assertNotIn("subtree_file_count", children["items"][0])
        code, path, _ = self.request("GET", f"{FOLDERS}/{child}/path")
        self.assertEqual(code, 200, path)
        self.assertEqual([item["folder_id"] for item in path], [root, child])
        self.assertNotIn("child_folder_count", path[0])
        self.assertNotIn("file_count", path[0])
        for item in path:
            self.assertNotIn("subtree_file_count", item)
        self.assertEqual((path[-1]["child_folder_count"], path[-1]["file_count"]), (1, 1))
        self.assertEqual(self.request("GET", f"{FOLDERS}/{hidden}/path")[0], 404)

    def test_folder_counts_survive_missing_or_unreadable_file_storage(self):
        """用目录专用读账号验证无文件权限和缺表时的 HTTP 降级。"""
        self.admin = Identity(id="owner", name="管理员", role="super_admin")
        code, root, _ = self.request("POST", FOLDERS, {"name": "资料", "kind": "general"})
        self.assertEqual(code, 201, root)
        folder_id = root["folder_id"]
        code, child, _ = self.request("POST", FOLDERS, {"name": "子目录", "kind": "general", "parent_id": folder_id})
        self.assertEqual(code, 201, child)
        with self.engine.begin() as connection:
            connection.exec_driver_sql("CREATE ROLE folder_count_reader LOGIN")
            connection.exec_driver_sql("GRANT USAGE ON SCHEMA zg TO folder_count_reader")
            connection.exec_driver_sql("GRANT SELECT ON zg.admin_library_folder TO folder_count_reader")
        reader_url = self.url.replace("fixture@", "folder_count_reader@")
        self.addCleanup(learning_engine(reader_url).dispose)
        self.app.state.settings = Settings(_env_file=None, learning_database_url=reader_url)
        for source in ("no permission", "no table"):
            with self.subTest(source=source):
                if source == "no table":
                    with self.engine.begin() as connection:
                        connection.exec_driver_sql("ALTER TABLE zg.admin_library_file RENAME TO unread_file_fixture")
                code, page, _ = self.request("GET", FOLDERS)
                self.assertEqual(code, 200, page)
                self.assertEqual((page["items"][0]["child_folder_count"], page["items"][0]["file_count"]), (1, None))
                self.assertIsNone(page["items"][0]["subtree_file_count"])
                code, path, _ = self.request("GET", f"{FOLDERS}/{folder_id}/path")
                self.assertEqual(code, 200, path)
                self.assertEqual((path[-1]["child_folder_count"], path[-1]["file_count"]), (1, None))
                code, empty, _ = self.request("GET", FOLDERS + "?offset=10")
                self.assertEqual((code, empty), (200, {"items": [], "next_offset": None}))

    def test_file_lifecycle(self):
        """验证目录、关键词、引用、换版、下载和受限归档。"""
        self.admin = Identity(id="owner", name="管理员", role="super_admin")
        code, folder, _ = self.request("POST", FOLDERS, {"name": "资料", "kind": "general"})
        self.assertEqual(code, 201, folder)
        folder_id = folder["folder_id"]
        code, created, _ = self.upload(folder_id=folder_id)
        self.assertEqual(code, 201, created)
        self.assertEqual((created["version"], created["content_version"]), (1, 1))
        self.assertEqual(self.request("PATCH", FOLDERS + "/" + folder_id,
                                      {"expected_version": 1, "archived": True})[0], 409)
        file_id = created["file_id"]
        path = ROOT + "/" + file_id
        ref = {"kind": "course", "target_id": "course_01"}
        code, edited, _ = self.request("PATCH", path, {"expected_version": 1, "title": "新标题",
                                                      "category": "讲义", "add_references": [ref]})
        self.assertEqual(code, 200, edited)
        self.assertEqual(edited["references"], [ref])
        code, listing, _ = self.request("GET", ROOT + f"?folder_id={folder_id}&q=%E6%96%B0&include_references=true")
        self.assertEqual(code, 200, listing)
        self.assertEqual([(item["file_id"], item["reference_count"]) for item in listing["items"]], [(file_id, 1)])
        self.assertEqual(self.request("DELETE", path + "?expected_version=2")[0], 409)
        self.assertEqual(self.upload(replace_file_id=file_id, expected_version=1)[0], 409)
        code, changed, _ = self.upload("新资料.txt", b"second", replace_file_id=file_id, expected_version=2)
        self.assertEqual(code, 201, changed)
        self.assertEqual((changed["version"], changed["content_version"]), (3, 2))
        code, download, headers = self.request("GET", path + "/content", raw=True)
        self.assertEqual((code, download), (200, b"second"))
        old = self.request("GET", path + "/content?content_version=1", raw=True)
        self.assertEqual(old[:2], (200, b"first"))
        self.assertNotEqual(old[2][b"content-disposition"], headers[b"content-disposition"])
        self.assertEqual(self.request("GET", path + "/content?content_version=3")[0], 404)
        self.assertEqual(self.request("GET", path + "/content?content_version=0")[0], 422)
        owner = self.admin
        self.admin = Identity(id="other", name="其他管理员", role="admin")
        self.assertEqual(self.request("GET", path + "/content?content_version=1")[0], 404)
        self.admin = owner
        self.assertEqual(headers[b"content-type"], b"application/octet-stream")
        self.assertTrue(headers[b"content-disposition"].startswith(b"attachment; filename*=UTF-8''%"))
        self.assertEqual(self.request("GET", path + "/content?disposition=preview")[0], 415)
        self.assertEqual(self.request("PATCH", path, {"expected_version": 3, "remove_references": [ref]})[0], 200)
        code, archive, _ = self.request("DELETE", path + "?expected_version=4")
        self.assertEqual((code, archive.get("version")), (200, 5), archive)
        self.assertEqual(self.request("GET", path + "/content?content_version=1")[0], 404)
        self.assertEqual(self.request("GET", path + "/content")[0], 404)
        self.assertEqual(self.request("GET", path)[0], 404)

    def test_badge_icon_blocks_archive(self):
        """资料换版保留徽章原图，归档需等图标解除引用。"""
        png = bytes.fromhex("89504e470d0a1a0a")
        code, item, _ = self.upload("icon.png", png + b"original")
        self.assertEqual(code, 201, item)
        file_id = item["file_id"]
        with self.engine.connect() as connection:
            connection.exec_driver_sql("CREATE TABLE zg.badge (badge_id text PRIMARY KEY)")
            connection.exec_driver_sql(Path("migrations/shared/admin_badge_icons.sql").read_text())
            connection.exec_driver_sql("INSERT INTO zg.badge VALUES ('badge_1')")
            connection.exec_driver_sql("INSERT INTO zg.admin_badge_icon VALUES ('badge_1', %s, 1)", (file_id,))
            connection.commit()
        code, replacement, _ = self.upload("icon.png", png + b"replacement",
                                           replace_file_id=file_id, expected_version=1)
        self.assertEqual((code, replacement.get("content_version")), (201, 2))
        path = ROOT + "/" + file_id + "?expected_version=2"
        self.assertEqual(self.request("DELETE", path)[0], 409)
        with self.engine.begin() as connection:
            self.assertEqual(connection.exec_driver_sql("SELECT content_version FROM zg.admin_badge_icon").scalar(), 1)
            connection.exec_driver_sql("DELETE FROM zg.admin_badge_icon WHERE badge_id = 'badge_1'")
        self.assertEqual(self.request("DELETE", path)[0], 200)

    def test_write_gate_visibility_and_preview(self):
        """覆盖独立写开关、来源、同角色隔离和内联类型控制。"""
        with patch.dict(os.environ, {"ADMIN_LIBRARY_WRITE_ENABLED": "false"}):
            self.assertEqual(self.upload()[0], 503)
        with patch.dict(os.environ, {"ADMIN_LIBRARY_WRITE_DATABASE_URL": ""}):
            self.assertEqual(self.upload()[0], 503)
        self.assertEqual(self.upload(origin=False)[0], 403)
        self.assertEqual(self.upload("a.svg", b"image", purpose="avatar")[0], 415)
        self.assertEqual(self.upload("a.png", b"image", purpose="avatar")[0], 415)
        png = b"\x89PNG\r\n\x1a\n" + b"sample"
        code, result, _ = self.upload("a.png", png, purpose="avatar")
        self.assertEqual(code, 201, result)
        path = ROOT + "/" + result["file_id"]
        self.admin = Identity(id="other", name="管理员", role="admin")
        self.assertEqual(self.request("GET", ROOT)[1]["items"], [])
        self.assertEqual(self.request("GET", path)[0], 404)
        self.assertEqual(self.request("GET", path + "/content")[0], 404)
        self.assertEqual(self.request("PATCH", path, {"expected_version": 1, "title": "不可改"})[0], 404)
        self.admin = Identity(id="other", name="管理员", role="super_admin")
        code, data, headers = self.request("GET", path + "/content?disposition=preview", raw=True)
        self.assertEqual((code, data, headers[b"content-type"]), (200, png, b"image/png"))
        self.assertEqual(headers[b"x-content-type-options"], b"nosniff")

    def test_concurrent_stale_edit_and_pagination(self):
        """并发提交同一资料版本只有一次成功，排序支持继续分页。"""
        code, result, _ = self.upload()
        self.assertEqual(code, 201, result)
        path = ROOT + "/" + result["file_id"]
        with ThreadPoolExecutor(max_workers=2) as threads:
            codes = list(threads.map(lambda title: self.request("PATCH", path,
                                     {"expected_version": 1, "title": title})[0], ("甲", "乙")))
        self.assertEqual(sorted(codes), [200, 409])
        self.assertEqual(self.upload("b.txt")[0], 201)
        first = self.request("GET", ROOT + "?limit=1")[1]
        second = self.request("GET", ROOT + "?limit=1&offset=1")[1]
        self.assertEqual(first["next_offset"], 1)
        self.assertIsNone(second["next_offset"])
        self.assertEqual(second["items"][0]["file_id"], result["file_id"])
