"""在独占 PostgreSQL 集群中复验认证详情与终审写后回读。"""
import os
import socket
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
WEB = HERE.parents[1]
API = Path(os.environ.get('ADMIN_API_DIR', WEB.parent / 'admin-backend')).resolve()
sys.path.insert(0, str(API))
sys.path.insert(0, str(API / 'tests'))
from certification_commands_postgres import seed_review
from postgres_fixture import run_isolated


def availablePort():
    """为隔离 API 选取本机临时端口。"""
    with socket.socket() as server:
        server.bind(('127.0.0.1', 0))
        return server.getsockname()[1]


def verifyDetail(owner):
    """使用正式关联、终审迁移和隔离登录启动浏览器验收。"""
    seed_review(owner)
    # 临时夹具中的管理员与会话表需要第 48 项的登录字段。
    owner.execute("""
        ALTER TABLE zg.admin_account
            ADD COLUMN role_version bigint NOT NULL DEFAULT 1,
            ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
            ADD COLUMN disabled_at timestamptz;
        ALTER TABLE admin_auth.shared_admin_session ADD COLUMN role_version bigint NOT NULL DEFAULT 1;
    """)
    owner.execute("""
        INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at,
                                      minister_id, minister_name, minister_at)
        VALUES ('review-approve','student','中阶','minister_approved',300,'department','初审人',400);
        CREATE TABLE zg.submission (submission_id text, student_account_id text, course_id text,
            UNIQUE (submission_id, student_account_id, course_id));
        INSERT INTO zg.submission VALUES ('submission-24', 'student', 'course-24');
    """)
    for migration in ('admin_certification_audit.sql', 'admin_certification_materials.sql'):
        owner.execute((API / 'migrations' / 'shared' / migration).read_text())
    owner.execute("""
        INSERT INTO zg.certification_application_material
        VALUES ('camp/return', 'student', 'course-24', 'submission-24');
        GRANT SELECT ON zg.certification_application_material TO course_writer;
        GRANT SELECT, INSERT ON zg.admin_certification_audit TO course_writer;
    """)
    apiPort = str(availablePort())
    webPort = '4600'
    apiUrl = 'http://127.0.0.1:' + apiPort
    webUrl = 'http://127.0.0.1:' + webPort
    env = dict(os.environ, AUTH_ORIGINS=webUrl, ADMIN_API_PROXY_TARGET=apiUrl,
               AUTH_MODE='shared', CERTIFICATION_DATABASE_URL=os.environ['LEARNING_DATABASE_URL'],
               CERTIFICATION_WRITE_ENABLED='true', CERT_DETAIL_URL=webUrl)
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
        subprocess.run(['node', str(HERE / 'certification_detail.mjs')], cwd=WEB, env=env, check=True)

    rows = owner.execute('SELECT certification_id, status FROM zg.certification ORDER BY 1').fetchall()
    assert rows == [('camp/return', 'rejected'), ('review-approve', 'processing')], rows


if __name__ == '__main__':
    os.chdir(API)
    run_isolated(verifyDetail)
