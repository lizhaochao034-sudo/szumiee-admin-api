-- A50-A54 后台扩展草稿。与培养端基线表分开审核，关闭写入开关后再回滚。
BEGIN;
CREATE TABLE zg.admin_badge_meta (
    badge_id text PRIMARY KEY REFERENCES zg.badge(badge_id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('active', 'disabled')),
    version bigint NOT NULL CHECK (version > 0)
);
CREATE TABLE zg.admin_badge_award_meta (
    badge_award_id text PRIMARY KEY REFERENCES zg.badge_award(badge_award_id) ON DELETE CASCADE,
    reason text NOT NULL CHECK (length(btrim(reason)) > 0)
);
CREATE TABLE zg.admin_badge_award_request (
    operator_id text NOT NULL REFERENCES zg.admin_account(admin_account_id),
    request_key text NOT NULL,
    fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
    result jsonb CHECK (jsonb_typeof(result) = 'object'),
    PRIMARY KEY (operator_id, request_key)
);
CREATE INDEX IF NOT EXISTS badge_award_owner_history_admin_idx ON zg.badge_award (owner_id, awarded_at DESC);
COMMIT;
-- 培养端原子写入基线为 zg.badge_award 与 zg.account.achievements.badge_ids。
-- 账号索引保存 badge_award_id，部署前用共享账号 composite 定义核对字段类型。
-- 独立历史扩展为徽章状态/版本、颁发依据和幂等响应。
