"""在临时 PostgreSQL 集群中回归测试课程大作业及附件接口。

覆盖表单上传、文件下载、写入权限、版本冲突、附件替换及历史记录兼容。
"""
import asyncio
import json
import os
from tempfile import SpooledTemporaryFile
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4


from postgres_fixture import migrate_auth, run_isolated, ROOT
from shared_course_create import SCHEMA, ORIGIN, request, password_hasher

PATH = '/api/auth/learning/courses/c/assignments'
PDF = b'%PDF-1.5\nTest document'
ASSIGNMENTS = """
CREATE TABLE zg.assignment (
  assignment_id text PRIMARY KEY, course_id text NOT NULL REFERENCES zg.course,
  name text NOT NULL, description text, pdf_original_name text NOT NULL, pdf_oss_key text NOT NULL,
  ppt_required boolean NOT NULL, repository_required boolean NOT NULL, video_required boolean NOT NULL,
  student_pdf_required boolean, status text NOT NULL, created_by text NOT NULL REFERENCES zg.account,
  created_at timestamptz NOT NULL, steps text[] NOT NULL CHECK (cardinality(steps) = 4)
);
CREATE TABLE zg.submission (assignment_id text REFERENCES zg.assignment);
INSERT INTO zg.course (course_id,name,level,status,created_by,created_at,updated_at)
  VALUES ('c','C','初阶','active','mapped',now(),now()), ('other','D','初阶','active','mapped',now(),now());
INSERT INTO zg.assignment VALUES ('legacy','other','Other assignment','Old','legacy.pdf','legacy/key.pdf',
  true,true,true,true,'published','mapped',now(),ARRAY['a','b','c','d']);
INSERT INTO zg.submission VALUES ('legacy');
"""


def multipart(fields):
    """将表单字段编码为使用固定边界的 multipart 请求体。

    Args:
        fields: 有序的字段名和值对。文件值使用文件名与内容字节组成的元组。

    Returns:
        含结束边界的请求体字节串。
    """
    parts = []
    for name, value in fields:
        header = f'--boundary\r\nContent-Disposition: form-data; name="{name}"'
        if isinstance(value, tuple):
            filename, payload = value
            parts.append(f'{header}; filename="{filename}"\r\n\r\n'.encode() + payload + b'\r\n')
        else:
            parts.append(f'{header}\r\n\r\n{value}\r\n'.encode())
    return b''.join(parts) + b'--boundary--\r\n'


def call(app, method, path, expected, *, cookie=b'', origin=ORIGIN, fields=()):
    """在进程内调用大作业 ASGI 接口，检查状态码、缓存控制头和下载响应头。

    Args:
        app: 待调用的 ASGI 应用。
        method: HTTP 方法，GET 请求使用空正文。
        path: 请求路径。
        expected: 预期 HTTP 状态码。
        cookie: Cookie 头的字节值。
        origin: Origin 头的字节值，假值表示省略该头。
        fields: 构造 multipart 正文的字段序列。

    Returns:
        JSON 响应的解码结果，或附件响应的原始字节。

    Raises:
        AssertionError: 状态码、缓存控制头或附件下载响应头不符合预期。
    """
    headers = [(b'cookie', cookie), (b'content-type', b'multipart/form-data; boundary=boundary')]
    if origin:
        headers.append((b'origin', origin))
    payload = multipart(fields) if method != 'GET' else b''
    chunks = iter(range(0, len(payload), 65536))
    events = []

    async def receive():
        """消耗一个分块位置，返回最多 64 KiB 的 ASGI 请求事件并标记是否还有正文。"""
        start = next(chunks, len(payload))
        end = min(start + 65536, len(payload))
        return dict(type='http.request', body=payload[start:end], more_body=end < len(payload))

    async def send(event):
        """将应用发出的 ASGI 事件 event 追加到响应事件列表。"""
        events.append(event)

    asyncio.run(app(dict(type='http', method=method, path=path, headers=headers,
                         query_string=b'', scheme='http', root_path=''), receive, send))
    status = events[0]['status']
    response_headers = dict(events[0]['headers'])
    body = b''.join(e.get('body', b'') for e in events[1:])
    assert status == expected, (method, path, status, body[:500])
    assert response_headers[b'cache-control'] == b'no-store'
    if response_headers[b'content-type'] == b'application/json':
        return json.loads(body)
    assert response_headers[b'x-content-type-options'] == b'nosniff'
    assert response_headers[b'content-disposition'].startswith(b'attachment; filename*=UTF-8')
    return body


def run(db):
    """在连接 db 指向的临时库中建表、迁移认证及附件数据结构并准备测试账号。
    切换写入开关和数据库授权，断言上传、下载、失败回滚、版本冲突及历史记录更新。
    """
    # 显式绑定夹具创建的临时套接字，避免从开发目录 .env 读取作业写连接。
    os.environ['LEARNING_ASSIGNMENT_WRITE_DATABASE_URL'] = os.environ['LEARNING_DATABASE_URL']
    from app.learning.assignment.router import MAX_FILE_BYTES

    db.execute(SCHEMA + ASSIGNMENTS)
    migrate_auth()
    from app.main import app
    cookies, ids = {}, {}
    for role in ('super_admin', 'admin'):
        ids[role] = str(uuid4())
        db.execute('INSERT INTO admin_auth.admin_account (admin_account_id,name,account,password_hash,role) VALUES (%s,%s,%s,%s,%s)',
                   (ids[role], role, role, password_hasher.hash('test-only-password'), role))
        _, headers = request(app, 'POST', '/api/auth/login', 200,
                             body={'account': role, 'password': 'test-only-password'})
        cookies[role] = headers[b'set-cookie'].split(b';', 1)[0]

    def api(method, path, status, fields=(), role='super_admin', origin=ORIGIN):
        """以指定管理员身份调用 multipart 或下载接口。

        Args:
            method: HTTP 方法。
            path: 请求路径。
            status: 预期 HTTP 状态码。
            fields: multipart 表单字段序列。
            role: 用于取登录 Cookie 的角色，未知角色按未登录处理。
            origin: 请求的 Origin 头值。

        Returns:
            解码后的 JSON 响应或下载内容的原始字节。
        """
        return call(app, method, path, status, fields=fields, cookie=cookies.get(role, b''), origin=origin)

    api('GET', PATH, 503)
    db.execute((ROOT / 'migrations/shared/assignment_files.sql').read_text(encoding='utf-8'))
    db.execute('''
      GRANT SELECT ON zg.assignment TO course_writer;
      GRANT INSERT ON zg.assignment TO course_writer;
      GRANT UPDATE (name, description, pdf_original_name, pdf_oss_key) ON zg.assignment TO course_writer;
      GRANT SELECT, INSERT, DELETE ON zg.assignment_file TO course_writer;
    ''')
    assert api('GET', PATH, 200) == dict(items=[], can_write=False)
    inputs = [('name', '课程项目'), ('description', '完成题目'), ('requirement_pdf', ('要求.pdf', PDF)),
              ('attachments', ('资料.txt', b'reference'))]
    api('POST', PATH, 403, inputs)
    os.environ['LEARNING_ASSIGNMENT_WRITE_ENABLED'] = 'true'
    app.state.settings = type(app.state.settings)()
    os.environ['LEARNING_COURSE_CREATOR_MAP'] = json.dumps({ids['super_admin']: 'mapped'})
    api('POST', PATH, 401, inputs, None)
    api('POST', PATH, 403, inputs, 'admin')
    api('POST', PATH, 403, inputs, origin=b'https://wrong.test')
    api('POST', PATH.replace('/c/', '/missing/'), 404, inputs)
    api('POST', PATH, 422, inputs[:2])
    api('POST', PATH, 422, inputs[:2] + [('requirement_pdf', ('invalid.pdf', b'invalid'))])
    api('POST', PATH, 413, inputs[:2] + [('requirement_pdf', ('large.pdf', PDF + b'z' * MAX_FILE_BYTES))])
    api('POST', PATH, 415, inputs + [('attachments', ('unknown.html', b'wrong type'))])
    assert api('GET', PATH, 200) == dict(items=[], can_write=True)
    db.execute('REVOKE INSERT ON zg.assignment_file FROM course_writer')
    with TestCase().assertLogs('app.learning.diagnostics', level='WARNING') as logs:
        assert api('POST', PATH, 503, inputs) == {'detail': '大作业保存暂不可用'}
    line, = logs.output
    assert 'operation=assignment.write route=create_assignment' in line, line
    assert 'category=database' in line and 'sqlstate=42501' in line, line
    assert '要求.pdf' not in line and '课程项目' not in line
    assert db.execute("SELECT count(*) FROM zg.assignment WHERE course_id = 'c'").fetchone() == (0,)
    db.execute('GRANT INSERT ON zg.assignment_file TO course_writer')
    # 读取 PDF 文件头时出现临时 I/O 失败，也应按现有 503 契约响应。
    with patch.object(SpooledTemporaryFile, 'read', side_effect=OSError('temporary read failure')):
        assert api('POST', PATH, 503, inputs) == {'detail': '大作业保存暂不可用'}
    assert api('GET', PATH, 200) == dict(items=[], can_write=True)

    # 在要求 PDF 已入事务后模拟附件临时文件短读，主记录和 PDF 都应撤销。
    read = SpooledTemporaryFile.read

    def read_incomplete(stream, size=-1):
        data = read(stream, size)
        return data[:-1] if data == b'reference' else data

    with patch.object(SpooledTemporaryFile, 'read', read_incomplete), TestCase().assertLogs(
        'app', level='INFO',
    ) as logs:
        assert api('POST', PATH, 503, inputs) == {'detail': '大作业保存暂不可用'}
    line = '\n'.join(logs.output)
    assert 'category=file' in line and 'request_id=' in line and '资料.txt' not in line
    assert 'transaction=rollback batch_size=2' in line
    assert api('GET', PATH, 200) == dict(items=[], can_write=True)
    assert db.execute('SELECT count(*) FROM zg.assignment_file').fetchone() == (0,)
    item = api('POST', PATH, 201, inputs)
    target = PATH + '/' + item['assignment_id']
    pdf = item['requirement_pdf']['download_url']
    first = item['attachments'][0]
    assert item['description'] == '完成题目'
    assert api('GET', PATH, 200, role='admin') == dict(items=[item], can_write=False)
    api('GET', pdf, 401, role=None)
    api('GET', pdf.replace('/c/', '/other/'), 404)
    assert api('GET', pdf, 200, role='admin') == PDF
    assert api('GET', first['download_url'], 200) == b'reference'
    base = [('name', '新标题'), ('revision', item['revision'])]
    api('PUT', target, 422, base + [('remove_attachment_ids', item['requirement_pdf']['file_id'])])
    api('PUT', target, 422, base + [('attachments', (f'more{i}.txt', b'more')) for i in range(5)])
    update = base + [('remove_attachment_ids', first['file_id']), ('attachments', ('new.txt', b'new'))]
    changed = api('PUT', target, 200, update)
    assert changed['name'] == '新标题' and changed['description'] == '完成题目'
    assert changed['requirement_pdf'] == item['requirement_pdf']
    assert changed['revision'] != item['revision']
    api('PUT', target, 409, update)
    api('GET', first['download_url'], 404)
    cleared = api('PUT', target, 200, [('name', '清空描述'), ('revision', changed['revision']),
                                       ('description', ' \t ')])
    assert cleared['description'] is None
    assert cleared['requirement_pdf'] == item['requirement_pdf']
    final = api('PUT', target, 200, [('name', '更换 PDF'), ('revision', cleared['revision']),
                                     ('description', '  新描述  '),
                                     ('requirement_pdf', ('替换.pdf', PDF + b' replacement'))])
    assert final['description'] == '新描述'
    api('GET', pdf, 404)
    assert api('GET', final['requirement_pdf']['download_url'], 200) == PDF + b' replacement'
    assert db.execute('SELECT count(*) FROM zg.assignment_file WHERE assignment_id = %s',
                      (item['assignment_id'],)).fetchone() == (2,)
    # 在临时集群模拟历史文件元数据缺少 size_bytes 的情况。
    db.execute('ALTER TABLE zg.assignment_file ALTER COLUMN size_bytes DROP EXPRESSION')
    db.execute('UPDATE zg.assignment_file SET size_bytes = NULL')
    assert final['requirement_pdf']['size_bytes'] == len(PDF + b' replacement')
    assert final['attachments'][0]['size_bytes'] == len(b'new')
    assert api('GET', PATH, 200) == dict(items=[final], can_write=True)
    legacy_path = PATH.replace('/c/', '/other/')
    legacy = api('GET', legacy_path, 200)['items'][0]
    assert legacy['requirement_pdf'] is None
    updated_legacy = api('PUT', legacy_path + '/legacy', 200,
                         [('name', 'Updated'), ('revision', legacy['revision'])])
    assert updated_legacy['requirement_pdf'] is None
    assert updated_legacy['description'] == 'Old'
    legacy_fields = db.execute("SELECT pdf_oss_key, ppt_required,status FROM zg.assignment WHERE assignment_id='legacy'")
    assert legacy_fields.fetchone() == ('legacy/key.pdf', True, 'published')
    assert db.execute('SELECT count(*) FROM zg.submission').fetchone() == (1,)


if __name__ == "__main__":
    run_isolated(run)
    print('PASS assignment multipart, permissions, revision, attachment replacement, and legacy data')
