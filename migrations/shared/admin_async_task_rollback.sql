-- 仅在单独获准的空结构内回退，拒绝删除任何任务、尝试或历史。
BEGIN;
SET LOCAL search_path=admin_tasks,pg_catalog;
SET LOCAL lock_timeout='2s';
LOCK TABLE admin_async_task,admin_async_task_attempt,admin_async_task_outbox,admin_async_task_artifact IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS(SELECT FROM admin_async_task) THEN RAISE EXCEPTION 'retain task history'; END IF;
END $$;
DROP TABLE admin_async_task_artifact,admin_async_task_attempt,admin_async_task_outbox,admin_async_task;
DROP FUNCTION stage_delivery(), transition_guard();
DROP SCHEMA admin_tasks;
COMMIT;
