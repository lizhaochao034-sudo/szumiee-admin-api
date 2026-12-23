-- 依赖 admin_certification_resubmissions.sql。为培养端投影补交前序编号。
BEGIN;
CREATE OR REPLACE VIEW zg.service_certification_resubmission AS
    SELECT certification_id, previous_certification_id
    FROM zg.certification_resubmission;
COMMIT;
