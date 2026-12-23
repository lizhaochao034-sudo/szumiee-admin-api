-- 记录协会成员关系状态。训练营成员的默认状态由成员目录按参营记录推导。
BEGIN;
CREATE TABLE zg.admin_association_membership (
    account_id text PRIMARY KEY REFERENCES zg.account(account_id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('in_association', 'withdrawn', 'graduated', 'non_association')),
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT USAGE ON SCHEMA zg TO l;
GRANT SELECT, INSERT, UPDATE ON zg.admin_association_membership TO l;
COMMIT;
