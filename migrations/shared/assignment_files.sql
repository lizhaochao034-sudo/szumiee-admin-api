-- 创建共享课程大作业的要求 PDF 与附件表，保存文件元信息和二进制内容。
-- 共享库独立迁移。由拥有 zg schema CREATE 和 assignment REFERENCES 的维护角色运行。
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 附件关联作业主记录，作业删除时由外键级联清理。
CREATE TABLE zg.assignment_file (
    file_id uuid PRIMARY KEY,
    assignment_id text NOT NULL REFERENCES zg.assignment(assignment_id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('requirement', 'attachment')),
    original_name text NOT NULL CHECK (char_length(original_name) BETWEEN 1 AND 255),
    payload bytea NOT NULL CHECK (octet_length(payload) BETWEEN 1 AND 10485760),
    size_bytes integer GENERATED ALWAYS AS (octet_length(payload)) STORED,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assignment_file_assignment_idx ON zg.assignment_file (assignment_id);
-- 同一作业只允许一份要求 PDF，普通附件仍可有多份。
CREATE UNIQUE INDEX assignment_file_requirement_idx ON zg.assignment_file (assignment_id)
    WHERE kind = 'requirement';

COMMIT;
