"""核对生产配置，并通过只读事务探测当前启用的数据库依赖。"""

from collections.abc import Iterator
from urllib.parse import urlsplit

from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import Settings
from app.core.database import pooled_engine

AUTH_HEAD = '0004_admin_appointments'
# 配置前缀、必要对象、限定认证模式。探针仅查对象存在性，不试写业务表。
_WRITERS = {
    'learning_course_write': ('zg.course zg.chapter zg.admin_actor', None),
    'learning_route_write': ('zg.route zg.route_stage zg.route_course', None),
    'learning_task_write': ('zg.task zg.chapter', None),
    'learning_assignment_write': ('zg.assignment zg.assignment_file', None),
    'learning_course_version_write': ('zg.admin_course_version zg.admin_actor', None),
    'learning_course_confirmation_write': ('zg.admin_course_version zg.admin_course_confirmation', None),
    'admin_member_write': ('zg.account zg.account_term', None),
    'admin_member_account_import': ('zg.admin_member_account_import zg.learning_student_identity', 'shared'),
    'admin_library_write': ('zg.admin_library_file zg.admin_library_folder zg.admin_library_file_version', None),
    'admin_notification_write': ('zg.admin_account zg.admin_notification_meta zg.admin_notification_request', None),
    'admin_badge_write': ('zg.admin_account zg.admin_badge_meta zg.admin_badge_award_meta', None),
    'seating_write': ('zg.account zg.classroom zg.classroom_layout_cell zg.seat_assignment zg.seating_import_preview', None),
    'admin_appointment_write': ('admin_auth.admin_account', 'local'),
    'certification_write': ('zg.certification zg.admin_certification_audit', 'shared'),
    'certification_manual_award_write': (
        'zg.admin_manual_certification_award zg.admin_manual_certification_award_batch', 'shared',
    ),
    'admin_account_create': ('zg.admin_account zg.admin_account_audit', 'shared'),
    'admin_account_status': ('zg.admin_account zg.admin_account_audit', 'shared'),
    'admin_role_change': ('zg.admin_account zg.admin_account_audit', 'shared'),
    'admin_password_reset': ('zg.admin_account zg.admin_account_audit', 'shared'),
    'password_reset': ('zg.password_reset_audit zg.admin_account zg.service_account', 'shared'),
}


def _dependencies(settings: Settings) -> Iterator[tuple[str, SecretStr | None, str]]:
    yield 'database_url', settings.database_url, 'admin_auth.admin_account admin_auth.shared_admin_session admin_auth.admin_profile'
    if settings.auth_mode == 'shared':
        yield 'shared_auth_database_url', settings.shared_auth_database_url, 'zg.admin_account'
    yield 'learning_database_url', settings.learning_database_url, 'zg.account zg.course zg.chapter zg.route'
    for prefix, (tables, mode) in _WRITERS.items():
        enabled = getattr(settings, prefix + '_enabled')
        if prefix == 'learning_course_write' and enabled is None and not settings.production_strict:
            enabled = settings.learning_write_url('course') is not None
        if not enabled:
            continue
        if mode and settings.auth_mode != mode:
            raise ValueError(f'{prefix.upper()}_ENABLED 与 AUTH_MODE 冲突')
        key = prefix.removesuffix('_write') if prefix == 'certification_manual_award_write' else prefix
        name = key + '_database_url'
        url = getattr(settings, name)
        if prefix in ('learning_course_write', 'learning_route_write', 'learning_task_write', 'learning_assignment_write'):
            url = settings.learning_write_url(prefix.split('_')[1])
        yield name, url, tables


def _checkedUrl(name: str, value: SecretStr | None) -> str:
    raw = value.get_secret_value() if value else ''
    try:
        url = make_url(raw)
        if url.drivername not in ('postgresql', 'postgresql+psycopg') or not url.database:
            raise ValueError
        if '<' in raw or '>' in raw or raw != raw.strip():
            raise ValueError
    except (ValueError, SQLAlchemyError):
        raise ValueError(f'{name.upper()} 缺失或格式不正确') from None
    return raw


def _httpsOrigin(origin: str) -> bool:
    parsed = urlsplit(origin)
    return bool(parsed.scheme == 'https' and parsed.hostname and not parsed.username
                and not parsed.path and not parsed.query and not parsed.fragment
                and (parsed.port is None or parsed.port > 0))


def validateStartup(settings: Settings) -> None:
    """严格模式下仅验证静态配置，连接短时中断由就绪探针处理。"""
    if not settings.production_strict:
        return
    if not settings.jwt_secret or len(settings.jwt_secret.get_secret_value().strip().encode()) < 32:
        raise ValueError('JWT_SECRET 至少需要 32 字节')
    if not settings.cookie_secure or not all(_httpsOrigin(o.strip()) for o in settings.auth_origins.split(',')):
        raise ValueError('请启用 COOKIE_SECURE 并配置 HTTPS AUTH_ORIGINS')
    for name, value, _ in _dependencies(settings):
        _checkedUrl(name, value)
    if settings.learning_route_write_enabled or settings.learning_assignment_write_enabled:
        if not any(k.strip() and v.strip() for k, v in settings.learning_course_creator_map.items()):
            raise ValueError('路线或作业写入缺少 LEARNING_COURSE_CREATOR_MAP')
    if settings.auth_mode == 'local' and (settings.admin_notification_write_enabled or settings.admin_badge_write_enabled):
        if not any(admin.strip() and operator.strip() for admin, operator in settings.admin_engagement_operator_map.items()):
            raise ValueError('缺少 ADMIN_ENGAGEMENT_OPERATOR_MAP')
    if settings.learning_course_confirmation_write_enabled:
        teachers = settings.learning_course_confirmation_teacher_map.get(settings.auth_mode, {})
        if not any(admin.strip() and teacher.strip() for admin, teacher in teachers.items()):
            raise ValueError('缺少 LEARNING_COURSE_CONFIRMATION_TEACHER_MAP')


def isReady(settings: Settings) -> bool:
    """检查核心依赖、认证迁移版本和启用的写库，不向响应传递诊断详情。"""
    try:
        validateStartup(settings)
        if not settings.jwt_secret or len(settings.jwt_secret.get_secret_value().encode()) < 32:
            return False
        targets: dict[str, set[str]] = {}
        for name, value, tables in _dependencies(settings):
            targets.setdefault(_checkedUrl(name, value), set()).update(tables.split())
        for url, tables in targets.items():
            with pooled_engine(url).begin() as connection:
                connection.execute(text('SET TRANSACTION READ ONLY'))
                connection.execute(text("SET LOCAL statement_timeout = '2s'"))
                missing = connection.scalar(text('''
                    SELECT EXISTS (SELECT FROM unnest(CAST(:tables AS text[])) AS t(name)
                                   WHERE to_regclass(name) IS NULL)
                '''), {'tables': sorted(tables)})
                if missing:
                    return False
                if 'zg.admin_actor' in tables and not connection.scalar(text('''
                    SELECT
                        (SELECT count(*) = 6 FROM pg_attribute
                         WHERE attrelid = 'zg.admin_actor'::regclass AND attnum > 0 AND NOT attisdropped
                           AND attname = ANY(CAST(:actor_columns AS text[])))
                        AND EXISTS (
                            SELECT 1 FROM pg_attribute
                            WHERE attrelid = 'zg.course'::regclass
                              AND attname = 'created_by_admin_actor_id' AND attnum > 0 AND NOT attisdropped
                        )
                        AND EXISTS (
                            SELECT 1 FROM pg_attribute
                            WHERE attrelid = 'zg.course'::regclass AND attname = 'created_by'
                              AND attnum > 0 AND NOT attisdropped AND NOT attnotnull
                        )
                        AND EXISTS (
                            SELECT 1 FROM pg_constraint
                            WHERE conrelid = 'zg.course'::regclass
                              AND conname = 'course_created_by_admin_actor_fkey' AND contype = 'f'
                        )
                        AND EXISTS (
                            SELECT 1 FROM pg_constraint
                            WHERE conrelid = 'zg.admin_actor'::regclass
                              AND conname = 'admin_actor_auth_mode_source_admin_id_key' AND contype = 'u'
                        )
                '''), {'actor_columns': [
                    'admin_actor_id', 'auth_mode', 'source_admin_id', 'display_name', 'first_seen_at', 'last_seen_at',
                ]}):
                    return False
                if 'admin_auth.admin_profile' in tables:
                    versions = connection.scalars(text('SELECT version_num FROM admin_auth.alembic_version')).all()
                    if versions != [AUTH_HEAD]:
                        return False
                if 'zg.route_stage' in tables and not connection.scalar(text('''
                    SELECT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'zg.route_stage'::regclass
                                   AND conname = 'route_stage_level_key' AND condeferrable)
                ''')):
                    return False
        return True
    except (SQLAlchemyError, ValueError, OSError):
        return False
