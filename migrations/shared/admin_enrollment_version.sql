-- 在 admin_course_versions.sql 之后执行。旧报名的版本保留为空。
BEGIN;
ALTER TABLE zg.admin_course_version ADD CONSTRAINT admin_course_version_course_version_key
    UNIQUE (course_id, version_id);
ALTER TABLE zg.enrollment_data ADD COLUMN admin_course_version_id uuid;
ALTER TABLE zg.enrollment_data ADD CONSTRAINT enrollment_admin_course_version_fk
    FOREIGN KEY (course_id, admin_course_version_id)
    REFERENCES zg.admin_course_version (course_id, version_id);
COMMIT;
