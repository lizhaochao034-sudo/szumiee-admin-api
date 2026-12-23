"""仅供隔离用例使用的 Redis 实例，拒绝宿主执行。"""
from contextlib import contextmanager
import os
import secrets
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

import redis


@contextmanager
def instance(cache=False):
    """只允许第三阶段无外部网络、无原套接字的临时环境。"""
    assert socket.if_nameindex()==[(1,"lo")] and not Path("/home").exists()
    role = "cache" if cache else "queue"
    port = 58204 if cache else 58203
    password = secrets.token_hex()
    env = {f"ADMIN_REDIS_{role.upper()}_{key}":value for key,value in
           (("PORT",str(port)),("PASSWORD",password),("ENABLED","true"))}
    with tempfile.TemporaryDirectory() as root, patch.dict(os.environ,env):
        config = f"""bind 127.0.0.1
port {port}
dir {root}
save ""
appendonly {'no' if cache else 'yes'}
maxmemory 64mb
maxmemory-policy {'allkeys-lru' if cache else 'noeviction'}
user default off
user admin_{role} on >{password} {'~admin:schools:* +get +set +del +ping +eval' if cache else '~rq:* &rq:* +@all -@admin -flushall -flushdb -shutdown'}
"""
        proc = subprocess.Popen(["/runtime/redis-server","-"],stdin=subprocess.PIPE,
                                stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        proc.stdin.write(config.encode())
        proc.stdin.close()
        conn = redis.Redis(host="127.0.0.1",port=port,username="admin_"+role,password=password,
                           retry=redis.retry.Retry(redis.backoff.NoBackoff(),0))
        try:
            for _ in range(100):
                try:
                    if conn.ping():
                        break
                except redis.RedisError:
                    time.sleep(.02)
            else:
                raise RuntimeError("Redis 未就绪")
            yield conn
        finally:
            conn.close()
            proc.terminate()
            proc.wait(timeout=8)
