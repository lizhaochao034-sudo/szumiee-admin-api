-- 学习材料说明迁移，须由目标库维护方评审。
ALTER TABLE zg.course ADD COLUMN IF NOT EXISTS material_notes text;
