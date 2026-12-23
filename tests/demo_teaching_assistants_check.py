"""用真实 FastAPI 路由和临时 SQLite 验证助教样例。"""
import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from fastapi import FastAPI

from app.auth.dependencies import current_admin
from scripts.demo_teaching_assistants import mount_demo_teaching_assistants


ORIGIN = 'http://localhost:5175'


async def _verify(path):
    app = FastAPI()
    identity = SimpleNamespace(role='admin')
    app.state.settings = SimpleNamespace(auth_origins=ORIGIN)
    app.dependency_overrides[current_admin] = lambda: identity

    async def request(method, route, body=None, origin=ORIGIN):
        messages = []
        headers = [(b'content-type', b'application/json')]
        if origin:
            headers.append((b'origin', origin.encode()))
        scope = {'type': 'http', 'asgi': {'version': '3.0'}, 'method': method, 'scheme': 'http',
                 'path': '/api/auth/demo-teaching-assistants/' + route, 'query_string': b'', 'headers': headers}

        async def receive():
            return {'type': 'http.request', 'body': json.dumps(body).encode() if body is not None else b''}

        async def send(event):
            messages.append(event)

        await app(scope, receive, send)
        data = b''.join(event.get('body', b'') for event in messages)
        return messages[0]['status'], json.loads(data) if data else None

    assert (await request('GET', 'options'))[0] == 404
    mount_demo_teaching_assistants(app, path)
    assert (await request('GET', 'options'))[0] == 200
    assert (await request('POST', 'appointments', {'member_ids': ['m1']}))[0] == 403
    identity.role = 'super_admin'
    assert (await request('POST', 'appointments', {'member_ids': ['m1']}, origin=None))[0] == 403
    status, result = await request('POST', 'appointments', {'member_ids': ['m1', 'm4', 'm5', 'unknown']})
    assert status == 200 and [row['status'] for row in result['items']] == [
        'appointed', 'appointed', 'already_active', 'ineligible',
    ]

    async def directory():
        code, data = await request('GET', 'directory')
        assert code == 200
        return {row['id']: row for row in data['items']}

    rows = await directory()
    assert rows['m6']['ended'] and not rows['m1']['assignments']
    owner = rows['m1']['term_id']
    existing = rows['m5']['assignments'][0]['id']
    course = dict(kind='association', period='2026级', target='c', owner_id=owner)
    camp = dict(kind='camp', period='2026', target='b', owner_id=owner)
    assert (await request('POST', 'assignments', {**course, 'owner_id': rows['m4']['term_id']}))[0] == 422
    assert (await request('POST', 'assignments', {**camp, 'owner_id': rows['m5']['term_id']}))[0] == 422
    assert (await request('POST', 'assignments', {**camp, 'period': '2027'}))[0] == 422
    assert (await request('POST', 'assignments', course))[0] == 409
    status, added = await request('POST', 'assignments', camp)
    assert status == 200
    edit = {**course, 'expected_revision': 1}
    assert (await request('PUT', f"assignments/{added['id']}", edit))[0] == 409
    status, moved = await request('PUT', f'assignments/{existing}', edit)
    assert status == 200 and moved['revision'] == 2
    assert (await request('PUT', f'assignments/{existing}', edit))[0] == 409
    rows = await directory()
    assert not rows['m5']['assignments']
    assert {item['id'] for item in rows['m1']['assignments']} == {added['id'], moved['id']}
    assert (await request('POST', f'terms/{owner}/revoke'))[0] == 204
    mount_demo_teaching_assistants(FastAPI(), path)
    assert (await directory())['m1']['ended']


if __name__ == '__main__':
    with TemporaryDirectory() as directory_name:
        asyncio.run(_verify(Path(directory_name) / 'assistants.sqlite3'))
    print('Demo teaching assistant workflow passed.')
