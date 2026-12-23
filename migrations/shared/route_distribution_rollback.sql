-- 安全回退共享路线分发的表和字段约束，发现待保留数据时中止。
-- 先停用新版管理端与服务端的分发入口。保留已有快照、身份绑定和学员分配。
-- 仅在两个新增表均为空时允许回退结构。
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE zg.account, zg.learning_route_release, zg.learning_student_identity IN ACCESS EXCLUSIVE MODE;
-- 先验证新增表为空且没有空路线分配，防止删除数据或恢复约束失败。
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM zg.learning_route_release)
        OR EXISTS (SELECT 1 FROM zg.learning_student_identity) THEN
        RAISE EXCEPTION '已有发布或绑定记录，保留表并核对备份后再处理';
    END IF;
    IF EXISTS (SELECT 1 FROM zg.account WHERE route_id IS NULL) THEN
        RAISE EXCEPTION '存在未分配账号，恢复非空约束前需核对并恢复批准的分配基线';
    END IF;
END;
$$;
ALTER TABLE zg.account ALTER COLUMN route_id SET NOT NULL;
DROP TABLE zg.learning_route_release, zg.learning_student_identity;
COMMIT;
