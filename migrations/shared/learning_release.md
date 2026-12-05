# 学习路线分发与课程大作业启用

- 阶段换级上线前，确认本轮共享库备份可恢复并暂停旧版路线写入。核查旧写入方是否用 `(route_id, period, level)` 做 `ON CONFLICT` 的冲突目标，完成兼容改造后再恢复。执行 [路线阶段换级迁移](route_stage_swap.sql)，再启用支持 `stage_id` 的阶段换级保存。需要回退时暂停写入、停用新版换级保存，再执行[回退脚本](route_stage_swap_rollback.sql)。回退恢复约束，不撤销已经保存的阶段调整。
- 在目标共享库应用 [路线分发迁移](route_distribution.sql) 和 [大作业附件迁移](assignment_files.sql)。迁移创建新表，保留现有路线、学员和作业记录。使用具备 schema CREATE 和目标表 REFERENCES 权限的维护账号。
- 单路线分配复用 `zg.account.route_id`，已有分配以该字段为准。使用[分发预检](route_distribution_preflight.sql)核对结构和学员分配概况，维护窗口另在受限位置记录逐账号分配基线，暂停所有会写入 `route_id` 的旧入口。迁移将 `route_id` 改为可空并保留现有外键和分配值，同时创建发布快照和身份绑定表。检查旧版账号读写是否接受空值。
- 管理员运行角色需要 `SELECT` 学员列 `account_id, username, name, roles, route_id`、`UPDATE(route_id)` 以及身份表 `SELECT`、发布表 `SELECT/INSERT/UPDATE`。沿用 `LEARNING_ROUTE_WRITE_ENABLED` 和 `LEARNING_COURSE_CREATOR_MAP`。
- 大作业运行账号需 SELECT zg.assignment、INSERT 所需列及 UPDATE(name,description,pdf_original_name,pdf_oss_key)。附件表需 SELECT/INSERT/DELETE。确认读取正常后开启 LEARNING_ASSIGNMENT_WRITE_ENABLED。单附件 10 MiB，每项最多 5 份配套资料和 1 份 PDF。部署代理请求体上限要覆盖整单上传，备份涵盖附件表。
- 服务 API 使用共享认证模式与共享库连接。服务角色需 zg USAGE、zg.service_account 的认证列 SELECT 和 UPDATE(session_id)、身份表和发布表 SELECT、zg.account 的 account_id、roles 和 route_id SELECT。
- 学员账号由维护者核实后建立一对一绑定。服务平台登录的 UUID 对应 zg.learning_student_identity.service_account_id，zg.account 的学员文本 ID 对应 student_id。共享库现有账号名没有匹配项，迁移无需填入任何绑定。仅为已确认属于同一人的账号建立绑定。
- 发布后的生效范围取当前分发名单，内容取最后成功发布的快照。编辑草稿保留已发布版本，撤销分发在学员下次读取时生效。

- 上线后记录每笔验收分配的修改前后值。回退时关闭分配、发布与学员读取入口。仅对当前值仍等于验收写入值的记录恢复基线。按实际部署授权记录撤销本次新增权限。两个新增表均为空且所有账号的 `route_id` 均非空时可以执行[分发表结构回退](route_distribution_rollback.sql)。有数据时先保留快照和绑定，再按备份审核处理。
