"""同一只读快照内的院校查询试点，未配置时走原查询。"""
from functools import lru_cache
import hashlib
import json
import os
from time import monotonic, sleep

from pydantic import ValidationError
from sqlalchemy import text

from app.core.config import RedisSettings
from app.seating import repository, schemas
from app.tasks.redis_clients import RedisClients, RedisError


@lru_cache(maxsize=1)
def _pilot():
    environment = os.getenv("ADMIN_SCHOOL_CACHE_NAMESPACE")
    if not environment:
        return None
    try:
        cfg = RedisSettings()
    except ValidationError:
        return None
    if not cfg.admin_school_cache_enabled or not cfg.admin_redis_cache_enabled:
        return None
    return environment, RedisClients(cfg)


def schools(db, admin, year):
    """只能在原有实时鉴权及可重复读事务中调用。变更提交后新快照使用新键。"""
    def load():
        return repository.camp_schools(db,year)

    pilot = _pilot()
    if not pilot:
        return load()
    env, clients = pilot
    conn = clients._cache
    if conn is None:
        return load()
    version = db.execute(text("SELECT current_database(),current_user,pg_current_snapshot()::text")).one()
    identity = [env, list(version), admin.role, admin.id, admin._login_version, year]
    key = "admin:schools:" + hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    try:
        end = monotonic()+0.25
        while True:
            raw = conn.get(key)
            if raw is not None:
                return schemas.CampSchools.model_validate_json(raw)
            if conn.set(key+":loading",b"1",nx=True,ex=5):
                break
            if monotonic()>=end:
                return load()
            sleep(0.01)
    except (RedisError, ValidationError):
        return load()
    value = load()
    try:
        conn.set(key,value.model_dump_json(),ex=30)
    except RedisError:
        pass
    return value
