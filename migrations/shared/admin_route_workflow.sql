-- 路线归档原因与人工错配反馈。
BEGIN;
CREATE TABLE IF NOT EXISTS zg.admin_route_archive (
    route_id text PRIMARY KEY REFERENCES zg.route(route_id),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    operator_account_id text NOT NULL REFERENCES zg.account(account_id),
    archived_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS zg.admin_route_match_feedback (
    feedback_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    route_id text NOT NULL REFERENCES zg.route(route_id),
    student_id text NOT NULL REFERENCES zg.account(account_id),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    operator_account_id text NOT NULL REFERENCES zg.account(account_id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMIT;
