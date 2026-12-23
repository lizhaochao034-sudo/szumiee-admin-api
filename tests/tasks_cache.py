"""原院校查询与快照隔离缓存的对照。"""
from concurrent.futures import ThreadPoolExecutor
import os
from time import perf_counter
from unittest.mock import patch

from app.seating import school_cache as cache
from postgres_fixture import run_isolated
from shared_course_create import request
from tasks_permissions import setup
from tasks_fixture import instance


def seed(db):
    """构造临时院校和分年度数据。"""
    db.execute("""CREATE TABLE zg.account(account_id text PRIMARY KEY, username text, name text,
        personal jsonb,camp_periods int[]);
        CREATE VIEW zg.member_identity AS SELECT account_id,personal->>'school' AS school FROM zg.account;
        INSERT INTO zg.account SELECT i::text,'u'||i,'member',jsonb_build_object('school','s'||(i%20)),
        ARRAY[CASE WHEN i<=1000 THEN 2026 ELSE 2025 END] FROM generate_series(1,5000) i""")


def scenario(db):
    """验证版本失效、回滚、角色隔离、并发和断连。"""
    with instance(True) as redis:
        app,login=setup(db)
        seed(db)
        db.execute("UPDATE zg.admin_account SET role='super_admin' WHERE account='two'")
        cookie,other=login("one"),login("two")
        def get(year=2026,who=cookie,status=200):
            return request(app,"GET",f"/api/auth/seating/camps/{year}/schools",status,cookie=who)[0]

        with patch.object(cache.repository,"camp_schools",wraps=cache.repository.camp_schools) as load:
            def measure():
                before=load.call_count
                start=perf_counter()
                for _ in range(25):
                    assert get()==baseline
                return round(1000*(perf_counter()-start)/25,3),load.call_count-before
            baseline=get()
            print("off mean_ms, business queries",measure())
            os.environ.update(ADMIN_SCHOOL_CACHE_NAMESPACE="isolated",ADMIN_SCHOOL_CACHE_ENABLED="true")
            cache._pilot.cache_clear()
            assert get()==baseline
            on=measure()
            print("warm mean_ms, business queries",on)
            assert on[1]==0
            n=load.call_count
            assert get(2025)==get(who=other)==baseline
            assert load.call_count==n+2
            update="UPDATE zg.account SET personal=jsonb_build_object('school','new') WHERE account_id='1'"
            db.execute("BEGIN")
            db.execute(update)
            assert get()==baseline
            db.execute("ROLLBACK")
            assert get()==baseline
            db.execute(update)
            n=load.call_count
            with ThreadPoolExecutor(8) as pool:
                results=list(pool.map(lambda _:get(),range(16)))
            assert all("new" in r["schools"] for r in results)
            assert load.call_count-n==1,load.call_count-n
            client=cache._pilot()[1]._cache
            assert client is not None
            with patch.object(client,"get",side_effect=cache.RedisError()):
                assert get()==results[0]
            original=client.set
            def ttl(*args,**kwargs):
                if kwargs.get("ex")==30:
                    kwargs["ex"]=1
                return original(*args,**kwargs)
            import time
            with patch.object(client,"set",side_effect=ttl):
                get(2024)
                time.sleep(1.1)
                n=load.call_count
                get(2024)
                assert load.call_count==n+1
            from threading import Event
            entered, release = Event(), Event()
            def delayed(key, value, **kw):
                if kw.get("ex")==30 and not entered.is_set():
                    entered.set()
                    assert release.wait(5)
                return original(key,value,**kw)
            db.execute(update.replace("'new'", "'old_generation'"))
            with patch.object(client,"set",side_effect=delayed), ThreadPoolExecutor(1) as pool:
                old = pool.submit(get)
                assert entered.wait(5)
                db.execute(update)
                assert "new" in get()["schools"]
                release.set()
                assert "old_generation" in old.result()["schools"]
                assert "new" in get()["schools"]
            print("PASS late old snapshot cannot replace committed value")
            db.execute("UPDATE zg.admin_account SET disabled_at=now() WHERE account='one'")
            get(status=401)
            print("PASS cold, hit, version, rollback, year, role, disabled, failure, expiry, concurrent 16->1")


if __name__=="__main__":
    run_isolated(scenario)
