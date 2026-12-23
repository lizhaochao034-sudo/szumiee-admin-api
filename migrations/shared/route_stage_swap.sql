-- 将路线阶段等级唯一约束改为可延迟检查，支持同一事务内互换等级。
-- 在应用已完成旧写入兼容检查后运行。
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE zg.route_stage
    DROP CONSTRAINT route_stage_route_id_period_level_key,
    ADD CONSTRAINT route_stage_level_key UNIQUE (route_id, period, level) DEFERRABLE INITIALLY IMMEDIATE;
COMMIT;
