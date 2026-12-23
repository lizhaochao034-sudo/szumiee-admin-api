-- 单个认证申请最多有一次后台终审。该记录同时提供历史快照和重试回执。
BEGIN;
CREATE TABLE IF NOT EXISTS zg.admin_certification_audit (
    certification_id text PRIMARY KEY REFERENCES zg.certification(certification_id),
    action text NOT NULL CHECK (action IN ('return', 'approve', 'reject')),
    operator_admin_id text NOT NULL,
    operator_name text NOT NULL,
    from_status text NOT NULL CHECK (from_status = 'minister_approved'),
    to_status text NOT NULL CHECK (to_status IN ('processing', 'rejected')),
    reviewed_at_ms bigint NOT NULL CHECK (reviewed_at_ms >= 0),
    reason text CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    supplement_items jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(supplement_items) = 'array' AND jsonb_array_length(supplement_items) <= 20),
    CHECK ((action = 'approve' AND to_status = 'processing')
        OR (action IN ('return', 'reject') AND to_status = 'rejected' AND reason IS NOT NULL)),
    CHECK (action = 'return' OR supplement_items = '[]'::jsonb)
);
-- 培养端只读取退回补充项。本人范围由培养 API 使用当前会话校验。
CREATE OR REPLACE VIEW zg.service_certification_return AS
    SELECT certification_id, supplement_items
    FROM zg.admin_certification_audit
    WHERE action = 'return' AND to_status = 'rejected';
COMMIT;
