-- A47-A49 后台扩展草稿。与培养端基线表分开审核，关闭写入开关后再回滚。
BEGIN;
CREATE TABLE zg.admin_notification_meta (
    message_id text PRIMARY KEY REFERENCES zg.message(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('notification', 'ta_message', 'ta_task')),
    deadline_at bigint,
    unreachable_count integer NOT NULL CHECK (unreachable_count >= 0),
    CHECK ((kind = 'ta_task') = (deadline_at IS NOT NULL)),
    CHECK (deadline_at >= 0)
);
CREATE TABLE zg.admin_notification_request (
    operator_id text NOT NULL REFERENCES zg.admin_account(admin_account_id),
    request_key text NOT NULL,
    fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
    result jsonb CHECK (jsonb_typeof(result) = 'object'),
    PRIMARY KEY (operator_id, request_key)
);
CREATE INDEX IF NOT EXISTS received_message_message_admin_idx ON zg.received_message (message_id);
COMMIT;
-- 培养端原子写入基线为 zg.message + zg.received_message。
-- 独立历史扩展为类型/助教任务截止/不可达计数/幂等响应。
-- 助教任务完成、培养端截止展示与 composite 读写兼容需后续确认。
