"""通过领域事务提供的真实连接验证事务属性、快照和归还。"""

import os
import re
import sys
from unittest import TestCase

from postgres_fixture import ORIGIN, run_isolated
from shared_course_create import request as asgiRequest
from fastapi import APIRouter, FastAPI, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.core.config import Settings
from app.core.database import dispose_engines, pooled_engine
from app.core.diagnostics import RequestDiagnostics
from app.learning.dependencies import learning_connection
from app.learning.route.distribution import distribution_write
from app.library.repository import transaction as library_transaction


VALUE = text('SELECT value FROM j2_probe WHERE id = 1')
UPDATE = text('UPDATE j2_probe SET value = 99 WHERE id = 1')
READ_DEFAULTS = ('read committed', 'off', '0', '0')
WRITE_DEFAULTS = ('repeatable read', 'on', '11s', '7s')


def _txSettings(connection):
    return tuple(connection.exec_driver_sql('SHOW ' + name).scalar_one() for name in (
        'transaction_isolation', 'transaction_read_only', 'statement_timeout', 'lock_timeout',
    ))


def _request(**settings):
    app = FastAPI()
    app.state.settings = Settings(_env_file=None, **settings)
    return Request({'type': 'http', 'app': app, 'headers': [(b'origin', ORIGIN)]})


def _assertReturned(url, pid, expected, defaults=READ_DEFAULTS):
    with pooled_engine(url).begin() as connection:
        assert connection.scalar(text('SELECT pg_backend_pid()')) == pid
        assert _txSettings(connection) == defaults
        assert connection.scalar(VALUE) == expected


def _checkReadTransactions(owner):
    url = os.environ['LEARNING_DATABASE_URL']
    request = _request(learning_database_url=url)
    admin = Identity(id='probe', name='合成管理员', role='admin')
    cases = (
        (learning_connection, 'learning.read', '共享学习数据暂不可用'),
        (library_transaction, 'library.read', '资料数据库暂不可用'),
    )
    for transaction, name, detail in cases:
        owner.execute('UPDATE j2_probe SET value = 10 WHERE id = 1')
        with transaction(request, admin) as connection:
            assert _txSettings(connection) == ('repeatable read', 'on', '5s', '0'), name
            assert connection.scalar(text('SELECT current_user')) == 'course_writer'
            pid = connection.scalar(text('SELECT pg_backend_pid()'))
            assert connection.scalar(VALUE) == 10
            owner.execute('UPDATE j2_probe SET value = 20 WHERE id = 1')
            assert owner.execute('SELECT value FROM j2_probe WHERE id = 1').fetchone() == (20,)
            assert connection.scalar(VALUE) == 10, name
        _assertReturned(url, pid, 20)

        with TestCase().assertRaises(HTTPException) as rejection:
            with transaction(request, admin) as connection:
                assert connection.scalar(text('SELECT pg_backend_pid()')) == pid
                try:
                    connection.execute(UPDATE)
                except DBAPIError as error:
                    assert error.orig.sqlstate == '25006', name
                    raise
        assert (rejection.exception.status_code, rejection.exception.detail) == (503, detail)
        _assertReturned(url, pid, 20)
        print(f'{name}: RR/RO/5s，独立提交后的旧快照，拒写 25006→503，同一后端归还通过')


def _checkWriteTransactions(owner):
    owner.execute('CREATE ROLE j2_writer LOGIN')
    owner.execute('GRANT SELECT, UPDATE ON j2_probe TO j2_writer')
    # 反向的角色默认值让 RC、RW 和两个本地超时的丢失可被发现。
    owner.execute("ALTER ROLE j2_writer SET default_transaction_isolation = 'repeatable read'")
    owner.execute('ALTER ROLE j2_writer SET default_transaction_read_only = on')
    owner.execute("ALTER ROLE j2_writer SET statement_timeout = '11s'")
    owner.execute("ALTER ROLE j2_writer SET lock_timeout = '7s'")
    reader = os.environ['LEARNING_DATABASE_URL']
    writer = make_url(reader).set(username='j2_writer').render_as_string(hide_password=False)
    request = _request(
        production_strict=True,
        learning_database_url=reader,
        learning_route_write_enabled=True,
        learning_route_write_database_url=writer,
        learning_course_creator_map={'probe': 'synthetic'},
    )
    admin = Identity(id='probe', name='合成管理员', role='super_admin')

    owner.execute('UPDATE j2_probe SET value = 10 WHERE id = 1')
    with distribution_write(request, admin) as connection:
        assert _txSettings(connection) == ('read committed', 'off', '5s', '3s'), 'distribution.write'
        assert connection.scalar(text('SELECT current_user')) == 'j2_writer'
        pid = connection.scalar(text('SELECT pg_backend_pid()'))
        assert connection.scalar(VALUE) == 10
        owner.execute('UPDATE j2_probe SET value = 20 WHERE id = 1')
        assert connection.scalar(VALUE) == 20
        assert connection.execute(UPDATE).rowcount == 1
    assert owner.execute('SELECT value FROM j2_probe WHERE id = 1').fetchone() == (99,)
    _assertReturned(writer, pid, 99, WRITE_DEFAULTS)
    print('distribution.write: 专用角色、RC/RW/3s/5s、后续语句读到独立提交，提交后同一后端归还通过')

    owner.execute('CREATE TABLE j2_ungranted (value integer)')
    seen_ids = set()
    diagnostics = []
    with owner.transaction():
        owner.execute('SELECT id FROM j2_probe WHERE id = 2 FOR UPDATE')
        _checkWriteFailure(owner, request.app.state.settings, writer, admin, pid,
                           'SELECT id FROM j2_probe WHERE id = 2 FOR UPDATE', '55P03', 'timeout', seen_ids, diagnostics)
    _checkWriteFailure(owner, request.app.state.settings, writer, admin, pid,
                       'SELECT pg_sleep(8)', '57014', 'timeout', seen_ids, diagnostics)
    _checkWriteFailure(owner, request.app.state.settings, writer, admin, pid,
                       'SELECT value FROM j2_ungranted', '42501', 'database', seen_ids, diagnostics)
    _checkWriteFailure(owner, request.app.state.settings, writer, admin, pid,
                       None, None, 'conflict', seen_ids, diagnostics)
    assert not diagnostics, '; '.join(diagnostics)


def _checkWriteFailure(owner, settings, writer, admin, pid, statement, sqlstate, category, seen_ids, diagnostics):
    app = FastAPI()
    app.state.settings = settings
    app.add_middleware(RequestDiagnostics)
    router = APIRouter(route_class=AuthRoute)
    cases_seen = []

    @router.put('/probe/{value}')
    def writeProbe(request: Request, value: str):
        """在受测写事务中触发真实库故障或固定业务冲突。"""
        with distribution_write(request, admin) as connection:
            assert connection.scalar(text('SELECT pg_backend_pid()')) == pid
            connection.execute(text('UPDATE j2_probe SET value = :value WHERE id = 1'), {'value': 100})
            if statement is None:
                raise HTTPException(409, '合成版本冲突')
            try:
                connection.execute(text(statement + ' /* synthetic_sql_marker */'))
            except DBAPIError as error:
                cases_seen.append(error.orig.sqlstate)
                raise

    app.include_router(router)
    expected = 503 if sqlstate else 409
    detail = '共享路线分发暂不可用' if sqlstate else '合成版本冲突'
    with TestCase().assertLogs('app', 'INFO') as logs:
        body, headers = asgiRequest(app, 'PUT', '/probe/synthetic_path_marker', expected,
                                    body={'value': 'synthetic_body_marker'}, cookie=b'example=synthetic_cookie_marker',
                                    query_string=b'q=synthetic_query_marker')
    assert cases_seen == ([sqlstate] if sqlstate else [])
    assert body == {'detail': detail}
    assert set(headers) == {b'cache-control', b'content-length', b'content-type', b'x-request-id'}
    identifier = headers[b'x-request-id'].decode()
    assert re.fullmatch(r'[a-f0-9]{32}', identifier) and identifier not in seen_ids
    seen_ids.add(identifier)
    assert owner.execute('SELECT value FROM j2_probe WHERE id = 1').fetchone() == (99,)
    _assertReturned(writer, pid, 99, WRITE_DEFAULTS)

    http = [record for record in logs.records if record.name == 'app.core.diagnostics']
    record, = http
    http_category = 'unavailable' if sqlstate else 'conflict'
    assert f'request_id={identifier} ' in record.getMessage()
    assert f'operation=writeProbe status={expected} category={http_category} ' in record.getMessage()
    assert all(marker not in line for marker in (
        'synthetic_path_marker', 'synthetic_body_marker', 'synthetic_cookie_marker', 'synthetic_query_marker',
        'synthetic_sql_marker', 'j2_probe', 'j2_ungranted', 'postgresql',
    ) for line in logs.output), '诊断含被禁止的输入或数据库内容'

    warnings = [record for record in logs.records if record.name == 'app.learning.diagnostics']
    if sqlstate:
        if len(warnings) != 1:
            diagnostics.append(f'{sqlstate}: 缺少唯一的分发诊断 warning（实际 {len(warnings)}）')
        else:
            warning, = warnings
            assert warning.levelname == 'WARNING' and warning.exc_info is None
            assert re.fullmatch(
                rf'learning_database_unavailable request_id={identifier} operation=distribution.write '
                rf'route=writeProbe elapsed_ms=[0-9]+[.][0-9] category={category} '
                rf'error_type=(?:OperationalError|ProgrammingError) sqlstate={sqlstate}',
                warning.getMessage(),
            )
            print(f'distribution.write: {sqlstate} 诊断={category}，warning/请求日志/响应头同号')
    else:
        assert not warnings
    print(f'distribution.write: {sqlstate or "业务冲突"} ASGI {expected}、固定响应、回滚及同一后端归还')


def _scenario(owner, mode):
    assert owner.info.server_version // 10000 == 18
    assert owner.info.host.startswith('/tmp/')
    assert owner.execute('SHOW listen_addresses').fetchone() == ('',)
    owner.execute('CREATE ROLE course_writer LOGIN')
    owner.execute('CREATE TABLE j2_probe (id integer PRIMARY KEY, value integer NOT NULL)')
    owner.execute('INSERT INTO j2_probe VALUES (1, 10), (2, 0)')
    owner.execute('GRANT SELECT, UPDATE ON j2_probe TO course_writer')
    try:
        if mode in ('probe', 'rr'):
            _checkReadTransactions(owner)
        if mode in ('probe', 'rw'):
            _checkWriteTransactions(owner)
    finally:
        dispose_engines()


if __name__ == '__main__':
    assert sys.argv[1:] in ([], ['probe'], ['rr'], ['rw'])
    mode = sys.argv[1] if len(sys.argv) > 1 else 'probe'
    run_isolated(lambda owner: _scenario(owner, mode))
