BEGIN;
CREATE TABLE zg.admin_assistant_revocation (
    term_id text PRIMARY KEY REFERENCES zg.account_term(term_id),
    admin_id text NOT NULL,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
    revoked_at timestamptz NOT NULL
);
COMMIT;
