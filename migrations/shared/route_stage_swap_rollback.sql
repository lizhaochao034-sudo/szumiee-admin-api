-- 将路线阶段等级唯一约束恢复为即时检查，配合应用版本回退。
-- 回退前暂停阶段写入，并回退使用可延迟约束的 API。
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE zg.route_stage
    DROP CONSTRAINT route_stage_level_key,
    ADD CONSTRAINT route_stage_route_id_period_level_key UNIQUE (route_id, period, level) NOT DEFERRABLE;
COMMIT;
