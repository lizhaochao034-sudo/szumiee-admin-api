-- 将旧路线等级和课程顺序迁移到阶段结构，供管理员学习路线 API 读取。
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
LOCK TABLE zg.route, zg.route_course IN ACCESS EXCLUSIVE MODE;
-- 兼容期保留旧等级及原课序，未知等级要求维护方先确认。
DO $$ BEGIN
  IF EXISTS (SELECT FROM zg.route WHERE level IS NULL OR btrim(level) NOT IN ('初阶','中阶','高阶')) THEN
    RAISE EXCEPTION '存在无法映射的旧路线等级，迁移已停止';
  END IF;
END $$;
-- 按路线及期次记录各阶段，历史路线先映射到一个 legacy 阶段。
CREATE TABLE zg.route_stage (
  route_id text NOT NULL,
  period text NOT NULL,
  stage_id text NOT NULL,
  level text NOT NULL CHECK (level IN ('初阶','中阶','高阶')),
  PRIMARY KEY (route_id, period, stage_id),
  UNIQUE (route_id, period, level),
  FOREIGN KEY (route_id, period) REFERENCES zg.route (route_id, period)
);
INSERT INTO zg.route_stage (route_id, period, stage_id, level)
SELECT route_id, period, 'legacy', btrim(level) FROM zg.route;
ALTER TABLE zg.route_course ADD COLUMN stage_id text, ADD COLUMN stage_pos integer;
-- 根据原顺序生成阶段内位置，供新旧路线页面兼容读取。
WITH ordered AS (
  SELECT route_id, period, pos, row_number() OVER (PARTITION BY route_id, period ORDER BY pos) AS stage_pos
  FROM zg.route_course
)
UPDATE zg.route_course AS rc SET stage_id = 'legacy', stage_pos = ordered.stage_pos
FROM ordered WHERE (rc.route_id, rc.period, rc.pos) = (ordered.route_id, ordered.period, ordered.pos);
ALTER TABLE zg.route_course
  ALTER COLUMN stage_id SET NOT NULL,
  ALTER COLUMN stage_pos SET NOT NULL,
  ADD CONSTRAINT route_course_stage_pos_check CHECK (stage_pos > 0),
  ADD CONSTRAINT route_course_stage_pos_key UNIQUE (route_id, period, stage_id, stage_pos) DEFERRABLE INITIALLY IMMEDIATE,
  ADD CONSTRAINT route_course_stage_fkey FOREIGN KEY (route_id, period, stage_id)
    REFERENCES zg.route_stage (route_id, period, stage_id);
COMMIT;
