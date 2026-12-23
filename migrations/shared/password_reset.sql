-- 由共享库维护者在身份绑定迁移之后运行，预建 password_reset_writer 角色。
BEGIN;
ALTER TABLE zg.admin_account
    ADD COLUMN password_reset_expires_at timestamptz,
    ADD COLUMN password_reset_attempts integer NOT NULL DEFAULT 0 CHECK (password_reset_attempts BETWEEN 0 AND 5);
ALTER TABLE zg.service_account
    ADD COLUMN password_reset_expires_at timestamptz,
    ADD COLUMN password_reset_attempts integer NOT NULL DEFAULT 0 CHECK (password_reset_attempts BETWEEN 0 AND 5);
CREATE TABLE zg.password_reset_audit (
    actor_admin_id text NOT NULL,
    target_id text NOT NULL,
    target_platform text NOT NULL CHECK (target_platform IN ('admin', 'service')),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT USAGE ON SCHEMA zg TO password_reset_writer;
GRANT SELECT (admin_account_id, role, password_hash, password_reset_expires_at, password_reset_attempts),
    UPDATE (password_hash, password_reset_expires_at, password_reset_attempts)
    ON zg.admin_account TO password_reset_writer;
GRANT SELECT (account_id, password_reset_expires_at),
    UPDATE (password_hash, session_id, password_reset_expires_at, password_reset_attempts)
    ON zg.service_account TO password_reset_writer;
GRANT SELECT (student_id, service_account_id) ON zg.learning_student_identity TO password_reset_writer;
GRANT INSERT (actor_admin_id, target_id, target_platform) ON zg.password_reset_audit TO password_reset_writer;
COMMIT;
