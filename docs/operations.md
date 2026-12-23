# 管理后台 API 运行手册

从[仓库首页](../README.md)开始可完成快速启动和本地登录。本文供配置共享数据、执行迁移和维护服务时查阅。运行命令均以 API 仓库根目录为当前目录。

## 部署顺序

1. 核对认证与共享业务数据库的目标、现有 schema、迁移版本、运行角色及备份。配置连接与认证参数，先保持待验收的功能写入关闭。
2. 先完成本地认证库 Alembic 迁移，再按业务依赖应用共享库 SQL。迁移连接和应用运行连接使用各自的角色。
3. 启动 API 后检查进程状态、登录和业务读取。部署 HTTPS 时设置 `COOKIE_SECURE=true`，并让前端代理转发原始 `Origin`。
4. 逐批开启对应功能，核对写入和回读。P01 按本手册的专项顺序开启。需要暂停功能时，关闭对应写开关，并由维护方依目标环境的备份方案处理回退。

## 认证与会话配置

| 配置 | 用途 |
| --- | --- |
| `AUTH_MODE` | 默认 `local`，使用本地测试管理员账号。`shared` 使用共享管理员身份，并继续使用本地认证库保存后台会话。 |
| `DATABASE_URL` | 管理 API 运行连接，按本地认证迁移授予 `admin_login` 所需权限。 |
| `MIGRATION_DATABASE_URL` | 仅供 Alembic 和本地测试账号初始化使用，由迁移角色连接本地认证库。 |
| `SHARED_AUTH_DATABASE_URL` | 共享认证模式读取共享管理员身份的连接。 |
| `JWT_SECRET` | 至少 32 字节的随机密钥，管理 API 和培养 API 分别设置。 |
| `AUTH_ORIGINS` | 逗号分隔的可信 Web 来源，包含协议和端口。POST 请求按此校验来源。 |
| `COOKIE_SECURE` | HTTPS 部署设为 `true`。本地 HTTP 联调使用默认值 `false`。 |

管理 API 使用名为 `admin_session` 的 HttpOnly Cookie，有效期 30 分钟。同一账号的新登录会撤销旧会话。其他可用配置见[设置定义](../app/core/config.py)及[示例](../.env.example)。

## 共享学习数据

设置 `LEARNING_DATABASE_URL` 后，管理员 API 从共享库读取路线与课程。共享登录还需 `AUTH_MODE=shared`、`SHARED_AUTH_DATABASE_URL` 和已经迁移的本地认证库。

共享数据库经 SSH 转发接入时，可设置 `ADMIN_DATABASE_POOL_SIZE=4`、`ADMIN_DATABASE_POOL_MAX_OVERFLOW=0` 和 `ADMIN_DATABASE_POOL_TIMEOUT=20`，将连接数限制在已验证可用的四个并发通道，并让后续请求在池内等待。该配置适用于远端隧道并发通道数有限的环境。

生产配置使用 `PRODUCTION_STRICT=true`、HTTPS 来源和安全 Cookie。认证库先建 `admin_auth` schema（迁移角色所有）、`admin_login` 和 `admin_appointment_writer`，升级到 0004 后由迁移角色执行 `GRANT SELECT ON admin_auth.alembic_version TO admin_login;`。`GET /health` 检查进程，`GET /ready` 检查核心表、迁移版本及已启用功能依赖，503 不放行。不替代写入验收。

课程、路线、任务和大作业分别使用 `LEARNING_{COURSE,ROUTE,TASK,ASSIGNMENT}_WRITE_ENABLED` 和同前缀的 `_WRITE_DATABASE_URL`。生产不回落到读取连接；路线和大作业仍需业务创建人映射，课程确认需按认证模式配置 `LEARNING_COURSE_CONFIRMATION_TEACHER_MAP`。认证终审用 `CERTIFICATION_WRITE_DATABASE_URL`，旧 `CERTIFICATION_DATABASE_URL` 仅供兼容开发环境。后台管理员任免限 local，助教任免走成员写连接。

课程新建和复制由已认证的超级管理员执行。API 在课程事务中按认证模式和管理员 ID 登记 `zg.admin_actor`，再将 `admin_actor_id` 写入 `zg.course.created_by_admin_actor_id`。本地认证与共享认证的来源 ID 使用不同命名空间，同一个管理员的重复操作复用同一操作者记录。历史 `created_by` 成员归属值保留，新课程的该旧字段可为空。

部署前应用[管理员课程创建人迁移](../migrations/shared/course_admin_actor.sql)。课程写角色和课程版本写角色都需要 `zg.admin_actor` 的 SELECT、INSERT 及 `display_name`、`last_seen_at` 的 UPDATE 权限；还需读取 `admin_actor_id`、`auth_mode`、`source_admin_id` 并获得课程新操作者列的 INSERT 权限。课程副本使用版本写连接完成相同身份登记。

- `zg.course(course_id, name, description, level, status, created_by, created_by_admin_actor_id, created_at, updated_at)`
- `zg.course_cohort(course_id, cohort_id, pos)`
- `zg.chapter(course_id, chapter_id, pos, name, no)`

路线和作业仍使用 `LEARNING_COURSE_CREATOR_MAP` 将后台操作者映射到业务账号。该映射不再参与课程新建或复制。

隔离库回归命令为 `PYTHONPATH=. .venv/bin/python tests/shared_course_create.py` 和 `PYTHONPATH=. .venv/bin/python tests/shared_course_versions.py`。测试会启动临时 PostgreSQL，验证管理员身份登记、旧课程保留、课程及副本创建、期次与章节写入和失败回滚。

### 路线草稿

路线草稿写入默认关闭。设置 `LEARNING_ROUTE_WRITE_ENABLED=true` 并重启 API 后，具备业务创建人映射的超级管理员才可通过受信任的 Origin 提交。学习库须已应用[路线阶段兼容迁移](../migrations/shared/route_stages.sql)。共享库迁移与本地会话库的 Alembic 迁移分开运行。仅在尚未迁移的共享库中，由维护人员核对目标库、备份和旧写入程序兼容性后执行一次。数据库角色需要读取业务创建人和课程期次，读写路线主表，并可读取、插入和删除阶段与路线课程关联。

- `GET /api/auth/learning/capabilities` 返回 `can_create_course`、`can_write_routes` 和 `can_write_tasks`，按当前身份和应用配置计算。
- `POST /api/auth/learning/routes` 接收 `{name, description?, period, stages:[{level,courses:[{course_id}]}]}`，返回新草稿详情（201）。阶段等级使用初阶、中阶、高阶，服务端保留已有等级对应的阶段 ID。可保存空草稿。
- `PUT /api/auth/learning/routes/{route_id}/draft` 使用同样结构并附加 `expected_updated_at`，值为上次详情中的 `updated_at` 原文。保存后返回更新后的详情。并发变更、期次变更和非草稿状态返回 409。

课程必须适用于路线期次，同一路线内不得重复安排同一门课。新增课程或移到其他阶段时，课程状态须为 `active`。既有的非可用课程可留在原阶段、调整原阶段内的顺序或移除。前置课程字段只接受省略或空值。路线分发保留名单版本和原归属校验。对生成列结构，读取 `zg.account.route_id` 并更新来源 `zg.account.learning.route_id`。数据库角色须能读取学习字段并更新 `learning`，课程集合按共享库触发器规则维护。发布继续写入独立快照。

运行 `PYTHONPATH=. .venv/bin/python tests/shared_route_draft.py` 可用隔离 PostgreSQL 验证权限、排序、并发保存和事务回滚。

共享章节任务写入默认关闭。设置 `LEARNING_TASK_WRITE_ENABLED=true` 并重启 API 后，超级管理员可通过受信任的 Origin 新增、修改和删除任务。数据库角色需具备任务读写、章节锁定和任务引用检查所需权限，包括任务 `requirement` 的读取和写入、任务进度三列复合键的读取及待办引用核查。任务写角色和整课草稿写角色还须完整读取 `zg.admin_course_version` 的课程键、状态和快照，用于检查已发布版本引用；无法核对时返回 503 并回滚当前写入事务。

- `POST /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks` 使用客户端生成的 UUID 新增任务。`requirement` 可选 `required` 或 `optional`，省略时默认为 `required`。历史空值继续以 `null` 返回。
- `PUT` 和 `DELETE` 在该路径后附加 `/{task_id}`，请求体需带上次读取返回的 `expected_revision`（值取任务的 `revision`）。编辑时省略 `requirement` 会保留原值，显式传入空值或非法值返回 422。过期版本、已被引用或无法安全核实引用的任务删除返回 409。

## 本期管理 API 迁移顺序

本地会话库通过 Alembic 顺序升级 `0001_admin_account` → `0002_shared_admin_session` → `0003_admin_profile` → `0004_admin_appointments`。执行 0004 前准备 `admin_appointment_writer` 角色。

共享业务库按功能批次应用。下表列出存在先后顺序的迁移。

| 功能 | 迁移顺序 |
| --- | --- |
| 资料库 | [admin_library_folders.sql](../migrations/shared/admin_library_folders.sql) → [admin_library.sql](../migrations/shared/admin_library.sql) |
| 徽章资料图标 | 先完成资料库和 [admin_badges.sql](../migrations/shared/admin_badges.sql)，再执行 [admin_badge_icons.sql](../migrations/shared/admin_badge_icons.sql)。徽章写角色需要读资料标识、所有者、用途、归档和内容版本，以及版本媒体类型。资料行锁需要资料表一列 UPDATE 权限。图标表授权徽章写角色 SELECT、INSERT、UPDATE、DELETE，管理读角色可读取绑定和固定版本内容，资料写角色需读取绑定以阻止归档。 |
| 课程 | [admin_course_versions.sql](../migrations/shared/admin_course_versions.sql) → [admin_enrollment_version.sql](../migrations/shared/admin_enrollment_version.sql) → [admin_course_confirmations.sql](../migrations/shared/admin_course_confirmations.sql) |
| 训练营 | [seating_draft.sql](../migrations/shared/seating_draft.sql) → [admin_camp_groups.sql](../migrations/shared/admin_camp_groups.sql) |
| 成员开户 | [member_account_username_unique.sql](../migrations/shared/member_account_username_unique.sql) → [member_account_imports.sql](../migrations/shared/member_account_imports.sql) |

成员开户前准备 `member_account_import_writer`，核对共享服务账号唯一约束、任期触发器与培养身份绑定结构。发现历史登录名冲突时，由账号维护方核对处置。课程历史报名的版本可为空。座位与小组验收使用权威期次名单及小组数据。

认证材料引用依赖 `zg.submission` 的提交、学员和课程复合唯一键。认证审计与人工授级按各自功能部署。助教任命、撤任和分工依赖共享任期与课程分工结构。通知和徽章分别依赖对应扩展表和 `ADMIN_NOTIFICATION_WRITE_DATABASE_URL`、`ADMIN_BADGE_WRITE_DATABASE_URL`。

认证详情课程证据可单独部署 [admin_certification_course_evidence.sql](../migrations/shared/admin_certification_course_evidence.sql)。为认证详情读角色授予 `zg.certification_course_evidence` 的 `SELECT`。由权威采集流程按申请登记快照，当前隔离样例直接预置快照，部署迁移后历史证据需另行登记。

培养端本人材料引用在 [admin_certification_materials.sql](../migrations/shared/admin_certification_materials.sql) 之后执行 [service_certification_material_view.sql](../migrations/shared/service_certification_material_view.sql)。仅向培养运行角色授予 `zg.service_certification_material` 的 `SELECT` 即可读取关联编号。

培养端认证补充项依赖 [admin_certification_audit.sql](../migrations/shared/admin_certification_audit.sql) 创建的 `zg.service_certification_return` 视图。已应用早期审计草案的环境可重跑该脚本以补建视图。视图创建后，向培养运行角色授予该视图的 `SELECT`。培养端按当前会话的成员绑定筛选本人申请。缺少视图或授权时，培养端仍可查询申请状态，`supplement_items` 返回 `null`。

认证补交前序关系由 `migrations/shared/admin_certification_resubmissions.sql` 创建。管理读取角色需能查询 `zg.certification_resubmission`。培养端接入时，在创建新申请的事务内登记材料与前序关联。关联校验触发器以调用角色执行。隔离库验证的登记权限包括 `zg` schema 的 `USAGE`、`zg.certification_resubmission` 的 `INSERT`、`zg.certification(certification_id, status)` 的 `SELECT`，以及 `FOR SHARE` 所需的认证表单列 `UPDATE`（测试使用 `certification_id`）。登记角色不需要更新 `status`。这些权限只覆盖前序关联登记，新申请及材料写入另行授权。登记时要求前序为 `rejected`、新申请为 `submitted`。 补交表已存在时，可单独执行 [admin_certification_resubmission_view.sql](../migrations/shared/admin_certification_resubmission_view.sql) 创建 `zg.service_certification_resubmission`，再向培养运行角色授予该视图的 `SELECT`。视图脚本可重复执行，保留已授予的权限。

使用隔离库回归复核后，由目标环境维护人员确认现有约束、角色授权和备份。先在模块写开关关闭时验证读取，再逐批启用并核对回读。暂停功能时先关闭对应写开关，回退按目标环境备份方案执行。

## P01 密码重置

共享认证模式使用独立的 `PASSWORD_RESET_DATABASE_URL`。先核对历史成员与服务账号的显式绑定。DBA 预建 `password_reset_writer` 并执行 [共享迁移](../migrations/shared/password_reset.sql)。培养 API 的运行角色还需读取两列重置状态，并在现有会话列授权之外取得 `password_hash`、`password_reset_expires_at`、`password_reset_attempts` 的列级 `UPDATE` 权限。该连接也用于已有后台临时凭据的登录和改密。两端 API 与 Web 升级并启用培养服务端改密后，再开启管理端 `PASSWORD_RESET_ENABLED=true` 签发新临时密码。停发时保留写库连接和培养端改密能力，供已发凭据完成改密。

安装后可执行 `.venv/bin/python tests/password_reset_postgres.py` 验证临时库权限及主流程。

## 排障与容量测量

共享库读取和大作业写入发生数据库故障时，可用响应头 `X-Request-ID` 在服务端查找 `learning_database_unavailable` 日志。日志包含操作、路由名称、耗时、异常类型和可用的 SQLSTATE。

可在 Linux 或 WSL 的仓库根目录运行 `uv run --locked python scripts/measure_assignment_upload_memory.py`，测量模拟并发上传的 Python 内存和进程 RSS。测量使用数据库写入替身，生产容量还需结合真实数据库和临时磁盘使用情况评估。
