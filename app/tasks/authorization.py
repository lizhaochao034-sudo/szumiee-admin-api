"""共享认证来源与任务业务边界。"""
from functools import lru_cache
from time import time
from uuid import UUID

from fastapi import HTTPException
import jwt

from app.auth.dependencies import auth_engine, auth_settings, current_shared
from app.core.config import Settings
from app.core.security import COOKIE_NAME, ISSUER, SHARED_AUDIENCE
from app.tasks.redis_clients import RedisClients, QueueUnavailable
from app.tasks.store import TaskSettings


@lru_cache(maxsize=1)
def clients():
    """应用进程惰性创建，避免同步启动依赖 Redis。"""
    return RedisClients(TaskSettings())


def scope(request, admin):
    """保存内部会话引用和到期秒数，不保存原 Cookie。"""
    settings, _, secret = auth_settings(request)
    if settings.auth_mode != "shared" or not admin.business_admin:
        raise HTTPException(403, "任务仅支持共享管理员")
    try:
        claims = jwt.decode(request.cookies.get(COOKIE_NAME, ""), secret, algorithms=["HS256"],
                            issuer=ISSUER, audience=SHARED_AUDIENCE,
                            options={"require": ["sub", "exp", "iat", "jti"], "strict_aud": True})
        sid = str(UUID(claims["jti"]))
    except (jwt.InvalidTokenError, ValueError, TypeError):
        raise HTTPException(401, "会话不可用") from None
    if claims["sub"] != admin.id:
        raise HTTPException(403, "会话不匹配")
    return dict(session=sid, expires=claims["exp"], role=admin.role, version=admin._login_version)


def permitted(settings, kind):
    """只读取原业务写入许可和连接，不开启任何原开关。"""
    if kind == "notification":
        return bool(settings.admin_notification_write_enabled and settings.admin_notification_write_database_url)
    return kind == "certificate-export" and settings.learning_database_url is not None


def admission(request, admin, kind):
    """区分业务拒绝和暂不可用。"""
    if not permitted(request.app.state.settings, kind) or not admin.business_admin:
        raise HTTPException(403, "业务未开放")
    try:
        clients().requireAdmission(kind, business_enabled=True, authorized=True)
    except QueueUnavailable:
        raise HTTPException(503, "暂不接收任务") from None


def authorize(task):
    """独立核对提交会话、共享账号、实时版本、禁用及业务配置。"""
    settings = Settings()
    saved = task["scope"]
    if (task["source"] != "shared" or settings.auth_mode != "shared" or
            time() >= saved["expires"] or not settings.database_url or not settings.jwt_secret):
        raise HTTPException(403)
    secret = settings.jwt_secret.get_secret_value()
    if len(secret.encode()) < 32:
        raise HTTPException(503)
    identity = current_shared(settings, auth_engine(settings.database_url.get_secret_value()),
                              secret, task["actor"], UUID(saved["session"]))
    if (not identity or identity.role != saved["role"] or identity._login_version != saved["version"]
            or not TaskSettings().canProcess(task["kind"], business_enabled=permitted(settings,task["kind"]),
                                             authorized=identity.business_admin)):
        raise HTTPException(403)
    return identity


def backend(kind):
    """只分派已核准任务，未接入的处理器关闭。"""
    if kind == "certificate-export":
        from app.tasks import certificate_export
        return certificate_export
    if kind == "notification":
        from app.tasks import notifications
        return notifications
    raise HTTPException(503, "业务处理器未开放")


def handle(db, task, identity):
    """按数据库内类型分派。"""
    return backend(task["kind"]).perform(db, task, identity)


def reconcile(task):
    """恢复前按原业务证据核对。"""
    return backend(task["kind"]).reconcile(task)
