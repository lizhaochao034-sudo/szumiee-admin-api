-- 为共享学习路线增加学员身份绑定与发布快照，支持管理员分发和发布。
-- ALTER TABLE 需目标表所有者权限；由对象 owner 或可继承、切换至相应 owner 的迁移角色执行。
-- 数据库或 schema owner 身份、GRANT ALL 本身均不足以修改他人表；另需建表和外键引用权限。
BEGIN;
SET LOCAL lock_timeout = '3s';

-- 保留已有路线外键和分配值，允许学员取消分配。
ALTER TABLE zg.account ALTER COLUMN route_id DROP NOT NULL;

-- 将共享账号绑定为学员身份，供名单读取与候选搜索使用。
CREATE TABLE IF NOT EXISTS zg.learning_student_identity (
    service_account_id uuid PRIMARY KEY,
    student_id text NOT NULL UNIQUE REFERENCES zg.account(account_id) ON DELETE CASCADE
);

-- 每条路线保留一份已发布快照，供读取已确认的发布内容。
CREATE TABLE IF NOT EXISTS zg.learning_route_release (
    route_id text PRIMARY KEY REFERENCES zg.route(route_id) ON DELETE CASCADE,
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    published_updated_at timestamptz NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 按部署角色单独授予表权限。身份绑定只由获授权的运维角色写入。
COMMIT;
