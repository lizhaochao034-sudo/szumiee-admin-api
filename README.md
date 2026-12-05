# 卓工协会综合管理后台 API

项目使用 Python 3.14、FastAPI 和 uv。字段表见[字段表说明](docs/field-specs/README.md)。

## 在 Ubuntu（WSL）启动

安装 uv 后，在仓库根目录运行以下命令。

```bash
uv sync --locked
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8001
```

- [健康检查](http://localhost:8001/health) 返回 HTTP 200 和 `{"status":"ok"}`。
- [Swagger UI](http://localhost:8001/docs) 提供交互式接口文档。
- 如需设置应用标题，可将 [环境变量示例](.env.example) 复制为 `.env`，再修改 `APP_TITLE`。

## 目录与注释规范

- [应用入口](app/main.py) 创建 FastAPI 应用并注册路由。
- [认证模块](app/auth/) 管理登录、会话、请求来源检查及通用 HTTP 响应策略。
- [学习模块](app/learning/) 按课程、章节任务、路线草稿、名单与发布、大作业与附件组织。路由复用认证及数据库依赖，分发和草稿通过同一个路线查询模块读取详情。
- [核心模块](app/core/) 管理应用配置、连接工厂、会话实现和共享学习数据的写入逻辑。
- 分发、大作业等固定子路径在带 `:path` 的课程和路线详情前注册，避免被详情路由匹配。
- Python 代码采用 Google 风格中文 docstring。先用中文概括职责，按需使用 `Args:`、`Returns:`、`Raises:` 说明参数、返回值和异常。

## 本地登录联调

先由数据库管理员在 PostgreSQL szumiee_login 创建 admin_auth schema 并交给同名迁移角色，再创建 admin_login 运行角色。应用使用 DATABASE_URL，迁移和种子命令使用 MIGRATION_DATABASE_URL。JWT_SECRET 至少 32 字节，两端使用不同的随机值。

~~~bash
uv run --locked alembic upgrade head
read -rsp '测试账号密码：' SEED_PASSWORD
printf '\n'
SEED_PASSWORD="$SEED_PASSWORD" uv run --locked python -m app.seed --account demo-admin --name 联调账号 --role admin
unset SEED_PASSWORD
~~~

种子命令按登录名写入一个账号，重复执行保留账号 ID 并撤销旧会话。支持 admin 和 super_admin。

- POST /api/auth/login 接受 {"account": "…", "password": "…"}，成功返回 {id,name,role}。
- GET /api/auth/me 校验当前会话，成功返回相同结构。
- POST /api/auth/logout 撤销当前会话、清除本端 Cookie，成功返回 204。
- 凭据或会话无效时返回 401。认证配置不完整或数据库查询失败时返回 503。

POST 请求的 Origin 必须命中 AUTH_ORIGINS，否则返回 403。前端开发代理应原样转发该头。多个来源用逗号分隔。会话使用 admin_session HttpOnly Cookie，有效期 30 分钟。同一账号的新登录会撤销旧会话。HTTPS 部署时设置 COOKIE_SECURE=true。

## 共享学习数据

设置 `LEARNING_DATABASE_URL` 后，管理员 API 从共享库读取路线与课程。共享登录还需 `AUTH_MODE=shared`、`SHARED_AUTH_DATABASE_URL` 和已经迁移的本地认证库。

课程新增使用同一个学习库连接。数据库角色在原有学习读取权限之外，需要 `zg.account(account_id)` 的读取权限，以及以下列的插入权限。

- `zg.course(course_id, name, description, level, status, created_by, created_at, updated_at)`
- `zg.course_cohort(course_id, cohort_id, pos)`
- `zg.chapter(course_id, chapter_id, pos, name, no)`

配置 `LEARNING_COURSE_CREATOR_MAP`，从后台账号 ID 映射到维护方确认的业务账号 ID，例如 `{"admin_account_id":"business_account_id"}`。修改配置后重启 API。没有映射时课程写入保持关闭。

隔离库回归命令为 `PYTHONPATH=. .venv/bin/python tests/shared_course_create.py`。测试会启动临时 PostgreSQL，验证课程、期次及章节的事务写入、读取和回滚。

### 路线草稿

路线草稿写入默认关闭。设置 `LEARNING_ROUTE_WRITE_ENABLED=true` 并重启 API 后，具备业务创建人映射的超级管理员才可通过受信任的 Origin 提交。学习库须已应用[路线阶段兼容迁移](migrations/shared/route_stages.sql)。共享库迁移与本地会话库的 Alembic 迁移分开运行。仅在尚未迁移的共享库中，由维护人员核对目标库、备份和旧写入程序兼容性后执行一次。数据库角色需要读取业务创建人和课程期次，读写路线主表，并可读取、插入和删除阶段与路线课程关联。

- `GET /api/auth/learning/capabilities` 返回 `can_create_course`、`can_write_routes` 和 `can_write_tasks`，按当前身份和应用配置计算。
- `POST /api/auth/learning/routes` 接收 `{name, description?, period, stages:[{level,courses:[{course_id}]}]}`，返回新草稿详情（201）。阶段等级使用初阶、中阶、高阶，服务端保留已有等级对应的阶段 ID。可保存空草稿。
- `PUT /api/auth/learning/routes/{route_id}/draft` 使用同样结构并附加 `expected_updated_at`，值为上次详情中的 `updated_at` 原文。保存后返回更新后的详情。并发变更、期次变更和非草稿状态返回 409。

课程必须适用于路线期次，同一路线内不得重复安排同一门课。新增课程或移到其他阶段时，课程状态须为 `active`。既有的非可用课程可留在原阶段、调整原阶段内的顺序或移除。前置课程字段只接受省略或空值。路线分发保留名单版本和原归属校验。对生成列结构，读取 `zg.account.route_id` 并更新来源 `zg.account.learning.route_id`。数据库角色须能读取学习字段并更新 `learning`，课程集合按共享库触发器规则维护。发布继续写入独立快照。

运行 `PYTHONPATH=. .venv/bin/python tests/shared_route_draft.py` 可用隔离 PostgreSQL 验证权限、排序、并发保存和事务回滚。

共享章节任务写入默认关闭。设置 `LEARNING_TASK_WRITE_ENABLED=true` 并重启 API 后，超级管理员可通过受信任的 Origin 新增、修改和删除任务。数据库角色需具备任务读写、章节锁定和任务引用检查所需权限，包括任务 `requirement` 的读取和写入、任务进度三列复合键的读取及待办引用核查。

- `POST /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks` 使用客户端生成的 UUID 新增任务。`requirement` 可选 `required` 或 `optional`，省略时默认为 `required`。历史空值继续以 `null` 返回。
- `PUT` 和 `DELETE` 在该路径后附加 `/{task_id}`，请求体需带上次读取返回的 `expected_revision`（值取任务的 `revision`）。编辑时省略 `requirement` 会保留原值，显式传入空值或非法值返回 422。过期版本、已被引用或无法安全核实引用的任务删除返回 409。

## 本地回归测试

在 WSL 中运行以下命令，覆盖课程、章节任务、路线草稿、名单发布和大作业附件。每组测试使用独立的临时 PostgreSQL 集群。

```bash
uv sync --locked
.venv/bin/python tests/check_api_contract.py
.venv/bin/python tests/run_regression.py
```

测试默认从 `/usr/lib/postgresql/18/bin` 读取 `initdb` 与 `pg_ctl`。若实际安装路径不同，请用 `PG_BIN` 指定。可在命令末尾追加 `course`、`task`、`route`、`distribution` 或 `assignment` 选择场景。

[GitHub Actions 工作流](.github/workflows/api-regression.yml) 在 push 和 PR 时运行契约检查与隔离库回归。契约检查核对默认配置下的 OpenAPI 和业务路径注册顺序，本地自定义了 `APP_TITLE` 时请使用项目默认标题执行检查。

共享库读取和大作业写入发生数据库故障时，可用响应头 `X-Request-ID` 在服务端查找 `learning_database_unavailable` 日志。日志包含操作、路由名称、耗时、异常类型和可用的 SQLSTATE。

可在 Linux 或 WSL 的仓库根目录运行 `.venv/bin/python scripts/measure_assignment_upload_memory.py`，测量模拟并发上传的 Python 内存和进程 RSS。测量使用数据库写入替身，生产容量还需结合真实数据库和临时磁盘使用情况评估。
