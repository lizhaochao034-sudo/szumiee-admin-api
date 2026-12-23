"""通过真实 HTTP 和隔离 PostgreSQL 验证 P01 管理端契约。"""

import os
import re
from concurrent.futures import ThreadPoolExecutor

from types import SimpleNamespace

from shared_course_create import request
from postgres_fixture import ORIGIN, ROOT, migrate_auth, run_isolated


def scenario(db):
    """验证权限、双端隔离、失效、审计、尝试次数和改密。"""
    from app.core.security import COOKIE_NAME, password_hasher

    db.execute("CREATE SCHEMA admin_auth; CREATE ROLE admin_login")
    migrate_auth()
    db.execute("""
        CREATE SCHEMA zg;
        CREATE ROLE password_reset_writer LOGIN;
        CREATE TABLE zg.admin_account (admin_account_id text PRIMARY KEY, account text UNIQUE,
            name text NOT NULL, role text NOT NULL, password_hash text NOT NULL);
        CREATE TABLE zg.service_account (account_id uuid PRIMARY KEY, password_hash text NOT NULL, session_id uuid);
        CREATE TABLE zg.learning_student_identity (student_id text UNIQUE, service_account_id uuid PRIMARY KEY);
    """)
    db.execute((ROOT / 'migrations/shared/password_reset.sql').read_text(encoding='utf-8'))
    old = 'known-long-password'
    stored = password_hasher.hash(old)
    for user, role in [('root', 'super_admin'), ('staff', 'admin')]:
        db.execute('INSERT INTO zg.admin_account VALUES (%s, %s, %s, %s, %s)', (user, user, user, role, stored))
    db.execute("INSERT INTO zg.service_account VALUES (gen_random_uuid(), %s, gen_random_uuid())", (stored,))
    db.execute("INSERT INTO zg.learning_student_identity SELECT 'member', account_id FROM zg.service_account")
    os.environ['AUTH_MODE'] = 'shared'
    os.environ['PASSWORD_RESET_ENABLED'] = 'true'
    os.environ['PASSWORD_RESET_DATABASE_URL'] = os.environ['DATABASE_URL'].replace('regression_owner@', 'password_reset_writer@')
    from app.main import app

    class Client:
        def __init__(self):
            self.cookie = b''

        def post(self, path, expected, *, json=None, origin=ORIGIN):
            value, headers = request(app, 'POST', path, expected, body=json, origin=origin, cookie=self.cookie)
            if b'set-cookie' in headers:
                self.cookie = headers[b'set-cookie'].split(b';', 1)[0]
            return SimpleNamespace(value=value, headers=headers)

    root, staff, login = [Client() for _ in range(3)]
    login_path = '/api/auth/login'
    reset_path = '/api/auth/admin-accounts/staff/password-reset'
    change_path = '/api/auth/password-change'

    def sign_in(client, account='staff', password=old, expected=200):
        return client.post(login_path, expected, json={'account': account, 'password': password})

    def reset(client, path):
        response = client.post(path, 200)
        assert re.fullmatch(r'[0-9]{6}', response.value['temporary_password'])
        return response.value['temporary_password']

    login.post(reset_path, 401)
    sign_in(root, 'root')
    sign_in(staff)
    staff.post(reset_path, 403)
    root.post('/api/auth/admin-accounts/root/password-reset', 404)
    root.post(reset_path, 403, origin=b'https://invalid.example')
    staff.post('/api/auth/members/missing/password-reset', 404)
    service_temp = reset(staff, '/api/auth/members/member/password-reset')
    service_hash, session_id = db.execute('SELECT password_hash, session_id FROM zg.service_account').fetchone()
    assert session_id is None and password_hasher.verify(service_hash.removeprefix('!p01!'), service_temp)
    sign_in(staff, expected=200)
    temp = reset(root, reset_path)
    assert db.execute('SELECT password_hash FROM zg.service_account').fetchone() == (service_hash,)
    staff.post(reset_path, 401)
    sign_in(login, expected=401)
    response = sign_in(login, password=temp)
    assert login.cookie == f'{COOKIE_NAME}=""'.encode() and response.value['password_change_required'] is True
    data = {'change_token': response.value['change_token'], 'new_password': 'new-long-password'}
    login.post(change_path, 422, json={**data, 'new_password': 'short'})
    invalid = '000001' if temp == '000000' else '000000'
    for _ in range(3):
        sign_in(login, password=invalid, expected=401)
    sign_in(login, password=temp, expected=200)
    sign_in(login, password=invalid, expected=401)
    sign_in(login, password=temp, expected=401)
    login.post(change_path, 401, json=data)
    assert db.execute("SELECT password_reset_attempts FROM zg.admin_account WHERE account='staff'").fetchone() == (5,)
    temp = reset(root, reset_path)
    token = sign_in(login, password=temp).value['change_token']
    db.execute("UPDATE zg.admin_account SET password_reset_expires_at=clock_timestamp() WHERE account='staff'")
    sign_in(login, password=temp, expected=401)
    login.post(change_path, 401, json={**data, 'change_token': token})
    temp = reset(root, reset_path)
    data['change_token'] = sign_in(login, password=temp).value['change_token']
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: Client().post(change_path, (204, 401), json=data).value, range(2)))
    assert results.count(None) == 1
    sign_in(login, password=temp, expected=401)
    sign_in(login, password=data['new_password'], expected=200)
    assert db.execute('SELECT count(*) FROM zg.password_reset_audit').fetchone() == (4,)
    print('管理端 P01 隔离回归通过。')


if __name__ == '__main__':
    run_isolated(scenario)
