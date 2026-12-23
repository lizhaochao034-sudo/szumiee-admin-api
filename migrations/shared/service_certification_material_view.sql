-- 依赖 admin_certification_materials.sql，仅投影学员申请与材料的关联编号。
BEGIN;
CREATE OR REPLACE VIEW zg.service_certification_material AS
    SELECT certification_id, course_id, submission_id
    FROM zg.certification_application_material;
COMMIT;
