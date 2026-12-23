"""在隔离 PostgreSQL 中验证成员开户预览和独立唯一约束。"""

import os
from uuid import UUID

import psycopg
from fastapi import FastAPI
from postgres_fixture import ROOT, run_isolated
from shared_course_create import request
from sqlalchemy.engine import make_url

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.members.account_imports import router


def scenario(owner):
    """验证来自只读账号的预览逐行提示、访问规则和历史冲突处置。

    Args:
        owner: 连接临时 PostgreSQL 集群的初始化连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.acct_personal AS (student_number text);
        CREATE TABLE zg.account (
            account_id text PRIMARY KEY, username text UNIQUE, personal zg.acct_personal
        );
        CREATE TABLE zg.service_account (account_id uuid PRIMARY KEY, username varchar(128));
        CREATE ROLE preview_auth_reader LOGIN;
        CREATE ROLE roster_reader LOGIN;
        GRANT USAGE ON SCHEMA zg TO roster_reader;
        GRANT SELECT ON zg.account, zg.service_account TO roster_reader;
        INSERT INTO zg.account VALUES ('a', 'profile-user', ROW('009')::zg.acct_personal);
        INSERT INTO zg.service_account VALUES (gen_random_uuid(), 'login-user'),
            (gen_random_uuid(), 'login-user');
    """)
    app = FastAPI()
    reader_url = make_url(os.environ["DATABASE_URL"]).set(username="roster_reader")
    auth_url = reader_url.set(username="preview_auth_reader")
    app.state.settings = Settings(
        auth_mode="shared",
        shared_auth_database_url=auth_url.render_as_string(),
        learning_database_url=reader_url.render_as_string(),
        admin_member_account_import_enabled=False,
    )
    app.include_router(router)
    app.dependency_overrides[current_admin] = lambda: Identity(id="operator", name="管理员", role="super_admin")
    path = "/api/auth/member-account-imports/preview"
    fresh = {"name": "测试成员", "school": "学校", "major": "专业", "grade": "2026", "student_number": "001"}
    body = {"rows": [
        fresh,
        {**fresh, "student_number": " 001 ", "username": " login-user "},
        {**fresh, "student_number": "009", "username": " profile-user "},
        {**fresh, "student_number": 456, "username": "001", "secret_example": "不回显"},
        42,
    ]}
    payload, headers = request(app, "POST", path, 200, body=body)
    assert headers[b"cache-control"] == b"no-store"
    assert UUID(payload["preview_id"]).version == 4 and not payload["valid"] and not payload["can_confirm"]
    assert [item["row_number"] for item in payload["items"]] == list(range(1, 6))
    assert [[issue["code"] for issue in item["issues"]] for item in payload["items"]] == [
        ["duplicate_username", "duplicate_student_number"],
        ["existing_username", "duplicate_student_number"],
        ["existing_username", "existing_student_number"],
        ["invalid_field", "invalid_field", "duplicate_username"],
        ["invalid_field"],
    ]
    assert "不回显" not in repr(payload) and "secret_example" not in repr(payload)
    source = app.state.settings.learning_database_url
    app.state.settings.learning_database_url = None
    request(app, "POST", path, 503, body={"rows": [fresh]})
    app.state.settings.learning_database_url = source
    clean, _ = request(app, "POST", path, 200, body={"rows": [fresh]})
    assert clean["valid"] and not clean["can_confirm"] and clean["items"][0]["username"] == "001"
    request(app, "POST", path, 403, body=body, origin=None)
    app.state.settings.auth_mode = "local"
    request(app, "POST", path, 403, body=body)
    app.state.settings.auth_mode = "shared"
    app.dependency_overrides[current_admin] = lambda: Identity(id="reader", name="管理员", role="admin")
    request(app, "POST", path, 403, body=body)
    assert owner.execute("SELECT count(*) FROM zg.account").fetchone() == (1,)
    assert owner.execute("SELECT count(*) FROM zg.service_account").fetchone() == (2,)

    migration = (ROOT / "migrations/shared/member_account_username_unique.sql").read_text()
    try:
        owner.execute(migration)
    except psycopg.errors.UniqueViolation as error:
        assert "1 组历史重复" in str(error) and "login-user" not in str(error)
        owner.execute("ROLLBACK")
    else:
        raise AssertionError("迁移应阻止历史重复登录名")
    assert owner.execute("SELECT count(*) FROM zg.service_account").fetchone() == (2,)
    owner.execute("DELETE FROM zg.service_account WHERE account_id = (SELECT account_id FROM zg.service_account LIMIT 1)")
    owner.execute(migration)
    owner.execute("INSERT INTO zg.service_account VALUES (gen_random_uuid(), 'Login-user')")
    try:
        owner.execute("INSERT INTO zg.service_account VALUES (gen_random_uuid(), 'login-user')")
    except psycopg.errors.UniqueViolation as error:
        assert error.diag.constraint_name == "service_account_username_key"
    else:
        raise AssertionError("唯一约束应阻止重复登录名")


if __name__ == "__main__":
    run_isolated(scenario)
    print("成员开户预览及共享登录名约束隔离 PostgreSQL 回归通过")
