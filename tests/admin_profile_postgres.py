"""通过真实登录验证本人资料的迁移和回读。"""

from uuid import uuid4

from fastapi import FastAPI

from postgres_fixture import migrate_auth, run_isolated
from shared_course_create import password_hasher, request


def scenario(owner):
    """验证局部保存、本人隔离、清空与会话兼容。

    Args:
        owner: 临时数据库管理连接。
    """
    from app.auth.router import router
    from app.core.config import Settings

    owner.execute("CREATE SCHEMA admin_auth; CREATE ROLE admin_login")
    migrate_auth()
    app = FastAPI()
    app.state.settings = Settings()
    app.include_router(router)
    cookies = {}
    for name in ('first', 'second'):
        password = 'test-only-password'
        owner.execute("""
            INSERT INTO admin_auth.admin_account (admin_account_id, name, account, password_hash, role)
            VALUES (%s, %s, %s, %s, 'admin')
        """, (uuid4(), name, name, password_hasher.hash(password)))
        _, headers = request(app, 'POST', '/api/auth/login', 200, body={'account': name, 'password': password})
        cookies[name] = headers[b'set-cookie'].split(b';', 1)[0]
    path = '/api/auth/me'
    first = cookies['first']
    request(app, 'PATCH', path, 401, body={'name': '显示姓名'})
    request(app, 'PATCH', path, 403, body={'name': '显示姓名'}, cookie=first, origin=None)
    request(app, 'PATCH', path, 422, body={'role': 'super_admin'}, cookie=first)
    request(app, 'PATCH', path, 422, body={'write_capabilities': {'member_write': True}}, cookie=first)
    saved, _ = request(app, 'PATCH', path, 200, body={'name': '显示姓名', 'contact': '联系方式'}, cookie=first)
    value, headers = request(app, 'GET', path, 200, cookie=first)
    assert saved['write_capabilities'] == value['write_capabilities']
    assert value['write_capabilities']['member_write'] is False
    assert value['name'] == '显示姓名' and value['contact'] == '联系方式' and value['role'] == 'admin'
    assert headers[b'cache-control'] == b'no-store'
    other, _ = request(app, 'GET', path, 200, cookie=cookies['second'])
    assert other['name'] == 'second' and other['contact'] is None
    cleared, _ = request(app, 'PATCH', path, 200, body={'contact': None}, cookie=first)
    assert cleared['name'] == '显示姓名' and cleared['contact'] is None


if __name__ == '__main__':
    run_isolated(scenario)
    print('个人资料隔离 PostgreSQL 回归通过')
