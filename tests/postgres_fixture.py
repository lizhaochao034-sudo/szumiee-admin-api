"""在只监听独占 Unix socket 的临时 PostgreSQL 集群中运行回归场景。

提供认证迁移入口。导入时将项目根目录加入模块搜索路径，以支持独立运行场景脚本。
"""

from contextlib import contextmanager
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
from urllib.parse import urlencode

import psycopg

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = b"http://127.0.0.1:5173"
OWNER = "regression_owner"
PORT = 5432

# 保留各场景作为脚本独立运行的能力。
sys.path.insert(0, str(ROOT))


def run_isolated(
    scenario, *, learning_user="course_writer", task_write=False, route_write=False, include_outage=False
):
    """启动临时 PostgreSQL 集群并调用回归场景。

    场景运行期间临时替换进程环境，完成后关闭数据库连接、停止集群并清理临时目录。

    Args:
        scenario: 接受自动提交数据库连接的回归回调，返回值不使用。
        learning_user: 共享学习数据库连接使用的角色名。
        task_write: 是否启用任务写入。
        route_write: 是否启用路线写入。
        include_outage: 另传一个只会停止和恢复本次临时实例的上下文管理器工厂。

    Raises:
        SystemExit: Python 启用了优化模式或缺少 PostgreSQL 工具。
        subprocess.CalledProcessError: 初始化、启动或停止集群的命令失败。
    """
    if not __debug__:
        raise SystemExit("回归断言需要关闭 Python 的优化模式。")
    pg = Path(os.environ.get("PG_BIN", "/usr/lib/postgresql/18/bin")).resolve()
    if not all((pg / binary).is_file() for binary in ("initdb", "pg_ctl")):
        raise SystemExit("请用 PG_BIN 指定包含 initdb 和 pg_ctl 的 PostgreSQL bin 目录。")

    # libpq 的 PGHOSTADDR、PGSERVICE 等不能覆盖临时集群的连接配置。
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PG")}
    with tempfile.TemporaryDirectory(prefix="zg-regression-", dir="/tmp") as sock:
        data = Path(sock) / "db"
        log = Path(sock) / "postgres.log"
        query = urlencode({"host": sock, "port": PORT})
        owner_url = f"postgresql://{OWNER}@/postgres?{query}"
        env.update(
            AUTH_MODE="local", AUTH_ORIGINS=ORIGIN.decode(), COOKIE_SECURE="false", JWT_SECRET="x" * 40,
            DATABASE_URL=owner_url, MIGRATION_DATABASE_URL=owner_url, SHARED_AUTH_DATABASE_URL=owner_url,
            LEARNING_DATABASE_URL=f"postgresql://{learning_user}@/postgres?{query}",
            LEARNING_COURSE_CREATOR_MAP="{}", LEARNING_ROUTE_WRITE_ENABLED=str(route_write).lower(),
            LEARNING_TASK_WRITE_ENABLED=str(task_write).lower(), LEARNING_ASSIGNMENT_WRITE_ENABLED="false",
        )
        subprocess.run([pg / "initdb", "-D", data, "-U", OWNER, "-A", "trust", "--encoding=UTF8"],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        ctl = [pg / "pg_ctl", "-D", data]
        running = False

        def start():
            nonlocal running
            try:
                subprocess.run(
                    [*ctl, "-l", log, "-o", f"-h '' -p {PORT} -k {sock}", "-w", "start"],
                    env=env,
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
            except subprocess.CalledProcessError:
                if log.exists():
                    print(log.read_text(errors="replace"), file=sys.stderr)
                raise
            running = True

        def stop():
            nonlocal running
            subprocess.run([*ctl, "-m", "fast", "-w", "stop"], env=env, check=True, stdout=subprocess.DEVNULL)
            running = False

        @contextmanager
        def outage():
            stop()
            try:
                yield
            finally:
                start()

        start()
        try:
            with patch.dict(os.environ, env, clear=True), psycopg.connect(
                host=sock, port=PORT, dbname="postgres", user=OWNER, autocommit=True
            ) as db:
                if include_outage:
                    scenario(db, outage)
                else:
                    scenario(db)
        finally:
            if running:
                stop()


def migrate_auth():
    """在项目根目录启动 Alembic，将当前配置指向的认证库迁移至最新版本。"""
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=ROOT, check=True)
