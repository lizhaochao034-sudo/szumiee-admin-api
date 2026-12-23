-- 在报名版本迁移后执行。记录每批确认的操作者、依据及逐项结果。
CREATE TABLE IF NOT EXISTS zg.admin_course_confirmation (
    confirmation_id uuid PRIMARY KEY,
    auth_mode text NOT NULL,
    admin_id text NOT NULL,
    teacher_id text NOT NULL REFERENCES zg.account(account_id),
    request_key text NOT NULL,
    course_id text NOT NULL,
    version_id uuid NOT NULL,
    evidence text NOT NULL,
    fingerprint text NOT NULL,
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (auth_mode, admin_id, request_key),
    FOREIGN KEY (course_id, version_id) REFERENCES zg.admin_course_version(course_id, version_id)
);
