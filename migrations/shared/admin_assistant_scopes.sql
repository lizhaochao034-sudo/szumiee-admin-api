-- 保留助教每次分工保存的非课程范围及操作人。
CREATE TABLE IF NOT EXISTS zg.admin_assistant_scope_revision (
    term_id text NOT NULL REFERENCES zg.account_term(term_id),
    revision bigint NOT NULL CHECK (revision > 0),
    route_ids text[] NOT NULL,
    grades text[] NOT NULL,
    classroom_ids text[] NOT NULL,
    admin_id text NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (term_id, revision)
);
