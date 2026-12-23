-- 仅用于业务库，事务内安装。专属命名空间若已存在则拒绝覆盖。
BEGIN;
CREATE SCHEMA admin_tasks;
REVOKE ALL ON SCHEMA admin_tasks FROM PUBLIC;
SET LOCAL search_path = admin_tasks, pg_catalog;
CREATE TABLE admin_async_task (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK (kind IN ('certificate-export','notification')),
 actor text NOT NULL, source text NOT NULL CHECK(source='shared'),
 scope jsonb NOT NULL, idem text NOT NULL CHECK(length(idem) BETWEEN 1 AND 128),
 digest text NOT NULL, payload jsonb NOT NULL, deadline timestamptz,
 status text NOT NULL DEFAULT 'submitted' CHECK(status IN
 ('submitted','queued','running','retry_wait','success','partial','failed','review','cancelled')),
 created timestamptz NOT NULL DEFAULT clock_timestamp(), started timestamptz,
 finished timestamptz, heartbeat timestamptz,
 attempts int NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
 successes int NOT NULL DEFAULT 0 CHECK(successes>=0), failures int NOT NULL DEFAULT 0 CHECK(failures>=0),
 reason text CHECK(reason ~ '^[a-z_]{1,64}$'), receipt jsonb, retryable boolean NOT NULL DEFAULT false,
 UNIQUE(source,actor,kind,idem), CHECK(status!='partial' OR kind='notification')
);
CREATE INDEX owner_tasks ON admin_async_task(actor,created DESC);
CREATE INDEX active_tasks ON admin_async_task(status,heartbeat);
CREATE TABLE admin_async_task_attempt (
 task_id uuid REFERENCES admin_async_task, seq int CHECK(seq BETWEEN 1 AND 4),
 started timestamptz NOT NULL DEFAULT clock_timestamp(), finished timestamptz,
 status text NOT NULL DEFAULT 'running', reason text, PRIMARY KEY(task_id,seq)
);
CREATE TABLE admin_async_task_outbox (
 task_id uuid PRIMARY KEY REFERENCES admin_async_task,
 due timestamptz NOT NULL DEFAULT clock_timestamp(), generation int NOT NULL DEFAULT 0,
 delivered timestamptz, last_error text
);
CREATE INDEX due_tasks ON admin_async_task_outbox(due);
CREATE TABLE admin_async_task_artifact (
 task_id uuid PRIMARY KEY REFERENCES admin_async_task, ref text UNIQUE NOT NULL,
 sha text NOT NULL, expires timestamptz NOT NULL, removed timestamptz
);
CREATE INDEX expired_artifacts ON admin_async_task_artifact(expires) WHERE removed IS NULL;
CREATE FUNCTION transition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.status<>'submitted' OR NEW.attempts<>0 THEN RAISE EXCEPTION 'invalid initial state'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.status=OLD.status THEN RETURN NEW; END IF;
 IF (OLD.status IN ('submitted','retry_wait') AND NEW.status='queued')
 OR (OLD.status IN ('submitted','queued') AND NEW.status='cancelled' AND OLD.attempts=0)
 OR (OLD.status='queued' AND NEW.status='running' AND NEW.attempts=OLD.attempts+1)
 OR (OLD.status='running' AND NEW.status IN ('success','partial','failed','review'))
 OR (OLD.status IN ('running','failed') AND NEW.status='retry_wait'
     AND OLD.attempts<4 AND OLD.receipt IS NULL AND (OLD.status='running' OR OLD.retryable))
 OR (OLD.status='review' AND NEW.status IN ('success','partial','failed')) THEN RETURN NEW;
 END IF;
 RAISE EXCEPTION 'invalid task transition';
END $$;
CREATE TRIGGER task_guard BEFORE INSERT OR UPDATE ON admin_async_task
FOR EACH ROW EXECUTE FUNCTION transition_guard();
CREATE FUNCTION stage_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO admin_tasks.admin_async_task_outbox(task_id) VALUES(NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER stage AFTER INSERT ON admin_async_task FOR EACH ROW EXECUTE FUNCTION stage_delivery();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admin_tasks FROM PUBLIC;
-- 仅对已由运维显式创建的本库专用角色授权，不创建登录身份。
DO $$
BEGIN
 IF to_regrole('zg_async_api') IS NOT NULL THEN
   GRANT USAGE ON SCHEMA admin_tasks TO zg_async_api;
   GRANT SELECT, INSERT ON admin_async_task TO zg_async_api;
   GRANT UPDATE(status,finished,retryable,reason) ON admin_async_task TO zg_async_api;
   GRANT INSERT, SELECT, UPDATE(due,delivered,generation) ON admin_async_task_outbox TO zg_async_api;
   GRANT SELECT ON admin_async_task_artifact TO zg_async_api;
 END IF;
 IF to_regrole('zg_async_worker') IS NOT NULL THEN
   GRANT USAGE ON SCHEMA admin_tasks TO zg_async_worker;
   GRANT SELECT, UPDATE ON admin_async_task,admin_async_task_outbox TO zg_async_worker;
   GRANT SELECT, INSERT, UPDATE ON admin_async_task_attempt,admin_async_task_artifact TO zg_async_worker;
 END IF;
END $$;
COMMIT;
