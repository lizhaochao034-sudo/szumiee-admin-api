-- 显式记录补交申请的前序编号，历史记录无需回填。
BEGIN;
ALTER TABLE zg.certification ADD CONSTRAINT certification_resubmission_identity_key
    UNIQUE (certification_id, student_id, level);
CREATE TABLE zg.certification_resubmission (
    certification_id text PRIMARY KEY,
    previous_certification_id text NOT NULL,
    student_id text NOT NULL,
    level text NOT NULL,
    CHECK (previous_certification_id <> certification_id),
    FOREIGN KEY (certification_id, student_id, level)
        REFERENCES zg.certification (certification_id, student_id, level),
    FOREIGN KEY (previous_certification_id, student_id, level)
        REFERENCES zg.certification (certification_id, student_id, level)
);
CREATE INDEX certification_resubmission_previous_idx
    ON zg.certification_resubmission (previous_certification_id);
-- 在登记时校验状态。后续审核可以正常推进新申请。
CREATE FUNCTION zg.check_certification_resubmission() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $body$
DECLARE
    previous_status text;
    current_status text;
BEGIN
    -- 按主键顺序持有两条共享行锁，等待并发审核提交后再校验状态。
    PERFORM certification_id FROM zg.certification
        WHERE certification_id IN (NEW.previous_certification_id, NEW.certification_id)
        ORDER BY certification_id FOR SHARE;
    SELECT status INTO previous_status FROM zg.certification
        WHERE certification_id = NEW.previous_certification_id;
    SELECT status INTO current_status FROM zg.certification
        WHERE certification_id = NEW.certification_id;
    IF previous_status IS DISTINCT FROM 'rejected' OR current_status IS DISTINCT FROM 'submitted' THEN
        RAISE EXCEPTION '认证补交须关联已驳回申请及新提交申请'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$body$;
CREATE TRIGGER certification_resubmission_check_status
    BEFORE INSERT OR UPDATE ON zg.certification_resubmission
    FOR EACH ROW EXECUTE FUNCTION zg.check_certification_resubmission();
COMMIT;
