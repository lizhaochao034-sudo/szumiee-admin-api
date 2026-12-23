"""在独占临时 PostgreSQL 集群中启动管理 API、Web 与路线表单验收。"""
import json
import os
import secrets
import socket
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen
from uuid import uuid4

HERE = Path(__file__).resolve().parent
WEB = HERE.parents[2]
API = Path(os.environ.get('ADMIN_API_DIR', WEB.parent / 'admin-backend')).resolve()
sys.path.insert(0, str(API))
sys.path.insert(0, str(API / 'tests'))
from postgres_fixture import migrate_auth, run_isolated
from shared_course_create import SCHEMA, password_hasher
from shared_route_distribution import ROUTE_SCHEMA, ACCOUNTS, WRITABLE_ROUTE, GRANTS


def availablePort():
    with socket.socket() as server:
        server.bind(('127.0.0.1', 0))
        return server.getsockname()[1]


def verifyForms(owner):
    """准备独立登录与学员，真实写入由浏览器执行。"""
    owner.execute(SCHEMA + ROUTE_SCHEMA + ACCOUNTS + WRITABLE_ROUTE)
    owner.execute((API / 'migrations/shared/route_distribution.sql').read_text())
    owner.execute(GRANTS)
    owner.execute(
        "INSERT INTO zg.account(account_id,username,name,roles) "
        "VALUES('s1','Learner1','甲学员',ARRAY['student'])")
    owner.execute('INSERT INTO zg.learning_student_identity VALUES(%s,%s)', (uuid4(), 's1'))
    migrate_auth()
    password = secrets.token_urlsafe(24)
    adminId = uuid4()
    owner.execute('''INSERT INTO admin_auth.admin_account (admin_account_id,name,account,password_hash,role)
        VALUES (%s,'隔离管理员','route-form-admin',%s,'super_admin')''', (adminId, password_hasher.hash(password)))
    apiPort = str(availablePort())
    webPort = str(availablePort())
    apiUrl = 'http://127.0.0.1:' + apiPort
    webUrl = 'http://127.0.0.1:' + webPort
    env = dict(os.environ, AUTH_ORIGINS=webUrl, ADMIN_API_PROXY_TARGET=apiUrl,
               ROUTE_FORM_URL=webUrl, ROUTE_FORM_PASSWORD=password,
               LEARNING_COURSE_CREATOR_MAP=json.dumps({str(adminId): 'mapped'}))
    services = [([sys.executable, '-m', 'uvicorn', 'app.main:app', '--port', apiPort], API, apiUrl + '/health'),
                (['node', 'node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', webPort],
                 WEB, webUrl)]
    with ExitStack() as stack:
        for command, directory, ready in services:
            service_env = env
            if directory == WEB:
                service_env = {key: env[key] for key in ('HOME', 'PATH', 'ADMIN_API_PROXY_TARGET')}
                service_env['NEXT_TELEMETRY_DISABLED'] = '1'
            process = subprocess.Popen(command, cwd=directory, env=service_env, stdout=subprocess.DEVNULL)
            stack.callback(process.wait)
            stack.callback(process.terminate)
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError('测试服务启动失败')
                try:
                    with urlopen(ready, timeout=5):
                        break
                except (URLError, TimeoutError):
                    time.sleep(.1)
            else:
                raise RuntimeError('等待测试服务超时')
        subprocess.run(['node', str(HERE / 'verify.mjs')], cwd=WEB, env=env, check=True)


if __name__ == '__main__':
    os.chdir(API)
    run_isolated(verifyForms, route_write=True)

