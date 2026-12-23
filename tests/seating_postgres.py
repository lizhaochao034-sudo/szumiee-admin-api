"""通过 HTTP 验证座位路由，数据库仅使用独占的临时实例。"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
import os
from unittest.mock import patch
from urllib.parse import urlencode
from zipfile import ZipFile

from fastapi import FastAPI, HTTPException

from postgres_fixture import ORIGIN, ROOT, run_isolated
from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.seating.router import router

PREFIX = "/api/auth/seating"
MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class Client:
    """经 ASGI 调用座位路由，替换认证会话的来源。"""

    def __init__(self):
        """装配应用并把只读连接固定在临时数据库。"""
        self.app = FastAPI()
        self.app.include_router(router)
        self.app.state.settings = Settings(_env_file=None, auth_origins=ORIGIN.decode())

    def request(self, method, path, status=200, *, body=None, query=None, upload=None,
                role="super_admin", actor="operator", origin=ORIGIN):
        """发送请求并返回解码结果或原始下载文件。

        Args:
            method: HTTP 方法。
            path: 座位前缀后的路径。
            status: 预期 HTTP 状态码。
            body: 可选 JSON 请求体。
            query: 可选查询参数。
            upload: 工作簿及其表单参数。
            role: 测试会话角色，None 表示未登录。
            actor: 操作者标识。
            origin: 可选的请求来源。

        Returns:
            JSON、下载内容或 None。
        """
        headers = [(b"origin", origin)] if origin else []
        headers += [(b"x-test-role", (role or "").encode()), (b"x-test-actor", actor.encode())]
        data = b""
        if body is not None:
            data = json.dumps(body).encode()
            headers.append((b"content-type", b"application/json"))
        if upload is not None:
            workbook, fields = upload
            separator = b"--seating-regression-boundary\r\n"
            for name, value in fields.items():
                data += separator + f'Content-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
            data += separator + b'Content-Disposition: form-data; name="file"; filename="layout.xlsx"\r\n'
            data += f"Content-Type: {MEDIA}\r\n\r\n".encode() + workbook + b"\r\n"
            data += b"--seating-regression-boundary--\r\n"
            headers.append((b"content-type", b"multipart/form-data; boundary=seating-regression-boundary"))
        events = []

        async def receive():
            """提供完整的请求体。"""
            return {"type": "http.request", "body": data, "more_body": False}

        async def send(event):
            """记录应用响应。"""
            events.append(event)

        asyncio.run(self.app({"type": "http", "method": method, "path": PREFIX + path,
                              "scheme": "http", "root_path": "", "headers": headers,
                              "query_string": urlencode(query or {}).encode()}, receive, send))
        start, response = events
        if status is None:
            return start["status"]
        assert start["status"] == status, (method, path, status, start, response)
        content = response["body"]
        if dict(start["headers"]).get(b"content-type") == MEDIA.encode():
            assert b"attachment" in dict(start["headers"])[b"content-disposition"]
            return content
        return json.loads(content) if content else None


def resolve_admin(request):
    """从测试请求头生成身份，保留实际 Origin 校验。"""
    role = request.headers["x-test-role"]
    if not role:
        raise HTTPException(401, "请先登录")
    return Identity(id=request.headers["x-test-actor"], name="管理员", role=role)


def scene(db, *, serve=None):
    """覆盖旧库回落、模板导入、年度分配和并发布局编辑。

    Args:
        db: 临时 PostgreSQL 集群中的自动提交连接。
        serve: 浏览器用例的阻塞式服务入口，省略时执行后端断言。
    """
    from fastapi import Request

    def identity(request: Request):
        """为 FastAPI 注入每个请求的测试身份。"""
        return resolve_admin(request)

    db.execute("""CREATE ROLE course_writer LOGIN;
        CREATE ROLE seating_writer LOGIN;
        CREATE SCHEMA zg;
        CREATE TABLE zg.classroom(classroom_id text PRIMARY KEY, name text NOT NULL, seat_ids text[]);
        CREATE TABLE zg.account(account_id text PRIMARY KEY, username text NOT NULL, name text, personal jsonb);
        CREATE TABLE zg.member_identity(account_id text PRIMARY KEY, school text);
        INSERT INTO zg.classroom VALUES ('legacy', '一号教室', ARRAY['unmapped']);
        INSERT INTO zg.account VALUES ('camp/a','alice','艾丽丝','{"school":"学院甲"}'),
            ('b','bob','鲍勃',NULL), ('c','carol','卡罗尔',NULL), ('outside','zoe','周同学',NULL);
        INSERT INTO zg.member_identity VALUES ('b','学院甲');
        GRANT USAGE ON SCHEMA zg TO course_writer, seating_writer;
        GRANT SELECT ON ALL TABLES IN SCHEMA zg TO course_writer, seating_writer;""")
    client = Client()
    client.app.dependency_overrides[current_admin] = identity
    request = client.request
    legacy = "/classrooms/legacy/layout"
    year = {"camp_year": 2026}
    assert request("GET", "/classrooms")["items"] == [dict(classroom_id="legacy", name="一号教室", has_layout=False)]
    assert request("GET", legacy, query=year)["layout_revision"] is None
    request("GET", "/camps/2026/members", 503)
    request("GET", "/classrooms", 401, role=None)
    request("POST", "/layout-imports/confirm", 503, body={"preview_id": "00000000-0000-0000-0000-000000000001"})

    db.execute((ROOT / "migrations/shared/seating_draft.sql").read_text(encoding="utf-8"))
    db.execute("""UPDATE zg.account SET camp_periods=ARRAY[2026, 2025] WHERE account_id='camp/a';
        UPDATE zg.account SET camp_periods=ARRAY[2026] WHERE account_id IN ('b','c');
        GRANT SELECT ON ALL TABLES IN SCHEMA zg TO course_writer, seating_writer;
        GRANT UPDATE (account_id) ON zg.account TO seating_writer;
        GRANT INSERT, UPDATE ON zg.classroom TO seating_writer;
        GRANT INSERT, UPDATE ON zg.classroom_layout_cell TO seating_writer;
        GRANT INSERT, UPDATE, DELETE ON zg.seat_assignment, zg.seating_import_preview TO seating_writer;""")
    writer = os.environ["LEARNING_DATABASE_URL"].replace("course_writer@", "seating_writer@")
    with patch.dict(os.environ, SEATING_WRITE_ENABLED="true", SEATING_WRITE_DATABASE_URL=writer):
        # 浏览器服务须在测试临时关闭开关之前读取自己的启动配置。
        if serve is not None:
            return serve()

        client.app.state.settings = Settings(_env_file=None, production_strict=True, auth_origins=ORIGIN.decode())
        with patch.dict(os.environ, SEATING_WRITE_ENABLED="false"):
            exercise(request, legacy, year)


def exercise(request, legacy, year):
    """执行导入、排座和布局事务的 HTTP 断言。

    Args:
        request: 向已装配应用发送 HTTP 请求的函数。
        legacy: 既有教室布局路径。
        year: 读取布局时使用的年度查询参数。
    """
    preview = "/layout-imports/preview"
    confirm = "/layout-imports/confirm"
    template = request("GET", "/layout-imports/template", role="admin")
    sheets = "/layout-imports/sheets"
    assert request("POST", sheets, upload=(template, {})) == {"sheets": ["布局"]}
    request("POST", sheets, 403, role="admin", upload=(template, {}))
    request("POST", sheets, 415, upload=(b"invalid", {}))
    target = {"target_classroom_id": "legacy", "sheet_name": "布局"}
    request("POST", preview, 403, role="admin", upload=(template, target))
    request("POST", preview, 403, origin=b"https://example.invalid", upload=(template, target))
    request("POST", preview, 415, upload=(b"invalid", target))
    bad = request("POST", preview, upload=(invalid_cell(template), target))
    assert bad["preview_id"] is None and bad["errors"][0]["cell"] == "A2"
    pending = request("POST", preview, upload=(template, target))
    assert pending["seat_count"] == 2 and pending["errors"] == []
    assert request("GET", legacy, query=year)["cells"] == []
    key = {"preview_id": pending["preview_id"]}
    request("POST", confirm, 409, body=key, actor="other-admin")
    assert request("POST", confirm, 201, body=key) == {"classroom_id": "legacy", "seat_count": 2}
    request("POST", confirm, 409, body=key)
    request("POST", preview, 409, upload=(template, target))
    other = request("POST", preview, upload=(template, {"new_classroom_name": "二号教室", "sheet_name": "布局"}))
    second_class = request("POST", confirm, 201, body={"preview_id": other["preview_id"]})["classroom_id"]
    assert all(room["has_layout"] for room in request("GET", "/classrooms")["items"])
    layout = request("GET", legacy, query=year)
    assert layout["layout_revision"] == 1 and layout["assigned_count"] == 0
    first, spare = [cell["cell_id"] for cell in layout["cells"] if cell["cell_type"] == "seat"]
    other_layout = request("GET", f"/classrooms/{second_class}/layout", query=year)
    cell = next(cell for cell in other_layout["cells"] if cell["seat_no"] == "01")
    second = cell["cell_id"]
    assert request("GET", "/camps", role="admin") == {"years": [2026, 2025]}
    assert request("GET", "/members/camp/a/camps") == {"years": [2026, 2025]}
    assert request("GET", "/members/outside/camps") == {"years": []}
    assert request("GET", "/camps/2026/schools")["schools"] == ["学院甲", None]
    missing = request("GET", "/camps/2026/members", query={"school_missing": True})
    assert [item["account_id"] for item in missing["items"]] == ["c"]
    request("GET", "/camps/2026/members", 422, query={"school_missing": True, "school": "学院甲"})
    members = request("GET", "/camps/2026/members", query={"school": "学院甲", "limit": 1})
    assert members["next_offset"] == 1 and members["items"][0]["account_id"] == "camp/a"
    assert request("GET", "/camps/2026/members", query={"q": "鲍"})["items"][0]["account_id"] == "b"
    a, b, c = (f"/camps/2026/members/{member}/seat" for member in ("camp/a", "b", "c"))
    request("GET", "/camps/2026/members/outside/seat", 404)
    assert request("GET", a)["seat_assignment"] is None

    def assign(path, target, current=None, occupant=None, status=200):
        """提交目标及双方预期状态。"""
        return request("PUT", path, status, body={"seat_id": target, "expected_current_seat_id": current,
                                                    "expected_target_account_id": occupant})

    assign(a, first)
    assign(b, first, occupant="camp/a", status=409)
    assign(b, second)
    result = assign(a, second, first, "b")
    assert {change["account_id"]: change["seat_assignment"]["seat_id"] for change in result["changes"]} == {
        "camp/a": second, "b": first}
    assign(a, second, first, "b", status=409)
    assign(a.replace("2026", "2025"), first)
    request("DELETE", b, 409, query={"expected_seat_id": second})
    request("DELETE", b, 204, query={"expected_seat_id": first})
    assert request("GET", b)["seat_assignment"] is None
    assert request("GET", a.replace("2026", "2025"))["seat_assignment"]["seat_id"] == first

    def edit(change, status=200):
        """按版本 1 修改既有教室。"""
        return request("PATCH", legacy, status, body={"expected_layout_revision": 1, "changes": [change]})

    edit({"operation": "set_seat_active", "cell_id": first, "is_active": False}, 409)
    edit({"operation": "move_seat", "cell_id": spare, "row_no": 2, "col_no": 1}, 409)
    result = edit({"operation": "move_seat", "cell_id": spare, "row_no": 3, "col_no": 1})
    assert result["layout_revision"] == 2
    assert any(cell["cell_id"] == spare and cell["seat_no"] == "02" for cell in result["cells"])
    edit({"operation": "add_seat", "row_no": 3, "col_no": 3}, 409)

    with ThreadPoolExecutor(max_workers=2) as pool:
        place = pool.submit(request, "PUT", c, None, body={"seat_id": spare, "expected_current_seat_id": None,
                                                          "expected_target_account_id": None})
        stop = pool.submit(request, "PATCH", legacy, None, body={"expected_layout_revision": 2,
            "changes": [{"operation": "set_seat_active", "cell_id": spare, "is_active": False}]})
        assert sorted([place.result(), stop.result()]) == [200, 409]
    current = next(cell for cell in request("GET", legacy, query=year)["cells"] if cell["cell_id"] == spare)
    assert (current["assignment"] is not None) == current["is_active"]


def invalid_cell(template):
    """将模板中的首个座位标记替换成非法内容。"""
    out = BytesIO()
    with ZipFile(BytesIO(template)) as source, ZipFile(out, "w") as modified:
        for name in source.namelist():
            data = source.read(name)
            if name == "xl/worksheets/sheet1.xml":
                data = data.replace("<t>座</t>".encode(), "<t>错误</t>".encode(), 1)
            modified.writestr(name, data)
    return out.getvalue()


if __name__ == "__main__":
    with patch.dict(os.environ, SEATING_WRITE_ENABLED="false", SEATING_WRITE_DATABASE_URL=""):
        run_isolated(scene)
    print("A55–A64 isolated PostgreSQL regression passed")
