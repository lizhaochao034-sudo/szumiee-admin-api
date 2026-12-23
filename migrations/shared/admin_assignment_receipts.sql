-- 单份作业收讫审计。仅保存教师凭据，保留原提交和报名状态。
CREATE TABLE IF NOT EXISTS zg.admin_assignment_receipt (
    receipt_id uuid PRIMARY KEY,
    auth_mode text NOT NULL,
    admin_id text NOT NULL,
    teacher_id text NOT NULL REFERENCES zg.account(account_id),
    student_id text NOT NULL,
    course_id text NOT NULL,
    assignment_id text NOT NULL,
    submission_id text NOT NULL,
    submission_revision text NOT NULL CHECK (submission_revision ~ '^[0-9a-f]{64}$'),
    evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 2000),
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (submission_id, submission_revision, teacher_id),
    FOREIGN KEY (submission_id, student_id, course_id)
        REFERENCES zg.submission(submission_id, student_account_id, course_id),
    FOREIGN KEY (submission_id, assignment_id)
        REFERENCES zg.submission(submission_id, assignment_id)
);
