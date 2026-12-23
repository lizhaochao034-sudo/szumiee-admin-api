-- 在共享账号用户名唯一迁移后，由数据库维护者执行。
-- 由维护者单独创建 member_account_import_writer 运行角色，禁止继承其他写角色。
BEGIN;
CREATE TABLE zg.admin_member_account_import (
    preview_id uuid PRIMARY KEY,
    operator text NOT NULL,
    rows jsonb,
    expires_at timestamptz NOT NULL,
    receipt jsonb,
    idempotency_key uuid,
    confirmed_at timestamptz,
    UNIQUE (operator, idempotency_key),
    CHECK (
        (confirmed_at IS NULL AND rows IS NOT NULL AND receipt IS NULL AND idempotency_key IS NULL)
        OR (confirmed_at IS NOT NULL AND rows IS NULL AND receipt IS NOT NULL AND idempotency_key IS NOT NULL)
    )
);
CREATE INDEX admin_member_account_import_expiry
    ON zg.admin_member_account_import (expires_at) WHERE confirmed_at IS NULL;
GRANT USAGE ON SCHEMA zg TO member_account_import_writer;
GRANT SELECT, INSERT (preview_id, operator, rows, expires_at),
    UPDATE (rows, receipt, idempotency_key, confirmed_at), DELETE
    ON zg.admin_member_account_import TO member_account_import_writer;
GRANT SELECT (username, personal), INSERT (account_id, login, personal, settings)
    ON zg.account TO member_account_import_writer;
GRANT SELECT (username), INSERT (account_id, username, name, password_hash, roles)
    ON zg.service_account TO member_account_import_writer;
GRANT SELECT (term_id, account_id, kind, department_at_start, started_at, ended_at),
    INSERT (term_id, account_id, kind, started_at, legacy_start_unknown)
    ON zg.account_term TO member_account_import_writer;
GRANT INSERT (service_account_id, student_id) ON zg.learning_student_identity TO member_account_import_writer;
-- zg.fill_account_collections 以执行 INSERT 的调用方权限读取聚合来源。
GRANT SELECT (teaching_assignment_id, term_id, course_id, account_id, kind, started_at, ended_at)
    ON zg.teaching_assignment TO member_account_import_writer;
GRANT SELECT (teaching_assignment_id, student_account_id) ON zg.teaching_member TO member_account_import_writer;
GRANT SELECT (term_id, category, member_account_id) ON zg.head_member TO member_account_import_writer;
GRANT SELECT (course_id, chapter_id) ON zg.chapter TO member_account_import_writer;
GRANT SELECT (account_id, course_id, chapter_id, all_done, required, optional, classified)
    ON zg.account_chapter_state TO member_account_import_writer;
GRANT SELECT (submission_id, assignment_id) ON zg.submission TO member_account_import_writer;
GRANT SELECT (account_id, course_id, completed, submission_id, started_at, finished_at)
    ON zg.enrollment_data TO member_account_import_writer;
GRANT SELECT (certification_id, student_id, level, status, admin_at, admin_name, cert_url)
    ON zg.certification TO member_account_import_writer;
GRANT SELECT (badge_award_id, owner_id) ON zg.badge_award TO member_account_import_writer;
GRANT SELECT (account_id, message_id, is_read, is_deleted) ON zg.received_message TO member_account_import_writer;
COMMIT;
