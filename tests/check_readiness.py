"""用独占 PostgreSQL 验证配置、启动生命周期与就绪探针。"""

import asyncio
import json
import os
from unittest.mock import patch

from postgres_fixture import OWNER, migrate_auth, run_isolated
from sqlalchemy import text


async def get(app, path):
    """调用真实 ASGI 路由，不启动网络监听。"""
    messages = []

    async def send(message):
        messages.append(message)

    async def receive():
        return {'type': 'http.request', 'body': b''}

    await app({'type': 'http', 'method': 'GET', 'path': path, 'headers': [], 'query_string': b''}, receive, send)
    return messages[0]['status'], json.loads(messages[1]['body'])


def scenario(db, outage):
    """验证隔离数据库的就绪依赖及实际停机、恢复。"""
    from app.core.config import Settings
    from app.core.database import pooled_engine
    from app.core.readiness import validateStartup
    from app.main import app

    def settings(**kwargs):
        return Settings(_env_file=None, **kwargs)

    url = os.environ['DATABASE_URL']
    legacy = settings()
    assert legacy.learning_write_url('course') == legacy.learning_database_url
    assert legacy.learning_write_url('route') is None
    assert settings(learning_route_write_enabled=True).learning_write_url('route') == legacy.learning_database_url
    assert legacy.learning_write_url('assignment') is None
    assert settings(learning_assignment_write_enabled=True).learning_write_url('assignment') == legacy.learning_database_url
    assert legacy.learning_write_url('task') is None
    assert settings(learning_course_write_enabled=False).learning_write_url('course') is None
    strict = dict(production_strict=True, cookie_secure=True, auth_origins='https://admin.example.org', auth_mode='shared')
    base = settings(**strict)
    validateStartup(base)
    for kind in ['course', 'route', 'task', 'assignment']:
        flag = f'learning_{kind}_write_enabled'
        key = f'learning_{kind}_write_database_url'
        config = settings(**strict, **{flag: True})
        assert config.learning_write_url(kind) is None
        extra = {'learning_course_creator_map': {'a': 'b'}} if kind in ('route', 'assignment') else {}
        config = settings(**strict, **{flag: True, key: url}, **extra)
        assert config.learning_write_url(kind).get_secret_value() == url
        validateStartup(config)
    try:
        validateStartup(settings(**strict, learning_route_write_enabled=True,
                                 learning_route_write_database_url=url))
    except ValueError as error:
        assert 'LEARNING_COURSE_CREATOR_MAP' in str(error)
    else:
        raise AssertionError('路线写入缺少业务创建人映射时未被拒绝')
    for invalid in [dict(cookie_secure=False), dict(jwt_secret='short'), dict(auth_origins='http://example.org'),
                    dict(certification_write_enabled=True), dict(learning_route_write_enabled=True),
                    dict(admin_appointment_write_enabled=True, admin_appointment_write_database_url=url),
                    dict(password_reset_enabled=True, password_reset_database_url='bad-private-url')]:
        try:
            validateStartup(settings(**(strict | invalid)))
        except ValueError as error:
            assert 'bad-private-url' not in str(error)
        else:
            raise AssertionError('无效配置未被拒绝')

    async def exercise():
        app.state.settings = base
        async with app.router.lifespan_context(app):
            fail = (503, {'status': 'not_ready'})
            ok = (200, {'status': 'ready'})
            assert await get(app, '/health') == (200, {'status': 'ok'})
            assert await get(app, '/ready') == fail
            db.execute('CREATE ROLE admin_login')
            db.execute('CREATE SCHEMA admin_auth')
            migrate_auth()
            db.execute('CREATE SCHEMA zg')
            for table in ('account', 'course', 'chapter', 'route'):
                db.execute(f'CREATE TABLE zg.{table} (id int)')
            assert await get(app, '/ready') == fail
            db.execute('CREATE TABLE zg.admin_account (id int)')
            assert await get(app, '/ready') == ok
            db.execute("UPDATE admin_auth.alembic_version SET version_num = 'old'")
            assert await get(app, '/ready') == fail
            db.execute("UPDATE admin_auth.alembic_version SET version_num = '0004_admin_appointments'")
            app.state.settings = settings(**strict, certification_write_enabled=True, certification_write_database_url=url)
            assert await get(app, '/ready') == fail
            db.execute('CREATE TABLE zg.certification (id int)')
            db.execute('CREATE TABLE zg.admin_certification_audit (id int)')
            assert await get(app, '/ready') == ok
            app.state.settings = settings(**strict, seating_write_enabled=True, seating_write_database_url=url)
            assert await get(app, '/ready') == fail
            for table in ('classroom', 'classroom_layout_cell', 'seat_assignment', 'seating_import_preview'):
                db.execute(f'CREATE TABLE zg.{table} (id int)')
            assert await get(app, '/ready') == ok
            app.state.settings = settings(**strict, learning_course_write_enabled=True,
                                          learning_course_write_database_url=url)
            assert await get(app, '/ready') == fail
            db.execute("""
                ALTER TABLE zg.course ADD COLUMN created_by_admin_actor_id text;
                CREATE TABLE zg.admin_actor (
                    admin_actor_id text PRIMARY KEY, auth_mode text NOT NULL, source_admin_id text NOT NULL,
                    display_name text NOT NULL, first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
                    UNIQUE (auth_mode, source_admin_id)
                );
                ALTER TABLE zg.course ADD COLUMN created_by text;
                ALTER TABLE zg.course ADD CONSTRAINT course_created_by_admin_actor_fkey
                    FOREIGN KEY (created_by_admin_actor_id) REFERENCES zg.admin_actor (admin_actor_id);
            """)
            assert await get(app, '/ready') == ok
            db.execute('DROP TABLE admin_auth.admin_profile')
            assert await get(app, '/ready') == fail
            assert await get(app, '/health') == (200, {'status': 'ok'})
            db.execute('CREATE TABLE admin_auth.admin_profile (id int)')
            assert await get(app, '/ready') == ok

            engine = pooled_engine(url)
            with engine.connect() as connection:
                before = connection.scalar(text('SELECT pg_postmaster_start_time()'))
            with outage():
                assert await get(app, '/health') == (200, {'status': 'ok'})
                assert await get(app, '/ready') == fail
            assert await get(app, '/ready') == ok
            assert pooled_engine(url) is engine
            with engine.connect() as connection:
                after = connection.scalar(text('SELECT pg_postmaster_start_time()'))
            assert after > before
            print('同一应用生命周期内 PostgreSQL 停止时 /ready 503，恢复后 200，复用原连接池')

    asyncio.run(exercise())


if __name__ == '__main__':
    with patch.dict(os.environ, {k: os.environ[k] for k in ('PATH', 'PG_BIN', 'HOME', 'LANG') if k in os.environ}, clear=True):
        run_isolated(scenario, learning_user=OWNER, include_outage=True)
    print('readiness: PASS')
