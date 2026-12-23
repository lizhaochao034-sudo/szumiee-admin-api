"""隔离运维入口。需显式配置独立角色及各项功能开关。"""
import argparse
import json
import time

from redis import Redis
from redis.backoff import NoBackoff
from redis.retry import Retry
from rq import Worker

from app.tasks.authorization import reconcile
from app.tasks.certificate_export import cleanup
from app.tasks.store import TaskSettings, backlog
from app.tasks.workers import QUEUES, queue, dispatch, recover, runWorker


def main():
    """每次仅运行一个前台角色，由独立监管进程控制生命周期。"""
    args = argparse.ArgumentParser()
    args.add_argument("mode", choices=["status","dispatch","recover","cleanup","worker","loop"])
    args.add_argument("--queue", choices=[*QUEUES.values(),"maintenance"])
    args.add_argument("--burst", action="store_true")
    opt = args.parse_args()
    cfg = TaskSettings()
    if not cfg.admin_async_task_enabled:
        raise SystemExit("任务未开放")
    if opt.mode == "cleanup":
        print(cleanup())
        return
    if not (cfg.admin_redis_queue_enabled and cfg.admin_redis_queue_port and cfg.admin_redis_queue_password):
        raise SystemExit("队列未配置")
    if (cfg.admin_redis_queue_port == cfg.admin_redis_cache_port or
            cfg.admin_redis_queue_password == cfg.admin_redis_cache_password):
        raise SystemExit("队列配置不独立")
    with Redis(host="127.0.0.1",port=cfg.admin_redis_queue_port,username="admin_queue",
               password=cfg.admin_redis_queue_password.get_secret_value(),
               socket_connect_timeout=cfg.admin_redis_connect_timeout,
               socket_timeout=420 if opt.mode=="worker" else cfg.admin_redis_read_timeout,
               max_connections=cfg.admin_redis_pool_limit,retry=Retry(NoBackoff(),0)) as conn:
        if opt.mode=="worker":
            if not opt.queue:
                args.error("需要 --queue")
            runWorker(conn,opt.queue,opt.burst)
        elif opt.mode=="status":
            print(json.dumps(dict(tasks=backlog(),queues={n:queue(conn,n).count for n in
                [*QUEUES.values(),"maintenance"]},heartbeats=[str(w.last_heartbeat) for w in
                Worker.all(connection=conn)])))
        elif opt.mode=="recover":
            if not cfg.maintenanceEnabled("recovery"):
                raise SystemExit("恢复未开放")
            print(recover(reconcile))
        else:
            tick = 0
            while True:
                dispatch(conn)
                if opt.mode=="dispatch":
                    return
                if tick%40==0 and cfg.maintenanceEnabled("recovery"):
                    recover(reconcile)
                if tick%240==0 and cfg.maintenanceEnabled("cleanup"):
                    cleanup()
                tick += 1
                time.sleep(.25)


if __name__=="__main__":
    main()
