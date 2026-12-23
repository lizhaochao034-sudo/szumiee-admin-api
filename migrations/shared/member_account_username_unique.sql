-- 共享登录在去除输入首尾空白后按精确用户名匹配。
-- 只报告历史重复组数，不输出登录名、不修改或合并既有账号。
-- 如发现重复，由账号所有方核对账号和关联关系，并完成处置后重新执行。
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE zg.service_account IN ACCESS EXCLUSIVE MODE;

DO $migration$
DECLARE
    conflicts bigint;
BEGIN
    SELECT count(*) INTO conflicts FROM (
        SELECT username FROM zg.service_account
        WHERE username IS NOT NULL
        GROUP BY username HAVING count(*) > 1
    ) AS duplicates;
    IF conflicts > 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = '23505',
            MESSAGE = format('共享登录名存在 %s 组历史重复，请人工核对关联后重新迁移。', conflicts);
    END IF;
END
$migration$;

ALTER TABLE zg.service_account ADD CONSTRAINT service_account_username_key UNIQUE (username);
COMMIT;
