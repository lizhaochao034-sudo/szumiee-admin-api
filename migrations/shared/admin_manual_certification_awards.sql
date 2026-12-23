-- 独立人工授级流水，证书及档案与以下记录在同一事务中提交。
-- 由部署方为专用写角色分配最小权限。迁移不修改旧认证与档案。
BEGIN;
CREATE TABLE zg.admin_manual_certification_award (
    certificate_id text PRIMARY KEY REFERENCES zg.certification (certification_id),
    account_id text NOT NULL REFERENCES zg.account (account_id),
    level text NOT NULL CHECK (level = '卓越'),
    evidence text NOT NULL CHECK (char_length(btrim(evidence)) BETWEEN 1 AND 1000),
    operator_id text NOT NULL REFERENCES zg.admin_account (admin_account_id),
    operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
    idempotency_key uuid NOT NULL,
    awarded_at_ms bigint NOT NULL CHECK (awarded_at_ms >= 0),
    UNIQUE (operator_id, idempotency_key),
    UNIQUE (account_id, level)
);
COMMIT;
