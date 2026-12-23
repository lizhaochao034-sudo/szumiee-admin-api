-- 章节参考链接迁移提案，须由目标库维护方评审。
-- 如采用列级授权，为课程读取和草稿写入角色补充本列 SELECT，为草稿写入角色补充本列 UPDATE。
ALTER TABLE zg.chapter
    ADD COLUMN IF NOT EXISTS reference_links jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (CASE WHEN jsonb_typeof(reference_links) = 'array'
                THEN jsonb_array_length(reference_links) <= 100 ELSE false END);
