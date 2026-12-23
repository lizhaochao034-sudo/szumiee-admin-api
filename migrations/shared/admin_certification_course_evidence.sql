-- 随申请保留课程证据快照，由权威采集流程按申请单独登记。
CREATE TABLE IF NOT EXISTS zg.certification_course_evidence (
    certification_id text NOT NULL REFERENCES zg.certification (certification_id) ON DELETE CASCADE,
    position integer NOT NULL CHECK (position > 0),
    course_name text NOT NULL CHECK (btrim(course_name) <> ''),
    learning_status text,
    report_result text,
    report_reviewer text,
    teaching_assistant text,
    qualification text,
    PRIMARY KEY (certification_id, position)
);
