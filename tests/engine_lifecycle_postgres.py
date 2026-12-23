"""在独立 PostgreSQL 校验跨角色连接复用、并发初始化和关闭释放。"""

from concurrent.futures import ThreadPoolExecutor
import os
from unittest import TestCase

from postgres_fixture import run_isolated
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError

from app.core.database import dispose_engines, pooled_engine


def scenario(owner):
    """交替访问两个测试角色，确认引擎不因角色切换而被替换。"""
    owner.execute("CREATE ROLE course_writer LOGIN")
    first = os.environ["DATABASE_URL"]
    second = os.environ["LEARNING_DATABASE_URL"]
    with ThreadPoolExecutor(max_workers=8) as workers:
        engines = list(workers.map(pooled_engine, [first, second] * 20))
    assert len(set(engines)) == 2
    for url, expected in [(first, 'regression_owner'), (second, 'course_writer')]:
        with pooled_engine(url).connect() as db:
            assert db.scalar(text("SELECT current_user")) == expected
    assert pooled_engine(first) is engines[0]
    old_pools = [e.pool for e in engines[:2]]
    # 语句异常回滚后，连接可复用；显式失效后，下一次借用使用新连接。
    with TestCase().assertRaises(DBAPIError), engines[0].begin() as db:
        db.execute(text("SELECT 1 / 0"))
    with engines[0].begin() as db:
        assert db.scalar(text("SELECT 42")) == 42
    with engines[0].connect() as db:
        db.invalidate()
    with engines[0].connect() as db:
        assert db.scalar(text("SELECT 42")) == 42

    disposed = []

    def fail_shutdown(engine):
        disposed.append(engine)
        if len(disposed) == 1:
            raise RuntimeError("单池关闭通知异常")

    # 任意一个池的关闭通知失败，不应使其余角色的池失去释放机会。
    for engine in set(engines):
        event.listen(engine, "engine_disposed", fail_shutdown)
    with TestCase().assertRaisesRegex(RuntimeError, "单池关闭通知异常"):
        dispose_engines()
    assert set(disposed) == set(engines)
    assert all(pool.checkedin() == 0 for pool in old_pools)
    assert pooled_engine(second) is not engines[1]
    dispose_engines()
    print("连接复用与关闭释放回归通过")


if __name__ == "__main__":
    run_isolated(scenario)
