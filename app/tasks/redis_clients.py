"""仅供候选任务与缓存调用的独立 Redis 连接。"""

from collections.abc import Callable
from typing import Literal

try:
    from redis import Redis
    from redis.backoff import NoBackoff
    from redis.exceptions import RedisError
    from redis.retry import Retry
except ModuleNotFoundError as error:
    if error.name != "redis":
        raise
    # 正式源码合入与独立依赖部署可分开进行。缺少可选客户端时关闭新增能力。
    Redis = None

    class RedisError(Exception):
        """无客户端时不会执行网络操作。"""

from app.core.config import RedisSettings


class QueueUnavailable(RuntimeError):
    """接单关闭或连接不可用时，不得返回已受理。"""


class RedisClients:
    """每个进程创建一份。客户端惰性连接，退出进程前调用 close。"""

    def __init__(self, settings: RedisSettings):
        self._settings = settings.model_copy(deep=True)
        self._queue = self._client("queue")
        self._cache = self._client("cache")

    def _client(self, role: Literal["queue", "cache"]) -> Redis | None:
        cfg = self._settings
        if role == "queue":
            enabled = cfg.admin_redis_queue_enabled
            port = cfg.admin_redis_queue_port
            password = cfg.admin_redis_queue_password
        else:
            enabled = cfg.admin_redis_cache_enabled
            port = cfg.admin_redis_cache_port
            password = cfg.admin_redis_cache_password
        if Redis is None or not enabled or port is None or not password or not password.get_secret_value().strip():
            return None
        if cfg.admin_redis_queue_port == cfg.admin_redis_cache_port:
            return None
        if cfg.admin_redis_queue_password == cfg.admin_redis_cache_password:
            return None
        return Redis(
            host="127.0.0.1",
            port=port,
            username=f"admin_{role}",
            password=password.get_secret_value(),
            max_connections=cfg.admin_redis_pool_limit,
            socket_connect_timeout=cfg.admin_redis_connect_timeout,
            socket_timeout=cfg.admin_redis_read_timeout,
            retry=Retry(NoBackoff(), 0),
            decode_responses=False,
        )

    def ready(self, role: Literal["queue", "cache"]) -> bool:
        """仅探测指定实例，不把 Redis 纳入原同步健康检查。"""
        client = {"queue": self._queue, "cache": self._cache}.get(role)
        if client is not None:
            try:
                return bool(client.ping())
            except RedisError:
                pass
        return False

    def requireAdmission(self, kind: str, *, business_enabled: bool, authorized: bool) -> None:
        """上层完成业务与权限校验后才能探测接单条件，不执行任务提交。"""
        cfg = self._settings
        if not cfg.canProcess(kind, business_enabled=business_enabled, authorized=authorized):
            raise QueueUnavailable("任务类型或权限不允许")
        if not cfg.admin_async_admission_enabled or self._queue is None:
            raise QueueUnavailable("暂不接收新任务")
        try:
            writable = self._queue.set("rq:health:admission", b"1", ex=10)
        except RedisError:
            writable = False
        if not writable:
            raise QueueUnavailable("暂不接收新任务")

    def readOrLoad(self, key: str, load: Callable[[], bytes]) -> bytes:
        """供鉴权后的调用方使用，缓存未命中或不可用时只回源一次。"""
        if self._cache is not None and self._settings.admin_school_cache_enabled:
            try:
                value = self._cache.get(f"admin:schools:{key}")
            except RedisError:
                value = None
            if value is not None:
                return value
        return load()

    def close(self) -> None:
        """断开独立连接池并停止本对象继续访问 Redis。"""
        for client in (self._queue, self._cache):
            if client is not None:
                client.close()
        self._queue = self._cache = None
