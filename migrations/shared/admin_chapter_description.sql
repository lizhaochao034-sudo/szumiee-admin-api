-- 章节学习要点迁移提案，须由目标库维护方评审。
ALTER TABLE zg.chapter ADD COLUMN IF NOT EXISTS description text;
