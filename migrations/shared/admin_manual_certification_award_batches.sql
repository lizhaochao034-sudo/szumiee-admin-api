-- 批次和逐证书审计与认证记录、人员档案在同一个事务内提交。
BEGIN;
CREATE TABLE zg.admin_manual_certification_award_batch (
    operator_id text NOT NULL REFERENCES zg.admin_account (admin_account_id),
    idempotency_key uuid NOT NULL,
    level text NOT NULL CHECK (level IN ('初阶', '中阶', '高阶', '卓越')),
    evidence text NOT NULL CHECK (char_length(btrim(evidence)) BETWEEN 1 AND 1000),
    operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
    awarded_at_ms bigint NOT NULL CHECK (awarded_at_ms >= 0),
    PRIMARY KEY (operator_id, idempotency_key)
);
CREATE TABLE zg.admin_manual_certification_award_batch_item (
    certificate_id text PRIMARY KEY REFERENCES zg.certification (certification_id),
    account_id text NOT NULL REFERENCES zg.account (account_id),
    operator_id text NOT NULL,
    idempotency_key uuid NOT NULL,
    position integer NOT NULL CHECK (position BETWEEN 0 AND 49),
    FOREIGN KEY (operator_id, idempotency_key)
        REFERENCES zg.admin_manual_certification_award_batch (operator_id, idempotency_key),
    UNIQUE (operator_id, idempotency_key, position),
    UNIQUE (operator_id, idempotency_key, account_id)
);
COMMIT;
