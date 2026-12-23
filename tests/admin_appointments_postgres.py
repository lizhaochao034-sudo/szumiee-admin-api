"""在临时 PostgreSQL 中验证本端任命、撤任以及真实认证。"""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from sqlalchemy.engine import make_url

from postgres_fixture import migrate_auth, run_isolated
from shared_course_create import password_hasher, request

APPOINTMENTS = "/api/auth/admin-appointments"
DIRECTORY = "/api/auth/admin-accounts"
LOGIN = "/api/auth/login"
ME = "/api/auth/me"
PASSWORD = "isolated-test-password"


def scenario(owner):
    """校验后台账号生命周期并保留成员数据。

    Args:
        owner: 临时 PostgreSQL 的管理连接。
    """
    from app.admin_accounts.appointments import router as appointments
    from app.admin_accounts.router import router as directory
    from app.auth.router import router as auth
    from app.core.config import Settings

    owner.execute("""
        CREATE SCHEMA admin_auth;
        CREATE ROLE admin_login LOGIN;
        CREATE ROLE admin_appointment_writer LOGIN;
        CREATE ROLE member_reader LOGIN;
        CREATE SCHEMA zg;
        CREATE TABLE zg.account (account_id text PRIMARY KEY, username text, name text);
        CREATE TABLE zg.member_identity (account_id text PRIMARY KEY REFERENCES zg.account);
        CREATE TABLE zg.learning_history (account_id text REFERENCES zg.account);
        CREATE TABLE zg.admin_account (admin_account_id text PRIMARY KEY, account text UNIQUE,
                                        name text, role text, password_hash text);
        INSERT INTO zg.account VALUES ('m1', 'new-admin', '示例管理员'), ('m2', 'root', '冲突成员'),
            ('m3', 'other-admin', '其他管理员'), ('ordinary', 'ordinary', '普通账号');
        INSERT INTO zg.member_identity VALUES ('m1'), ('m2'), ('m3');
        INSERT INTO zg.learning_history VALUES ('m1');
        GRANT USAGE ON SCHEMA zg TO member_reader;
        GRANT SELECT ON zg.account, zg.member_identity, zg.admin_account TO member_reader;
    """)
    migrate_auth()
    root_id, deputy_id = uuid4(), uuid4()
    stored_hash = password_hasher.hash(PASSWORD)
    owner.execute("""
        INSERT INTO admin_auth.admin_account (admin_account_id, account, name, password_hash, role)
        VALUES (%s, 'root', 'root', %s, 'super_admin'), (%s, 'deputy', 'deputy', %s, 'super_admin')
    """, (root_id, stored_hash, deputy_id, stored_hash))
    owner.execute("INSERT INTO zg.admin_account VALUES ('shared-root', 'shared-root', '共享超管', 'super_admin', %s)",
                  (stored_hash,))
    url = make_url(os.environ["DATABASE_URL"])
    app = FastAPI()
    for router in (appointments, auth, directory):
        app.include_router(router)
    app.state.settings = Settings(_env_file=None, database_url=str(url.set(username="admin_login")),
                                  learning_database_url=str(url.set(username="member_reader")))

    def login(account, expected=200):
        """使用真实登录请求取得 Cookie。"""
        _, headers = request(app, "POST", LOGIN, expected, body={"account": account, "password": PASSWORD})
        return headers.get(b"set-cookie", b"").split(b";", 1)[0]

    root, deputy = login("root"), login("deputy")
    member = {"member_account_id": "m1", "initial_password": PASSWORD}
    body = {"items": [member]}
    request(app, "POST", APPOINTMENTS, 401, body=body)
    with patch.dict(os.environ, {"ADMIN_APPOINTMENT_WRITE_ENABLED": "false"}):
        request(app, "POST", APPOINTMENTS, 403, body=body, cookie=root)
        request(app, "DELETE", f"{APPOINTMENTS}/{deputy_id}", 403, cookie=root)
    with patch.dict(os.environ, {
        "ADMIN_APPOINTMENT_WRITE_ENABLED": "true",
        "ADMIN_APPOINTMENT_WRITE_DATABASE_URL": str(url.set(username="admin_appointment_writer")),
    }):
        request(app, "POST", APPOINTMENTS, 403, body=body, cookie=root, origin=None)
        request(app, "POST", APPOINTMENTS, 422, body={"items": [member, member]}, cookie=root)
        request(app, "POST", APPOINTMENTS, 404, body={"items": [member, dict(member, member_account_id="ordinary")]},
                cookie=root)
        request(app, "POST", APPOINTMENTS, 409, body={"items": [member, dict(member, member_account_id="m2")]},
                cookie=root)
        assert not login("new-admin", 401)
        result, _ = request(app, "POST", APPOINTMENTS, 201, body=body, cookie=root)
        account = result["items"][0]
        assert account == {"member_account_id": "m1", "admin_account_id": account["admin_account_id"],
                           "account": "new-admin", "name": "示例管理员", "role": "admin", "status": "active"}
        account_id = account["admin_account_id"]
        request(app, "POST", APPOINTMENTS, 409, body=body, cookie=root)
        old, current = login("new-admin"), login("new-admin")
        request(app, "GET", ME, 200, cookie=current)
        request(app, "DELETE", f"{APPOINTMENTS}/{account_id}", 403, cookie=current)
        assert request(app, "DELETE", f"{APPOINTMENTS}/{account_id}", 200, cookie=root)[0] == {
            "admin_account_id": account_id, "status": "disabled", "result": "revoked",
        }
        for cookie in (old, current):
            request(app, "GET", ME, 401, cookie=cookie)
        assert not login("new-admin", 401)
        assert request(app, "DELETE", f"{APPOINTMENTS}/{account_id}", 200, cookie=root)[0]["result"] == "unchanged"
        request(app, "POST", APPOINTMENTS, 409, body=body, cookie=root)
        detail, _ = request(app, "GET", f"{DIRECTORY}/{account_id}", 200, cookie=root)
        assert detail == dict(account, status="disabled")
        disabled, _ = request(app, "GET", DIRECTORY, 200, cookie=root, query_string=b"status=disabled")
        assert [item["admin_account_id"] for item in disabled["items"]] == [account_id]
        barrier = Barrier(2, timeout=5)

        def revoke_self(account_id, cookie):
            """同时发起撤任，只有一位超管可以成功。"""
            barrier.wait()
            payload, _ = request(app, "DELETE", f"{APPOINTMENTS}/{account_id}", (200, 409), cookie=cookie)
            return "result" in payload

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(revoke_self, account_id, cookie)
                       for account_id, cookie in ((root_id, root), (deputy_id, deputy))]
            revoked = [future.result() for future in results]
        assert sum(revoked) == 1
        for cookie, disabled in zip((root, deputy), revoked, strict=True):
            request(app, "GET", ME, 401 if disabled else 200, cookie=cookie)

        app.state.settings = Settings(_env_file=None, auth_mode="shared",
                                      database_url=str(url.set(username="admin_login")),
                                      shared_auth_database_url=str(url.set(username="member_reader")))
        shared = login("shared-root")
        request(app, "POST", APPOINTMENTS, 403, body=body, cookie=shared)
        request(app, "DELETE", f"{APPOINTMENTS}/{root_id}", 403, cookie=shared)
        request(app, "GET", ME, 200, cookie=shared)
        assert login("shared-root")
    assert owner.execute("SELECT account_id FROM zg.learning_history").fetchall() == [("m1",)]


if __name__ == "__main__":
    run_isolated(scenario)
    print("管理员任命与撤任隔离 PostgreSQL 回归通过")
