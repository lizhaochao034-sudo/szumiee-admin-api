-- 管理员路线草稿采用的独立课程版本。历史引用保留为空。
BEGIN;

ALTER TABLE zg.route_course
    ADD COLUMN IF NOT EXISTS course_version_id uuid REFERENCES zg.admin_course_version(version_id);

COMMIT;
