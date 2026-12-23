-- 图 3-3 课程可用性提案。原 course.status 及草稿更新时间保持原值。
-- 部署时为管理端学习读角色、路线写角色及课程版本写角色授权 SELECT 新列，
-- 并仅为课程版本写角色授权 UPDATE 两个新列。请先验证共享触发器与读写连接指向同一库。
BEGIN;

ALTER TABLE zg.course
    ADD COLUMN IF NOT EXISTS admin_availability_disabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS admin_availability_changed_at timestamptz;

COMMIT;
