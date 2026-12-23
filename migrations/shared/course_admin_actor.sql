-- Register the authenticated administrator and reference that identity from new courses.
BEGIN;

CREATE TABLE IF NOT EXISTS zg.admin_actor (
    admin_actor_id text PRIMARY KEY,
    auth_mode text NOT NULL CHECK (auth_mode IN ('local', 'shared')),
    source_admin_id text NOT NULL,
    display_name text NOT NULL,
    first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (auth_mode, source_admin_id)
);

COMMENT ON TABLE zg.admin_actor IS
    '管理员操作者身份登记。来源 ID 保留原认证模式标识，避免跨数据库外键。';

ALTER TABLE zg.course
    ALTER COLUMN created_by DROP NOT NULL;

ALTER TABLE zg.course
    ADD COLUMN IF NOT EXISTS created_by_admin_actor_id text;

COMMENT ON COLUMN zg.course.created_by_admin_actor_id IS
    '实际创建该课程的后台管理员，引用 zg.admin_actor。历史课程为空。';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'zg.course'::regclass
          AND conname = 'course_created_by_admin_actor_fkey'
    ) THEN
        ALTER TABLE zg.course
            ADD CONSTRAINT course_created_by_admin_actor_fkey
            FOREIGN KEY (created_by_admin_actor_id)
            REFERENCES zg.admin_actor (admin_actor_id);
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS course_created_by_admin_actor_idx
    ON zg.course (created_by_admin_actor_id)
    WHERE created_by_admin_actor_id IS NOT NULL;

COMMIT;
