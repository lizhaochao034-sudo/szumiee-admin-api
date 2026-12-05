-- 只读检查共享库路线分发相关的表、外键和现有学员分配情况。
-- 只读检查，应用前后均可执行。
BEGIN READ ONLY;
-- 先确认目标数据库和执行角色，再检查表结构。
SELECT current_database(), current_user,
       pg_get_userbyid(c.relowner) AS account_owner, a.attnotnull AS route_required
FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
WHERE c.oid = 'zg.account'::regclass AND a.attname = 'route_id';

SELECT convalidated, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'zg.account'::regclass AND confrelid = 'zg.route'::regclass AND contype = 'f';

-- 统计现有分配关系，供迁移前后比对。
SELECT r.name, r.status, count(*) AS students
FROM zg.account a LEFT JOIN zg.route r ON r.route_id = a.route_id
WHERE a.roles[1] = 'student'
GROUP BY r.route_id, r.name, r.status ORDER BY r.name;

SELECT to_regclass('zg.learning_student_identity') AS identity_table,
       to_regclass('zg.learning_route_release') AS release_table,
       to_regclass('zg.learning_route_recipient') AS old_recipient_table;
COMMIT;
