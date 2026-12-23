"""管理端密码重置及临时凭据流程。"""

from datetime import datetime, timedelta, timezone
from hmac import compare_digest
from secrets import randbelow
from threading import BoundedSemaphore
from typing import Literal

import jwt
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.admin_accounts.changes import VersionCheck, accountChange, accountWriter, recordChange
from app.auth.dependencies import Admin, check_origin, check_password, unavailable
from app.auth.http import AuthRoute
from app.core.security import ISSUER, password_hasher
from app.core.shared_auth import credential_tag, shared_auth_engine

PREFIX = '!p01!'
AUDIENCE = 'szumiee-admin-password-change'
_HASH_SLOTS = BoundedSemaphore(2)
router = APIRouter(prefix='/api/auth', tags=['password-reset'], route_class=AuthRoute)


class ResetResult(BaseModel):
    """一次性返回临时密码和失效时间。"""

    temporary_password: str = Field(pattern=r'^[0-9]{6}$')
    expires_at: datetime


class ChangeRequired(BaseModel):
    """临时密码换取的限改密凭据。"""

    password_change_required: Literal[True] = True
    change_token: str


class ChangeBody(BaseModel):
    """提交限改密凭据及新的长期密码。"""

    change_token: SecretStr = Field(min_length=1, max_length=4096)
    new_password: SecretStr = Field(min_length=12, max_length=128)


def _writer(request: Request):
    settings = request.app.state.settings
    if settings.auth_mode != 'shared' or settings.password_reset_database_url is None:
        raise unavailable()
    return shared_auth_engine(settings.password_reset_database_url.get_secret_value())


def _hash(value: str) -> str:
    if not _HASH_SLOTS.acquire(blocking=False):
        raise unavailable()
    try:
        return password_hasher.hash(value)
    finally:
        _HASH_SLOTS.release()


_SERVICE_RESET = text("""
    UPDATE zg.service_account sa SET password_hash=:hash, session_id=NULL, password_reset_attempts=0,
        password_reset_expires_at=clock_timestamp() + interval '24 hours'
    WHERE sa.account_id=(SELECT si.service_account_id FROM zg.learning_student_identity si
        WHERE si.student_id=:target)
    RETURNING sa.account_id::text AS target_id, password_reset_expires_at AS expires_at
""")
_ACTIVE_ADMIN = text("""
    SELECT password_hash, password_reset_expires_at, role_version FROM zg.admin_account
    WHERE admin_account_id=:id AND role='admin' AND disabled_at IS NULL
        AND must_change_password AND password_reset_attempts < 5
        AND password_reset_expires_at > clock_timestamp() FOR UPDATE
""")


def _reset(request: Request, response: Response, admin: Admin, target: str, kind: str) -> ResetResult:
    check_origin(request)
    if admin.role not in {'admin', 'super_admin'} or kind != 'service':
        raise HTTPException(403, '无权重置此账号的密码')
    if not target or '\x00' in target or len(target) > 200:
        raise HTTPException(422, '账号编号无效')
    if not request.app.state.settings.password_reset_enabled:
        raise HTTPException(503, '密码重置尚未启用')
    engine = _writer(request)
    temporary = f'{randbelow(1_000_000):06d}'
    stored = PREFIX + _hash(temporary)
    stmt = _SERVICE_RESET
    try:
        with engine.begin() as db:
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
            row = db.execute(stmt, {'hash': stored, 'target': target}).mappings().one_or_none()
            if row is None:
                raise HTTPException(404, '未找到可重置的目标账号')
            db.execute(text("""
                INSERT INTO zg.password_reset_audit (actor_admin_id, target_id, target_platform)
                VALUES (:actor, :target, :platform)
            """), {'actor': admin.id, 'target': row['target_id'], 'platform': kind})
    except SQLAlchemyError as error:
        # 历史成员若关联多个登录凭据，拒绝模糊重置并回滚。
        if getattr(getattr(error, 'orig', None), 'sqlstate', None) == '21000':
            raise HTTPException(409, '该成员关联多个服务账号，无法确定重置目标') from None
        raise unavailable() from None
    response.headers['Cache-Control'] = 'no-store'
    return ResetResult(temporary_password=temporary, expires_at=row['expires_at'])


@router.post('/members/{account_id:path}/password-reset', responses={403: {}, 404: {}, 409: {}, 503: {}})
def reset_service_password(request: Request, response: Response, admin: Admin, account_id: str) -> ResetResult:
    """为成员关联的服务平台登录账号签发临时密码。"""
    return _reset(request, response, admin, account_id, 'service')


@router.post('/admin-accounts/{admin_account_id:path}/password-reset', responses={403: {}, 404: {}, 409: {}, 503: {}})
def reset_admin_password(request: Request, response: Response, admin: Admin,
                         admin_account_id: str, body: VersionCheck) -> ResetResult:
    """为其他在任普通管理员签发一次性展示的临时密码。"""
    target = admin_account_id
    with accountChange(request, admin, target, body.expected_role_version, 'admin_password_reset') as (db, item):
        if item['role'] != 'admin':
            raise HTTPException(403, '该账号受保护')
        temporary = f'{randbelow(1_000_000):06d}'
        expires = db.scalar(text("""
            UPDATE zg.admin_account SET password_hash=:stored, password_reset_attempts=0,
                password_reset_expires_at=clock_timestamp() + interval '24 hours', must_change_password=true
            WHERE admin_account_id=:target RETURNING password_reset_expires_at
        """), dict(stored=_hash(temporary), target=target))
        recordChange(db, admin.id, target, 'password_reset', 'admin', 'admin')
    response.headers['Cache-Control'] = 'no-store'
    return ResetResult(temporary_password=temporary, expires_at=expires)


def temporary_login(request: Request, account_id: str, password: str, secret: str) -> ChangeRequired:
    """串行校验临时密码，并提交失败计数或签发改密令牌。"""
    token = None
    with accountWriter(request, 'admin_password_reset').begin() as db:
        db.execute(text("SET LOCAL statement_timeout = '5s'"))
        row = db.execute(_ACTIVE_ADMIN, {'id': account_id}).mappings().one_or_none()
        if row:
            stored = row['password_hash']
            if check_password(password, stored):
                now = datetime.now(timezone.utc)
                if now < row['password_reset_expires_at']:
                    token = jwt.encode({
                        'iss': ISSUER, 'aud': AUDIENCE, 'sub': account_id,
                        'exp': min(row['password_reset_expires_at'], now + timedelta(minutes=10)),
                        'generation': credential_tag(secret, stored).hex(), 'version': row['role_version'],
                    }, secret, algorithm='HS256')
            else:
                db.execute(text("""
                    UPDATE zg.admin_account SET password_reset_attempts=password_reset_attempts + 1
                    WHERE admin_account_id=:id
                """), {'id': account_id})
    if token is None:
        raise HTTPException(401, '账号或密码错误')
    return ChangeRequired(change_token=token)


@router.post('/password-change', status_code=204, responses={401: {}, 403: {}, 422: {}, 503: {}})
def change_admin_password(body: ChangeBody, request: Request) -> Response:
    """持限改密令牌替换临时密码，成功后重新登录。"""
    check_origin(request)
    settings = request.app.state.settings
    secret = settings.jwt_secret.get_secret_value() if settings.jwt_secret else ''
    if len(secret.encode()) < 32:
        raise unavailable()
    invalid = HTTPException(401, '改密凭据已失效，请重新登录')
    try:
        claims = jwt.decode(body.change_token.get_secret_value(), secret, algorithms=['HS256'],
                            issuer=ISSUER, audience=AUDIENCE,
                            options={'require': ['exp', 'sub', 'generation'], 'strict_aud': True})
        generation = claims['generation']
        if not isinstance(generation, str):
            raise invalid
    except jwt.InvalidTokenError:
        raise invalid from None
    new_password = body.new_password.get_secret_value()
    if '\x00' in new_password:
        raise HTTPException(422, '新密码包含无效字符')
    try:
        with accountWriter(request, 'admin_password_reset').begin() as db:
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
            row = db.execute(_ACTIVE_ADMIN, {'id': claims['sub']}).mappings().one_or_none()
            stored = row['password_hash'] if row else None
            if not stored or claims.get('version') != row['role_version'] or not compare_digest(
                generation.encode(), credential_tag(secret, stored).hex().encode()
            ):
                raise invalid
            changed = db.execute(text("""
                UPDATE zg.admin_account SET password_hash=:hash, password_reset_expires_at=NULL,
                    password_reset_attempts=0, must_change_password=false WHERE admin_account_id=:id
                    AND password_reset_expires_at > clock_timestamp()
            """), {'id': claims['sub'], 'hash': _hash(new_password)})
            if changed.rowcount != 1:
                raise invalid
            recordChange(db, claims['sub'], claims['sub'], 'password_change', 'admin', 'admin')
    except SQLAlchemyError:
        raise unavailable() from None
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})


class PersonalChange(BaseModel):
    """本人改密只接受当前和新密码，不接受账号标识。"""
    model_config = {'extra': 'forbid'}
    current_password: SecretStr = Field(min_length=1, max_length=4096)
    new_password: SecretStr = Field(min_length=12, max_length=128)


@router.post('/me/password', status_code=204, responses={401: {}, 403: {}, 422: {}, 503: {}})
def change_own_password(body: PersonalChange, request: Request, admin: Admin) -> Response:
    """当前会话复核原密码，事务提交后旧版本会话不再可用。"""
    check_origin(request)
    if not admin._shared_session:
        raise HTTPException(403, '当前模式不支持此操作')
    old = body.current_password.get_secret_value()
    new = body.new_password.get_secret_value()
    if old == new or '\x00' in new or '\x00' in old:
        raise HTTPException(422, '请核对密码')
    try:
        with accountWriter(request, 'admin_password_reset').begin() as db:
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
            row = db.execute(text("""
                SELECT role, password_hash FROM zg.admin_account WHERE admin_account_id=:id
                AND role_version=:version AND disabled_at IS NULL AND NOT must_change_password FOR UPDATE
            """), dict(id=admin.id, version=admin._login_version)).mappings().one_or_none()
            if not row or row['role'] != admin.role:
                raise HTTPException(401, '请重新登录')
            if not check_password(old, row['password_hash']):
                raise HTTPException(403, '当前密码错误')
            db.execute(text("""
                UPDATE zg.admin_account SET password_hash=:stored WHERE admin_account_id=:id
            """), dict(stored=_hash(new), id=admin.id))
            recordChange(db, admin.id, admin.id, 'password_change', admin.role, admin.role)
    except SQLAlchemyError:
        raise unavailable() from None
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
