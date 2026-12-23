# 综合管理后台架构说明

- 2026-12-10 建档，2026-12-19 补充 WSL 验证版入口和权限契约。
- 本文适用于 WSL 同级目录 `admin-frontend` 和 `admin-backend`。培养服务使用独立仓库。
- 定位：把分层规则、异步化切点与权限边界集中成一份可执行说明。字段与接口细节见 [API_REFERENCE.md](../../admin-backend/API_REFERENCE.md)，编码约定见本仓库 [AGENTS.md](../AGENTS.md) 与后端 [AGENTS.md](../../admin-backend/AGENTS.md)，数据库与部署步骤见后端 [docs/operations.md](../../admin-backend/docs/operations.md)。

## 1. 运行形态

| 进程 | 默认地址 | 技术栈 | 职责 |
| --- | --- | --- | --- |
| 管理 Web | WSL 验证端口 5175 | Next.js 16 App Router、React、React Router、Ant Design | 页面和同源 `/api` 转发，Windows Vite 5174 保留作对照 |
| 管理 API | `127.0.0.1:8001` | FastAPI、SQLAlchemy、psycopg3 | 登录与权限、业务读写、OpenAPI 契约 |
| 共享 PostgreSQL | 由环境变量注入 | PostgreSQL 18（CI 用 16） | 共享业务数据（`zg` 等 schema）与本地认证库（`admin_auth` schema） |

- 认证两模式（`AUTH_MODE`）：`local` 用本端认证库校验密码并签发会话；`shared` 复用共享账号体系，会话 audience 为 `szumiee-admin-web-shared`。
- 会话 Cookie `admin_session`，`Path=/api/auth`、`HttpOnly`、`SameSite=Lax`，有效期 1800 秒（`app/core/security.py:12-15`）。浏览器只与同源通信，前端不保存令牌。
- 学习数据单独连 `LEARNING_DATABASE_URL`；写入受 `learning_task_write_enabled`、`password_reset_enabled` 等开关约束，开关默认关闭时接口返回不可用。

## 2. 前端分层

```text
src/
├── app/        路由装配（AppRoutes.tsx）与菜单（navigation.ts）
├── layouts/    登录后公共外壳与正文容器
├── admin-pages/      路由级协调，持有 URL 参数并组合多个 feature
├── features/   业务域：组件、状态、类型、领域请求
└── shared/     跨域无业务语义：页头、分页、读取钩子、HTTP 客户端
```

- 依赖方向为 `app → admin-pages → features → shared`。`features/` 不引用 `admin-pages/` 或 `layouts/`，`shared/` 不引用业务模块。跨域复用走对方明确导出的函数、类型或组件。
- `admin-pages/` 读取查询参数、决定视图切换、拼装业务模块。业务规则由对应模块维护。
- `features/learning-data/` 是共享学习快照的唯一读取入口，`learning-routes/`、`course-library/`、`learning-progress/` 都经由它取数，不从彼此内部函数取数。

### 2.1 请求层

- 全仓唯一出口是 `src/shared/http/client.ts`：`API_BASE = '/api/auth'`、`apiFetch(path, init)`、`sameFetch(url, init)`、`readDetail(response, fallback)`。请求带 `credentials: 'same-origin'`、`cache: 'no-store'`。
- 各域在自己的 `data.ts`／`*Api.ts` 里封装语义化函数（例如 `features/organizations/data.ts` 的 `requestData<T>`），组件不直接拼路径。
- 401 一律视为会话过期：清状态、`replace('/login')`、提示「会话已过期，请重新登录」。非 2xx 抛 `状态码 · 后端 detail`，由调用方决定是页面级错误还是行级回执。
- 自检：`grep -rn "fetch(" src --include=*.ts --include=*.tsx` 应只在 `src/shared/http/client.ts` 命中。

### 2.2 读取与竞态

- 列表页统一用 `src/shared/useAbortableQuery.ts`：按查询键取消过期请求，切筛选或翻页不会让旧响应覆盖新结果。
- 域内既有 `useResource`（`features/organizations/data.ts`）与 `useOffsetPagination` 沿用；新代码优先用 shared 钩子，避免再长出一套。
- URL 是选中状态的唯一来源：视图、路线、课程、章节都由查询参数决定，组件通过回调请求改动，不另存一份组件内副本。

### 2.3 权限判定

- 会话角色和写操作使用 `GET /api/auth/me` 返回的 `role`、`write_capabilities`。课程、任务和路线另查 `GET /api/auth/learning/capabilities`。两组字段见[管理员写入能力](../../admin-backend/API_REFERENCE.md#write-capabilities)。
- 能力缺失或查询失败时关闭对应入口。实际请求仍由服务端核对角色、来源、资源归属、版本及业务约束。

### 2.4 新增业务域的落地清单

1. `src/features/<域>/` 建组件、类型与 `data.ts`（请求经 `shared/http/client.ts`）。
2. `src/app/AppRoutes.tsx` 挂路由，`src/app/navigation.ts` 加菜单项（需要权限时与后端角色口径一致）。
3. 需要跨域复用的组件放 `src/shared/`，并在 README 目录树与 AGENTS.md 依赖规则中登记。
4. `tests/e2e/` 补一条覆盖主流程的用例，跑 `npm run lint`、`npm run format:check`、`tsc -b`。

## 3. 后端分层

| 层 | 位置 | 允许做的事 |
| --- | --- | --- |
| api 层 | `app/<域>/router.py`、`schemas.py` | 依赖注入、参数校验、状态码映射、响应装配；不放 SQL，不放多步事务 |
| 服务层 | `commands.py`、`service.py`、`manual_award_batches.py` 等 | 一个事务内编排一组业务动作，业务错误在此抛 `HTTPException` |
| 仓储层 | `repository.py`、`*_repository.py`、`*_storage.py` | 只写 SQL 与行映射，不抛 HTTP 异常 |
| 基础设施 | `app/core/` | 配置、连接池、安全、共享会话；出现业务名词即放错位置 |

- 域内形态规则：有第二个调用方或超过 200 行的域必须拆出 `repository.py` 与 `schemas.py`；小域允许单文件，但 router 里不得写 SQL。`badges`、`notifications`、`organizations`、`teaching_assistants`、`admin_accounts` 已按此收敛。
- 学习域的单事务写入集中在 `app/learning/course_storage.py`、`route_storage.py`、`task_storage.py`；`core/` 只剩 `config.py`、`database.py`、`security.py`、`shared_auth.py`。
- 跨域复用只经由 `app/core/` 或对方模块的公开函数，不 import 另一个域的路由处理函数或私有实现。
- 连接类失败由 `app/learning/dependencies.py` 等依赖统一转成 503「共享学习数据暂不可用」，业务错误在服务层用 `HTTPException` 表达；两层不要互相代劳。

### 3.1 路由装配顺序是隐式契约

- `app/main.py` 顺序注册 36 个 router。带 `:path` 转换器的详情路由（课程、路线）必须排在分发、进度、作业、版本等固定子路径之后，否则子路径会被吞掉。
- 顺序由 `tests/route_order_baseline.json` 守护，新增带路径参数的路由先确认插入位置再跑契约检查。

### 3.2 迁移与数据边界

- 本地认证库用 Alembic（`migrations/versions/`，迁移角色与运行角色分离）。
- 共享业务库用 `migrations/shared/*.sql`，按 [operations.md](../../admin-backend/docs/operations.md) 的顺序与授权执行；本端不拥有共享业务库的建库权限。
- 本端只读写共享业务表，不复制字段定义；字段语义以 `docs/field-specs/` 与前端 `docs/字段表/` 为准。

## 4. 契约与基线

- `API_REFERENCE.md` 0.6 是前后端唯一契约：方法、路径、认证与角色、字段与空值语义、错误处理、写入后回读规则。
- 两份基线守护实现与契约的一致性：`tests/openapi_baseline.json`（110 个端点的 OpenAPI）与 `tests/route_order_baseline.json`（注册顺序）。
- 改接口的固定顺序：先改文档与契约 → 改后端实现 → 同步前端类型与 mock → 重生成两份基线 → `check_api_contract` 通过 → 跑相关回归与 e2e。
- 前端 `tests/e2e/` 的 mock 与真实契约同源；发现文档与后端行为不一致时先记差异与证据，不静默迁就实现。

## 5. 异步化切点

当前全仓没有 Redis / RQ / Worker，所有动作在请求内同步完成。以下四处是引入队列后能立刻卸载的耗时，本次只在文档标注切点，不改代码、不改 HTTP 契约：

| 候选 | 现状 | 切点 |
| --- | --- | --- |
| 批量人工授级 | `app/certification/manual_award_batches.py:187` 的 `_register_batch` 在同一事务逐条写入 | 幂等键已存在，可改「受理即返回 + 轮询批次状态」 |
| 证书导出 | `app/certification/exports.py`（155 行）同步生成 | 结果落库后转后台生成，下载接口改为读结果 |
| 成员批量导入 | `app/members/account_imports.py`（223 行）逐行处理 | 与批量授级同一模式，批次表即状态机 |
| 学习进度统计 | `app/learning/progress.py`（572 行）实时聚合已发布范围 | 已有 release 快照，天然可物化 |

共同模式：服务层入口把请求转成一次入队，HTTP 仍同步返回 202 与批次号；状态查询新增独立端点；幂等键沿用业务单号，重投不重复写。改造时先补「同请求重放」回归，再动实现。

## 6. 权限边界

后台角色为 `admin` 和 `super_admin`。表中仅列角色和认证模式限制，所有业务写入还受对应开关、连接及资源条件限制。

| 能力 | admin | super_admin | 位置 |
| --- | --- | --- | --- |
| 成员资料、部门、组长、助教、座位写入 | 否 | 按返回能力 | `member_write`、`seating_write` |
| 建课、版本、任务、路线、大作业写入 | 否 | 按返回能力 | 学习能力及 `assignment_write` |
| 资料文件维护 | 只限本人上传 | 全部 | `library_file_write` |
| 资料目录写入 | 否 | 按返回能力 | `library_folder_write` |
| 后台管理员任免 | 否 | 仅 local | `admin_appointment`，普通管理员仍能读取名单 |
| 密码重置 | shared 下仅限成员 | shared 下可为成员及普通管理员重置 | `password_reset_member`、`password_reset_admin` |
| 通知与徽章写入 | local 需操作人映射 | 同左 | `notification_write`、`badge_write` |
| 人工授级与终审 | 仅 shared | 同左 | `manual_award_write`、`certification_write` |
| 开户确认 | 否 | 仅 shared | `member_account_import` |
| 教师确认课程完成 | 需教师映射且有对应任课关系 | 同左 | `course_confirmation_write` |
| 已签发证书导出 | 需可用的学习读连接及证书目录 | 同左 | `certificate_export`，文件须逐份核验 |

以下业务口径待产品复核，沿用接口当前的角色与数据范围。

1. 通知和徽章允许满足业务条件的普通管理员写入。
2. 人工授级与终审允许共享认证的普通管理员操作，仍需相应写入配置。
3. 资料文件写入按「本人／全部」区分，文件夹按角色区分，两者不对称是有意设计。
4. 学习总览顶层总数按账号去重且不受院校过滤，与明细合计不相等属文档化口径。

## 7. 门禁与验收

前端（WSL，本机 Node 由 nvm 提供）：

```bash
node_modules/.bin/tsc -b
npm run lint            # oxlint
npm run format:check    # prettier，全仓 215 文件
node scripts/check-code-style.mjs --summary
npx playwright test --workers=2 --reporter=line   # 119 条
```

后端（本机未安装 `uv` 时直接用仓库虚拟环境）：

```bash
.venv/bin/python tests/check_api_contract.py
.venv/bin/python tests/run_regression.py
.venv/bin/python scripts/check_code_style.py --summary
```

- e2e 端口固定 4178，配置在 `playwright.config.ts`（自起 dev server，不复用已有实例）；失败日志先看是否是并行抖动。
- 已知抖动两条，与代码无关：`tests/e2e/batch6-engagement.spec.ts` 的 `route.fulfill` 重复处理、`tests/e2e/batch6-course.spec.ts` 的 `page.unrouteAll` 超时。
- 后端回归用临时 PostgreSQL，本机默认 `/usr/lib/postgresql/18/bin`，可用 `PG_BIN` 覆盖；CI 用 16。

## 8. 已知边界

- **demo 子系统仍在用**：`features/organizations/TeachingAssistantsPage.tsx` 先探测 `/api/auth/demo-teaching-assistants/options`，命中则渲染演示页；样例路由只由 `szumiee-admin-api` 的 `scripts/demo_teaching_assistants.py` 挂载。因此这条探测在正式环境恒 404 并回退到正式页，不是死代码。
- **刻意不引入的东西**：消息队列与后台 Worker（见第 5 节）、前端状态管理库（路由参数加域内钩子已够）、前端自建权限白名单（统一看 role 与 capabilities）。
- **版本基线**以 `package.json` 和锁文件为准。WSL 使用 Next.js 启动，Vite 资料用于旧版对照。
- **待补**：`app/learning/route_schemas.py:134` 的 naive datetime 未做时区归一（对外健壮性，见阶段 A 报告 S3-B1）；三处名单渲染对空姓名无兜底（S3-F1、S3-F2、S3-F3）。
