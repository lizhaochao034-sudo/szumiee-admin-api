"""在同一临时 PostgreSQL 验证后台写入及培养端本人回读。"""

import json
import os
from pathlib import Path
from subprocess import run
from time import time
from urllib.parse import urlencode

from fastapi import FastAPI

from postgres_fixture import ROOT, run_isolated
from shared_course_create import request
from test_notifications_badges import BASE
from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.badges.router import router as badge_router
from app.core.config import Settings
from app.notifications.router import router as notification_router

SERVICE_CHECK = r'''
import asyncio
import json
import sys
from uuid import UUID
from app.core.security import COOKIE_NAME, create_token
from app.main import app

async def check(path, user, status=200, query=b''):
    """执行培养端真实路由并验证响应状态和缓存头。"""
    headers = []
    if user is not None:
        token = create_token(UUID(int=user), UUID(int=user + 10), 'x' * 40)
        headers.append((b'cookie', f'{COOKIE_NAME}={token}'.encode()))
    events = []
    async def receive():
        return {'type': 'http.request', 'body': b'', 'more_body': False}
    async def send(event):
        events.append(event)
    await app(dict(type='http', method='GET', path=path, headers=headers, root_path='',
                   query_string=query, scheme='http'), receive, send)
    assert events[0]['status'] == status, events
    assert (b'cache-control', b'no-store') in events[0]['headers']
    payload = b''.join(event.get('body', b'') for event in events[1:])
    response_headers = dict(events[0]['headers'])
    if response_headers.get(b'content-type') == b'image/png':
        assert response_headers[b'x-content-type-options'] == b'nosniff'
        return payload
    return json.loads(payload)

async def scenario():
    """核对学员归属、分页和停用徽章继续可读。"""
    message, task, deadline, award, with_metadata = json.loads(sys.argv[1])
    notifications, badges = '/api/me/notifications', '/api/me/badges'
    await check(notifications, None, 401)
    await check(badges, 1, 422, b'limit=101')
    first = await check(notifications, 1, query=b'limit=1')
    assert first['next_offset'] == 1 and first['items'][0]['message_id'] == task
    assert first['items'][0]['kind'] == ('ta_task' if with_metadata else 'legacy')
    assert first['items'][0]['deadline_at_ms'] == (deadline if with_metadata else None)
    first = await check(notifications, 1, query=b'limit=1&offset=1')
    assert first['next_offset'] == 2 and first['items'][0]['message_id'] == message
    assert first['items'][0]['kind'] == ('notification' if with_metadata else 'legacy')
    assert first['items'][0]['deadline_at_ms'] is None
    assert first['items'][0]['title'] == '新通知' and not first['items'][0]['is_read']
    legacy = (await check(notifications, 1, query=b'offset=2'))['items']
    assert len(legacy) == 1 and legacy[0]['message_id'] == 'msg_legacy'
    assert legacy[0]['kind'] == 'legacy' and legacy[0]['deadline_at_ms'] is None
    for user in (2, 3):
        for path in (notifications, badges):
            assert await check(path, user) == {'items': [], 'next_offset': None}
    received = await check(badges, 1)
    assert [row['badge_award_id'] for row in received['items']] == [award, 'historic']
    icon = badges + '/' + received['items'][0]['badge_id'] + '/icon'
    assert received['items'][0]['image_url'] == icon
    await check(icon, None, 401)
    for user in (2, 3):
        await check(icon, user, 404)
    assert await check(icon, 1) == b'old'
    await check(badges + '/' + received['items'][1]['badge_id'] + '/icon', 1, 404)

asyncio.run(scenario())
'''


def scenario(db):
    """通过真实管理路由写入后，以培养端会话分账号回读。

    Args:
        db: 隔离集群的初始化连接。
    """
    db.execute(BASE)
    db.execute("""
        CREATE TABLE zg.service_account (account_id uuid PRIMARY KEY, name text, roles text[], session_id uuid);
        CREATE TABLE zg.learning_student_identity (service_account_id uuid PRIMARY KEY, student_id text UNIQUE);
        INSERT INTO zg.service_account SELECT lpad(to_hex(n), 32, '0')::uuid,
            '学员', ARRAY['student'], lpad(to_hex(n+10), 32, '0')::uuid FROM generate_series(1,3) AS n;
        INSERT INTO zg.learning_student_identity VALUES
            ('00000000-0000-0000-0000-000000000001','u1'), ('00000000-0000-0000-0000-000000000002','u2');
        INSERT INTO zg.message VALUES ('msg_deleted', '已删除', '正文', 'admin_A', 2345);
        INSERT INTO zg.received_message VALUES ('u1','msg_deleted',false,true);
    """)
    for module in ('notifications', 'badges', 'library_folders', 'library', 'badge_icons'):
        db.execute((ROOT / f'migrations/shared/admin_{module}.sql').read_text(encoding='utf-8'))
    db.execute("""
        CREATE ROLE engagement_reader LOGIN;
        CREATE ROLE notification_writer LOGIN;
        CREATE ROLE badge_writer LOGIN;
        CREATE ROLE service_reader LOGIN;
        GRANT USAGE ON SCHEMA zg TO service_reader;
        GRANT SELECT ON zg.service_account, zg.learning_student_identity, zg.message,
                        zg.received_message, zg.badge, zg.badge_award, zg.service_badge_icon TO service_reader;
        GRANT SELECT (message_id, kind, deadline_at) ON zg.admin_notification_meta TO service_reader;
        GRANT SELECT (file_id, owner_id, purpose, archived_at, content_version), UPDATE (file_id)
            ON zg.admin_library_file TO badge_writer;
        GRANT SELECT (file_id, content_version, media_type) ON zg.admin_library_file_version TO badge_writer;
        GRANT SELECT, INSERT, UPDATE, DELETE ON zg.admin_badge_icon TO badge_writer;
        INSERT INTO zg.admin_library_file (file_id, owner_id, title, purpose)
            VALUES ('00000000-0000-0000-0000-000000000033', 'shared:admin_A', '图标', 'general');
        INSERT INTO zg.admin_library_file_version VALUES
            ('00000000-0000-0000-0000-000000000033', 1, 'a.png', 'image/png', 3, 'old'::bytea, 'shared:admin_A', now()),
            ('00000000-0000-0000-0000-000000000033', 2, 'a.png', 'image/png', 3, 'new'::bytea, 'shared:admin_A', now());
        GRANT USAGE ON SCHEMA zg TO engagement_reader, notification_writer, badge_writer;
        GRANT SELECT ON ALL TABLES IN SCHEMA zg TO engagement_reader;
        GRANT SELECT ON zg.admin_account, zg.account, zg.member_identity TO notification_writer, badge_writer;
        GRANT UPDATE (admin_account_id) ON zg.admin_account TO notification_writer, badge_writer;
        GRANT UPDATE (account_id) ON zg.account TO notification_writer;
        GRANT SELECT ON zg.account_term TO notification_writer;
        GRANT SELECT, INSERT ON zg.message, zg.received_message, zg.admin_notification_meta TO notification_writer;
        GRANT SELECT, INSERT, UPDATE ON zg.admin_notification_request TO notification_writer;
        GRANT SELECT, INSERT, UPDATE ON zg.badge, zg.admin_badge_meta, zg.admin_badge_award_request TO badge_writer;
        GRANT SELECT, INSERT ON zg.badge_award, zg.admin_badge_award_meta TO badge_writer;
        GRANT UPDATE (achievements) ON zg.account TO badge_writer;
    """)
    socket = urlencode({'host': db.info.host, 'port': db.info.port})
    reader = f'postgresql://engagement_reader@/postgres?{socket}'
    os.environ.update(ADMIN_NOTIFICATION_WRITE_ENABLED='true', ADMIN_BADGE_WRITE_ENABLED='true',
                      LEARNING_DATABASE_URL=reader,
                      ADMIN_NOTIFICATION_WRITE_DATABASE_URL='', ADMIN_BADGE_WRITE_DATABASE_URL='')
    app = FastAPI()
    app.state.settings = Settings(auth_mode='shared')
    app.dependency_overrides[current_admin] = lambda: Identity(id='admin_A', name='管理员', role='admin')
    app.include_router(notification_router)
    app.include_router(badge_router)
    notice_path = '/api/auth/notifications'
    badges_path = '/api/auth/badges'
    notice_body = dict(kind='notification', title='新通知', content='正文',
                       audience={'account_ids': ['u1']}, idempotency_key='notice')
    badge_body = dict(name='新徽章', type='project', intro='依据', icon_file_id='00000000-0000-0000-0000-000000000033')
    request(app, 'POST', notice_path, 503, body=notice_body)
    request(app, 'POST', badges_path, 503, body=badge_body)
    os.environ.update(ADMIN_NOTIFICATION_WRITE_DATABASE_URL=reader, ADMIN_BADGE_WRITE_DATABASE_URL=reader)
    request(app, 'POST', notice_path, 503, body=notice_body)
    request(app, 'POST', badges_path, 503, body=badge_body)
    os.environ.update(ADMIN_NOTIFICATION_WRITE_DATABASE_URL=f'postgresql://notification_writer@/postgres?{socket}',
                      ADMIN_BADGE_WRITE_DATABASE_URL=f'postgresql://badge_writer@/postgres?{socket}')
    notice, _ = request(app, 'POST', notice_path, 201, body=notice_body)
    # 使用确定的排序时间，保证不依赖两次发送之间的时钟精度。
    db.execute("UPDATE zg.message SET sent_at = 3456 WHERE id = %s", (notice['notification']['id'],))
    deadline = int(time() * 1000) + 86_400_000
    task, _ = request(app, 'POST', notice_path, 201, body=dict(
        notice_body, title='助教任务', kind='ta_task', deadline_at=deadline, idempotency_key='task'))
    badge, _ = request(app, 'POST', badges_path, 201, body=badge_body)
    request(app, 'GET', notice_path, 200)
    request(app, 'GET', badges_path, 200)
    badge_path = '/api/auth/badges/' + badge['badge_id']
    awards, _ = request(app, 'POST', badge_path + '/awards', 201, body=dict(
        account_ids=['u1'], reason='完成', idempotency_key='award'))
    owners, _ = request(app, 'GET', badge_path + '/awarded-owners', 200,
                        query_string=b'account_ids=u1&account_ids=u2')
    assert owners == ['u1']
    definitions, _ = request(app, 'GET', badges_path, 200)
    assert definitions['badge_total'] == definitions['award_total'] == 2
    assert all(item['awarded_count'] == 1 for item in definitions['items'])
    ledger, _ = request(app, 'GET', '/api/auth/badge-awards', 200, query_string=b'q=USER1')
    assert len(ledger['items']) == 2
    assert all(item['username'] == 'user1' and item['owner_name'] == '成员一' and item['badge_name']
               for item in ledger['items'])
    request(app, 'PATCH', badge_path, 200, body={'expected_version': 1, 'status': 'disabled'})
    db.execute('UPDATE zg.admin_library_file SET content_version = 2, version = 2')
    assert db.execute("SELECT has_table_privilege('service_reader', 'zg.admin_library_file_version', 'SELECT')").fetchone() == (False,)
    service = ROOT.parent / 'szumiee-service-api'
    env = {key: value for key, value in os.environ.items() if key not in {'PYTHONPATH', 'PYTHONHOME'}}
    env.update(AUTH_MODE='shared', DATABASE_URL=f'postgresql://service_reader@/postgres?{socket}')
    for with_metadata in (True, False):
        if not with_metadata:
            db.execute('ALTER TABLE zg.admin_notification_meta RENAME TO admin_notification_meta_unavailable')
        run([service / '.venv/bin/python', '-c', SERVICE_CHECK, json.dumps([
            notice['notification']['id'], task['notification']['id'], deadline,
            awards['created'][0]['badge_award_id'], with_metadata,
        ])], cwd=service, env=env, check=True, timeout=15)
    assert db.execute("SELECT is_read FROM zg.received_message WHERE message_id=%s",
                      (notice['notification']['id'],)).fetchone() == (False,)


if __name__ == '__main__':
    run_isolated(scenario)
    print('通知与徽章管理写入及培养端回读通过')
