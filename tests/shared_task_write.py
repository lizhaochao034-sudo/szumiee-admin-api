"""使用临时 PostgreSQL 验证任务写入和引用保护。"""
import getpass
import os
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote, urlencode
from unittest.mock import patch
from uuid import uuid4

import psycopg
from shared_course_create import SCHEMA, ORIGIN, request, password_hasher


def run(sock):
    query = urlencode({'host': sock})
    url = f"postgresql://{quote(getpass.getuser(), safe='')}@/postgres?{query}"
    env = dict(AUTH_MODE='local', AUTH_ORIGINS=ORIGIN.decode(), JWT_SECRET='x'*40,
               DATABASE_URL=url, MIGRATION_DATABASE_URL=url, LEARNING_DATABASE_URL=url,
               LEARNING_TASK_WRITE_ENABLED='true')
    with psycopg.connect(host=sock, dbname='postgres', autocommit=True) as db, patch.dict(os.environ, env):
        db.execute(SCHEMA)
        db.execute("""
        ALTER TABLE zg.task ADD PRIMARY KEY (course_id, chapter_id, task_id),
            ADD UNIQUE (course_id, chapter_id, pos),
            ADD FOREIGN KEY (course_id, chapter_id) REFERENCES zg.chapter,
            ADD CHECK (estimated_minutes > 0 AND estimated_minutes % 30 = 0);
        CREATE TABLE zg.todo (task_id text);
        """)
        subprocess.run(['.venv/bin/alembic', 'upgrade', 'head'], check=True)
        from app.main import app
        cookies = {}
        for role in ('super_admin', 'admin'):
            db.execute('INSERT INTO admin_auth.admin_account (admin_account_id,name,account,password_hash,role) VALUES (%s,%s,%s,%s,%s)',
                       (uuid4(), role, role, password_hasher.hash('test-only-password'), role))
            _, headers = request(app, 'POST', '/api/auth/login', 200, body={'account':role, 'password':'test-only-password'})
            cookies[role] = headers[b'set-cookie'].split(b';', 1)[0]
        db.execute("INSERT INTO zg.course SELECT 'c','C','', 'active','初阶',account_id,now(),now() FROM zg.account LIMIT 1")
        db.execute("INSERT INTO zg.chapter VALUES ('c','h',1,'第一章','01'), ('c','other',2,'第二章','02')")
        path = '/api/auth/learning/courses/c/chapters/h/tasks'
        payload = dict(name='任务', description='要求', estimated_minutes=30, counts_toward_progress=False)
        task_id = str(uuid4())
        create = dict(payload, task_id=task_id)
        def call(method, url, status, body, role='super_admin', origin=ORIGIN):
            return request(app, method, url, status, body=body, cookie=cookies.get(role,b''), origin=origin)[0]
        call('POST', path, 401, create, None)
        call('POST', path, 403, create, 'admin')
        call('POST', path, 403, create, origin=b'https://wrong.test')
        call('POST', path, 422, dict(create, estimated_minutes=15))
        task = call('POST', path, 201, create)
        assert call('POST', path, 201, create) == task
        call('POST', path, 409, dict(create, name='不同'))
        target = path + '/' + task_id
        update = dict(payload, expected_revision=task['revision'], name='更新')
        call('PUT', target.replace('/h/', '/other/'), 404, update)
        changed = call('PUT', target, 200, update)
        assert changed['no'] == task['no'] and changed['revision'] != task['revision']
        call('PUT', target, 409, update)
        delete = dict(expected_revision=changed['revision'])
        db.execute('INSERT INTO zg.todo VALUES (%s)', (task_id,))
        call('DELETE', target, 409, delete)
        db.execute('DELETE FROM zg.todo')
        call('DELETE', target, 204, delete)
        assert db.execute('SELECT count(*) FROM zg.task').fetchone() == (0,)


if __name__ == '__main__':
    pg = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/18/bin'))
    with tempfile.TemporaryDirectory(prefix='zg-task-') as tmp:
        data = Path(tmp) / 'db'
        subprocess.run([pg / 'initdb', '-D', data, '-A', 'trust'], check=True, stdout=subprocess.DEVNULL)
        subprocess.run([pg / 'pg_ctl', '-D', data, '-l', Path(tmp) / 'postgres.log', '-o', f'-c listen_addresses= -k {tmp}', '-w', 'start'], check=True)
        try:
            run(tmp)
            print('PASS chapter task CRUD, authorization, retries, revision, and reference protection')
        finally:
            subprocess.run([pg / 'pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop'], check=True)
