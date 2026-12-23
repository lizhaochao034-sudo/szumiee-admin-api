-- 培养端创建申请时在同一事务写入权威材料引用。历史记录不回填。
BEGIN;
ALTER TABLE zg.certification ADD CONSTRAINT certification_material_owner_key
    UNIQUE (certification_id, student_id);
CREATE TABLE zg.certification_application_material (
    certification_id text NOT NULL,
    student_id text NOT NULL,
    course_id text NOT NULL,
    submission_id text NOT NULL,
    PRIMARY KEY (certification_id, submission_id),
    FOREIGN KEY (certification_id, student_id)
        REFERENCES zg.certification (certification_id, student_id),
    FOREIGN KEY (submission_id, student_id, course_id)
        REFERENCES zg.submission (submission_id, student_account_id, course_id)
);
COMMIT;
