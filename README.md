<<<<<<< HEAD
# 卓工协会综合管理后台 Web

面向协会和训练营管理员的管理端，涵盖成员与组织、管理员账号、学习路线、课程、学习进度、排座、工程师认定、证书、徽章颁发、消息通知及资料管理。Agent 仅有界面入口，模型和工具能力待接入。

**第一次接手**：只看页面框架可直接启动 Web。真实登录、查询和写入还需要同版管理 API、测试库和获授权的管理员账号。后端仓库名为 `admin-backend`，接口以该仓库的 `API_REFERENCE.md`、`tests/openapi_baseline.json` 为准。

## 快速开始

使用 Ubuntu 或 WSL 2 的 Linux 终端、Node.js 24 和 npm。依赖以 [package-lock.json](package-lock.json) 为准，脚本见 [package.json](package.json)。建议将两个仓库克隆到同一父目录，分别命名为 `admin-frontend`、`admin-backend`，便于运行跨仓测试。

以下命令在**新克隆的前端仓库根目录**执行。示例使用空闲的 5173 和独立测试 API 8001。原机 8001 已有联调服务时，先换成自己的测试 API 地址。

```bash
node --version
npm ci
export ADMIN_API_PROXY_TARGET=http://127.0.0.1:8001
npm run dev -- --port 5173
```

1. 打开 [登录页](http://127.0.0.1:5173/login)。Next.js 16 承载 React 19、TypeScript、Ant Design 6 和 React Router，开发服务绑定本机回环地址。
2. 在另一个终端执行下列只读检查。第一条确认 API 存活，第二条检查同源转发，第三条检查 API 的数据库等依赖。新环境未配置数据库时，最后一条可以返回 503。
3. 后端 `AUTH_ORIGINS` 应包含实际浏览器来源（示例为 `http://127.0.0.1:5173`）。同一会话统一主机名，不混用 localhost 和 127.0.0.1。使用测试管理员登录后检查 `/dashboard` 和 `GET /api/auth/me`。

```bash
curl -i http://127.0.0.1:8001/health
curl -i http://127.0.0.1:5173/health
curl -i http://127.0.0.1:5173/ready
```

### 预览优化构建

先停止本次开发进程，在同一终端保留目标 API 变量。构建会先执行 TypeScript 检查，再生成 `.next/`。开发与预览不要同时写同一份构建目录。

```bash
npm run build
npm run start -- --port 5173
```

[Next 代理配置](next.config.ts) 将 `/api/*`、`/health` 和 `/ready` 转发给管理 API。代理目标只填协议、主机和端口，末尾不加斜杠或 `/api`。未设置时默认指向 `http://127.0.0.1:8001`。**更换预览环境必须重新构建**，仅在启动时修改变量无法替换构建期写入的目标。

## 请求路径与模块分工

```text
浏览器 → Next.js 同源代理 → FastAPI → PostgreSQL
页面事件 → 业务模块的请求函数 → shared/http/client.ts → /api/auth/...
```

[Next 页面入口](src/app/%5B%5B...path%5D%5D/page.tsx) 将后台交给 [AdminClientApp](src/next/AdminClientApp.tsx) 在客户端加载。[App.tsx](src/App.tsx) 统一语言、主题和路由容器。[AppRoutes.tsx](src/app/AppRoutes.tsx) 装配会话保护、布局及业务页面。查菜单或面包屑时先看 [navigation.ts](src/app/navigation.ts)。

| 要定位的行为 | 从这里开始 | 重点核对 |
|---|---|---|
| 登录、权限或管理员操作 | [会话](src/features/auth/session.ts)、[账号请求](src/features/auth/accountRequests.ts) | 角色、写入能力、版本和会话失效 |
| 路线及课程切换 | [学习工作区](src/admin-pages/learning/SharedLearningWorkspace.tsx)、[共享课程请求](src/features/learning-data/sharedCourseRepository.ts) | URL 选中项、草稿与发布快照、请求取消 |
| 证书批量导出 | [证书归档](src/features/certifications/certificateArchive.ts) | 同步响应、文件完整性及下载权限 |
| 通知和资料 | [请求封装](src/features/engagement/transport.ts)、[收件人选择](src/features/engagement/RecipientPicker.tsx) | 收件范围、确认、回执及去重 |

**异步能力边界**：后端已提供 `/api/auth/tasks` 下的任务接口，现有导出和通知按钮仍走原同步流程。仅部署 Redis 或 Worker 不会切换按钮行为。学校查询缓存由后端管理，前端无需连接 Redis。浏览器不得持有数据库、Redis 或签名密钥。

## 常见联调问题

| 现象 | 排查顺序 |
|---|---|
| 页面能打开，但登录请求失败 | 对比 API 和 Web 的 `/health`，再看 `/ready`、构建期代理和浏览器实际 Origin |
| 登录后马上回到登录页 | 查看 Cookie 是否保存、是否混用主机名、后端是否要求 HTTPS 或首次改密 |
| 可以查看，不能保存 | 查看 `/api/auth/me` 和 `/api/auth/learning/capabilities`、角色、业务映射、写开关及版本冲突。字段缺失按不可用处理 |
| 预览测试拒绝启动 | 预览测试要求专用空代理构建，见下方浏览器回归。不要复用指向联调库的构建 |

## 学习管理

登录后打开「学习管理 → 学习路线」。路线和课程通过同源 API 读取共享 PostgreSQL。独立建课同时要求课程基础写和版本写，记录实际管理员。路线草稿要求有效的业务创建人映射。界面读取会话与学习能力，服务端在提交时再次校验。见同版后端 `API_REFERENCE.md`。

适用名单、路线发布和课程版本已有本地双端样例。首次有效打卡才报名并绑定已发布版本，路线升级不自动更换原报名版本。接口细节见[学习模块字段映射与接口约定](./docs/learning/字段映射与接口约定.md)。

## 代码组织与验收

```text
next.config.ts                   Next.js 同源代理与服务设置
src/
├── App.tsx                      主题与根路由
├── app/
│   ├── layout.tsx               页面布局、Ant Design 注册与全局样式
│   ├── [[...path]]/page.tsx     Next.js 可选捕获路由
│   ├── AppRoutes.tsx            根路由、会话保护、后台壳层与业务页面装配
│   └── navigation.ts            路由路径、菜单与面包屑配置
├── next/AdminClientApp.tsx      动态加载浏览器应用，关闭该组件的 SSR
├── features/
│   ├── auth/                    登录、个人设置、成员与管理员账号、密码重置和账号导入
│   ├── learning-data/           共享学习数据读取与写入
│   │   ├── sharedCourseRepository.ts 共享学习请求与仓库接口
│   │   └── sharedLearningSnapshot.ts 路线与课程快照读取及草稿转换
│   ├── learning-routes/         路线编排与发布
│   ├── course-library/          课程、章节、大作业、资料与内容版本
│   │   └── NewStandaloneCourse.tsx 独立课程草稿与可用版本创建
│   ├── learning-progress/       学习名单、详情与统计
│   │   ├── ProgressReport.tsx      正式课程完成情况与报名明细
│   │   └── ReleasedCourseAudit.tsx 发布课程人数与名单核对
│   ├── organizations/           部门、训练营、助教任期及课程与教室分工
│   │   └── index.ts             组织与助教任期的公开路由入口
│   ├── certifications/          工程师认定、证书、模板上传及徽章颁发
│   │   ├── index.ts             认定工作台与徽章的公开路由入口
│   │   ├── applicationDetail.ts   申请身份、审核快照、材料引用与终审资格核对
│   │   ├── applicationReview.ts   终审退回、批量提交、逐项回执及异常恢复
│   │   ├── ManualAward.tsx        非审核批量授级与逐人证书核验
│   │   ├── certificateArchive.ts  按批次校验证书 ZIP 目录、PDF 大小和正文完整性
│   │   └── badgeDefinition.ts     图标上传、徽章定义保存和固定版本核对
│   ├── engagement/              通知发送及资料目录（useLibraryPages 累积目录和文件批次）
│   │   ├── index.ts             通知与资料的公开路由入口
│   │   ├── libraryFiles.ts      资料新建、替换、回执核对及固定版本下载校验
│   │   └── uploadCourseBinding.ts  固定资料内容版本并追加到课程草稿
│   ├── seating/                 年度排座和布局
│   └── agent/                   Agent 设置界面与未接入状态
├── layouts/admin/               登录后的公共外壳、标准与宽版正文容器及助手
├── admin-pages/
│   ├── dashboard/               协会概览
│   └── learning/
│       └── SharedLearningWorkspace.tsx 协调路线与课程视图、URL 选中状态和读取
└── shared/                      共享页头、分页、读取钩子与静态资源
    ├── LearningPageHeader.tsx     学习页面共用的标题与操作区
    ├── Pagination.tsx             列表分页条
    ├── http/client.ts             同源请求前缀、Cookie 与错误体解析
    ├── http/fileContent.ts        二进制响应头、附件长度与浏览器下载
    ├── crc32.ts                   课程工作簿及证书归档共用的条目校验
    ├── useAbortableQuery.ts       按查询键取消过期响应的读取钩子
    └── useLatestRead.ts           事件及写后 GET 的取消与结果归属
public/                          不经打包处理的公共资源
tests/
├── e2e/                         Playwright 浏览器用例
└── live/                        独立真实联调脚本
scripts/
├── check-preview.mjs            预览测试前检查构建期代理
├── check-dependencies.test.mjs  依赖规则的临时夹具
├── check-code-style.mjs         只读源码规范审计
└── check-dependencies.mjs       只读检查源码导入方向与应用入口可达性
docs/
├── architecture.md              架构、异步化切点与权限边界
├── acceptance/                  验收记录与依赖项
├── learning/                    学习模块字段与接口约定
├── ui/                          页面与交互资料
└── 字段表/                      字段资料
```

[操作验收索引](<docs/acceptance/操作验收索引.md>)按接口编号定位页面操作和分工记录。

`npm run lint` 检查代码，`npm run format` 与 `npm run format:check` 按 .prettierrc.json 格式化或校验，`npm run build` 生成生产构建。使用 Next.js 服务承载页面和代理。不要将历史 `dist/` 当作当前部署目录。

## 分层与依赖规则

- `app/` 和 `layouts/` 装配页面与导航，`admin-pages/` 协调跨模块页面状态，`features/` 封装业务。跨域复用优先使用公开入口、组件、函数或类型。路由编排中的 `CourseDetail` 复用课程库的 `SharedCourseAssignments`，改动时同时验证两个入口。
- 学习工作区由 URL 表达选中的路线、课程和章节。优先用 `features/learning-data/` 处理学习数据，用 [HTTP 客户端](src/shared/http/client.ts) 的 `apiFetch` / `sameFetch` 统一处理同源请求、超时和错误。
- `shared/` 仅放可跨域复用的基础功能。当前 [useDirectory.ts](src/shared/useDirectory.ts) 引用了 [organizations/data.ts](src/features/organizations/data.ts)，既服务于收件人选择，也服务于部门变更。若后续调整，应先覆盖两个使用方，再拆分目录业务请求与通用读取逻辑。
- 复杂页面优先沿用现有的状态钩子、展示组件、数据适配分工。维护徽章页面或路线编排时，避免继续把跨域请求、表单状态和下载校验堆到一个组件中。

参阅[架构说明](docs/architecture.md)和[协作约定](AGENTS.md)。历史设计与当前行为有差异时，以同版源码、接口契约和相应测试为准。

## 管理页面内部结构

路由仍从原页面组件进入。以下路径相对 `src/features/`。

| 入口 | 状态与展示职责 |
| --- | --- |
| learning-routes/RouteArrangement.tsx | hooks/useRouteArrangement 处理选择、编排与离开保护。arrangement 放阶段模型、章节数和详情，dialogs 放课程选择、添加和升级 |
| learning-routes/SharedRouteManagement.tsx | hooks/useSharedRouteManagement 协调草稿、发布与路线切换，routeManagement/model 保存工作区类型 |
| certifications/CertificationPage.tsx | applications 放申请列表、筛选、材料、审核详情与公共选项 |
| engagement/LibraryPage.tsx | library/useLibrary 管理目录、搜索和文件操作，library/folders 定义路径与标识 |
| learning-progress/ProgressRoster.tsx | roster 放名单查询、筛选、统计展示与分页模型 |

维护时从入口追踪到对应状态和子组件。共享课程作业由编排中的 CourseDetail 复用。

## 浏览器回归

使用独立测试副本，避免覆盖运行中的 .next。Node.js 24 下先执行 npm ci，准备 Chromium。开发与预览分开执行，端口可用 PLAYWRIGHT_PORT 覆盖。

~~~bash
npx playwright install chromium
node --test scripts/check-dependencies.test.mjs
npm run test:e2e -- --list
npm run test:e2e -- member-workbook.spec.ts
ADMIN_API_PROXY_TARGET=http://127.0.0.1:1 npm run build
npm run test:e2e -- -c playwright.preview.config.ts
~~~

开发默认 4178，预览默认 14880。预览会读取构建产物核对代理，单独在启动时改环境变量不足以隔离。测试不复用已有服务。完整回归中的实联用例还需要同级 admin-backend、其 .venv 和 PostgreSQL 18 工具，可用 ADMIN_API_DIR 指定后端绝对路径。仅使用独占测试环境，勿载入日常数据库配置。

### 当前测试范围

本地已验证版本曾完成两轮各 352 项浏览器回归。这个数量是历史基线，当前分支以 Playwright 实际收集的用例为准。教师指派与具体学员分配的旧用例已归档。

[Playwright 工作流](.github/workflows/playwright.yml) 在 push、pull request 或手动触发时执行。工作流只检出前端，未自动准备同级管理 API、Python 虚拟环境及完整数据库工具。单独上传前端后，若失败位置是 batch2、3、5、7 的 live 用例，先核查测试环境。依赖检查器自身的单元测试与下面的实际分层检查也应分别判读。

## 依赖检查

本次检查在 174 个源码文件中识别出 578 条本地引用、103 条跨业务引用、4 条已登记的导航例外和 1 条反向依赖诊断。未发现运行时循环。11 个文件未从应用入口追踪到运行路径，其中可能包含纯类型或兼容用途，不能据此直接删除。

在 Web 仓库根目录使用 Node.js 24 和 Git。脚本从自身位置定位仓库，仅使用 Node.js 内置模块和本地 Git，无需安装 npm 依赖。

~~~bash
node --check scripts/check-dependencies.mjs
node scripts/check-dependencies.mjs
node scripts/check-dependencies.mjs --details
node scripts/check-code-style.mjs --check scripts/check-dependencies.mjs
~~~

- 检查当前工作树 `src/` 中 Git 已跟踪或未被忽略的 `.js/.jsx/.mjs/.cjs/.ts/.tsx/.mts/.cts` 文件（含声明文件）。其他 `src/` 文件仅作本地目标解析，`tests/`、`dist/`、`node_modules/` 和后端均在范围之外。
- 从 `src/app/layout.tsx`、`src/app/[[...path]]/page.tsx` 出发，跟踪静态导入、转导出和字符串字面量动态导入。扫描器识别相对路径、`/src/` 和 `@/`（按 src 解析），不负责给构建器配置别名。纯类型边参与分层检查，不参与运行时可达性和循环检查。
- `diagnostics` 列出逆向依赖、未解析的本地路径，以及扫描识别到的非字面量 `import()`、`import.meta.glob()` 或 `require()` 等不支持写法，有诊断时退出 `1`。`--details` 展开跨 feature 引用供人工核对公开入口。`noRuntimePath` 列出未从入口到达的非声明源码，仅供盘点，判定删除前还需检查测试与兼容用途。运行时循环附带 cycle 路径。当前 shared/useDirectory.ts 依赖 features/organizations/data，检查会如实返回非零，未加入例外。

`baseline` 仅允许以下四个源文件各保留一条到 `src/app/navigation.ts` 的静态引用，其他文件回引或同一文件新增第二条均会触发诊断。

| 调用方（`src/features/` 下） | 已有用途 |
| --- | --- |
| `auth/AccountManagement.tsx`、`auth/MemberDetailDialog.tsx` | 使用 `learningStudentPath` 生成学习详情链接 |
| `learning-progress/LearningProgressPage.tsx`、`learning-progress/ProgressRoster.tsx` | 使用 `learningProgressPath` 生成学习进度跳转链接 |

## 源码规范审计

在 WSL 中使用 Linux 版 Node.js 和 npm。

~~~bash
node scripts/check-code-style.mjs --summary
node scripts/check-code-style.mjs --check scripts/check-code-style.mjs
~~~

扫描根目录及 `src/`、`tests/`、`scripts/` 中已跟踪或未被 Git 忽略的 `.js/.jsx/.mjs/.cjs/.ts/.tsx/.mts/.cts` 文件。逐物理行按 Unicode 码点计数，包含模板字符串与注释。默认输出路径、行号、规则和改法。`--summary` 仅输出统计和最长文件，`--check` 有命中时退出 1。提供仓库相对文件路径可以缩小范围。
=======
# 卓工协会综合管理后台 API

FastAPI 管理服务，为 `admin-frontend` 提供身份认证、管理员账号、成员与组织、课程与路线、作业、进度、排座、工程师认定、证书、徽章颁发、通知及资料管理。学员服务 `szumiee-service-api` 单独运行。两端按权限访问共享业务数据，管理端还用 `admin_auth` 保存认证及会话数据。

[接口文档](API_REFERENCE.md) · [OpenAPI 快照](tests/openapi_baseline.json) · [数据库与运维](docs/operations.md) · [异步任务](docs/admin_tasks.md) · [协作约定](AGENTS.md)

## 从哪里开始

| 目标 | 最少需要 |
|---|---|
| 查字段、错误响应与路由 | 阅读接口文档、OpenAPI 快照和 [路由顺序基线](tests/route_order_baseline.json) |
| 启动 API、查看 Swagger、检查契约 | Ubuntu / WSL 2、Python 3.14、uv，使用锁定依赖即可 |
| 用测试账号登录 | 独立 PostgreSQL 认证库、迁移身份、运行身份和 JWT 密钥 |
| 读取或写入共享业务 | 匹配版本的业务结构、业务身份、权限映射及对应连接。仅初始化认证库不能获得这些数据 |
| 执行异步导出或通知 | 共享管理员会话、任务表与角色、队列 Redis、投递进程和 Worker，以及对应业务授权 |

## 快速启动

在**新克隆、没有现网配置的后端仓库根目录**执行。Python 版本范围见 [pyproject.toml](pyproject.toml)，依赖版本见 [uv.lock](uv.lock)。默认开发配置下，无需连接数据库即可检查应用装配。

~~~bash
uv --version
uv sync --locked
uv run --locked python tests/check_api_contract.py
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8001
~~~

另开终端检查服务。8001 被占用时选择空闲端口，并同步更新前端的 `ADMIN_API_PROXY_TARGET`。前端来源示例为 `http://127.0.0.1:5173`。

~~~bash
curl -i http://127.0.0.1:8001/health
curl -i http://127.0.0.1:8001/ready
~~~

- [健康检查](http://127.0.0.1:8001/health) 返回 200 和 `{"status":"ok"}` 表示进程可响应。
- [就绪检查](http://127.0.0.1:8001/ready) 检查配置涉及的认证、学习数据及启用的业务依赖。未配置数据库时预期 503 和 `not_ready`。即使返回 200，也要另验登录、业务权限、Redis 和 Worker。
- [Swagger UI](http://127.0.0.1:8001/docs) 与 [运行时 OpenAPI](http://127.0.0.1:8001/openapi.json) 可用于核对接口。当前快照含 105 条路径、123 个操作，其中 7 条为异步任务路径。

### 配置来源

应用读取**运行进程当前目录**下的 `.env` 及进程环境变量。用 [配置示例](.env.example) 核对基础字段，完整字段以 [config.py](app/core/config.py) 和 [TaskSettings](app/tasks/store.py) 为准。独立测试库、原机受管服务和部署环境分别配置。不要从他人机器复制 `.env`、`.venv`、数据库文件或会话凭据。

## 本地登录联调

此节仅用于从零建立 **local 模式的专用测试库**。若只需使用已配置的 55437，跳过整节。下面的迁移、授权和种子命令会写库。先停止上节独立进程，替换示例连接信息并确认目标为空白测试库。不要向共享库、在用联调库或历史库执行。

1. 在本地测试 PostgreSQL 中准备一个专用数据库（例如 `szumiee_login`）。由 DBA 创建登录角色 `admin_login` 和迁移角色（例如 `admin_auth`），并将库内的 `admin_auth` schema 设为迁移角色所有。预建 `admin_appointment_writer` 供 0004 授权。迁移脚本会向 `admin_login` 授予运行权限。
2. 根据测试库地址和角色修改以下示例。命令假定 PostgreSQL 客户端已通过本机受保护的密码文件（如 `~/.pgpass`）取得两个角色的凭据。请在同一个 Bash 终端里配置环境变量、迁移并初始化测试管理员。也可使用 [.env.example](.env.example) 作为本地 `.env` 的起点。

   ~~~bash
   (
   set -e
   export AUTH_MODE=local
   export DATABASE_URL='postgresql://admin_login@127.0.0.1:5432/szumiee_login'
   export MIGRATION_DATABASE_URL='postgresql://admin_auth@127.0.0.1:5432/szumiee_login'
   export JWT_SECRET="$(openssl rand -hex 32)"
   export AUTH_ORIGINS='http://localhost:5173,http://127.0.0.1:5173'
   export COOKIE_SECURE=false
   uv run --locked alembic upgrade head
   psql -X -v ON_ERROR_STOP=1 "$MIGRATION_DATABASE_URL" -c 'GRANT SELECT ON admin_auth.alembic_version TO admin_login;'
   read -rsp '测试账号密码：' SEED_PASSWORD
   printf '\n'
   SEED_PASSWORD="$SEED_PASSWORD" uv run --locked python -m app.seed --account demo-admin --name 联调账号 --role admin
   unset SEED_PASSWORD
   unset MIGRATION_DATABASE_URL
   uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8001
   )
   ~~~

3. 建议从同源管理 Web 登录。写请求需要被信任的 Origin，直接使用 Swagger 时也要核对请求来源。登录接口为 `POST /api/auth/login`。请求为 `{"account":"demo-admin","password":"<刚才输入的测试密码>"}`，成功返回 `{id,name,role}` 并设置会话 Cookie。带该 Cookie 请求 `GET /api/auth/me` 可回读身份和本人资料，`POST /api/auth/logout` 撤销会话并返回 204。直接用 Swagger 调用时，将 `http://127.0.0.1:8001` 加入 `AUTH_ORIGINS` 并重启 API。使用管理 Web 时填 Web 页面的实际 Origin。

种子命令支持 `admin` 和 `super_admin`。在同一测试库重复执行会保留账号 ID 并撤销旧会话。真实凭据通过目标环境注入，仓库中使用占位值。

## 共享库联调与部署

新环境请向项目维护者确认测试库版本、角色授权和业务迁移清单。只拿到 API 仓库时，可以先验证健康检查和契约，不能仅靠认证迁移重建共享业务库。

5175 配套的 8001 使用 `AUTH_MODE=shared`。这里的 shared 描述账号与业务数据的接入方式，本机目标为 55437。与独立测试的 local 模式分开验证。

|配置或入口|作用与排查方向|
|---|---|
|`DATABASE_URL`|本机认证库的会话连接。认证库版本由 Alembic 管理|
|`SHARED_AUTH_DATABASE_URL`、`LEARNING_DATABASE_URL`|业务账号与学习数据连接。校对库、角色、模式、迁移及最小权限|
|`AUTH_ORIGINS`、`COOKIE_SECURE`、`JWT_SECRET`|可信网页来源、Cookie 传输限制和会话密钥。来源包含协议及端口，真实值由受保护配置注入|
|各域写入开关与专用连接|读取成功不代表允许提交。先查能力响应、角色与业务映射，再核对专用连接和开关|
|[运行手册](docs/operations.md) 与 [配置示例](.env.example)|用于核对字段和准备隔离环境。不得把真实密钥写入 README、测试报告或 Git|

认证库的 `alembic upgrade head` 不会自动完成业务库全部 SQL 和独立授权。第 48 项的账号迁移、角色授权及回退材料另存于原机 `管理员后台前端开发/04_正式前端开发/完善/48_第一阶段管理员账号管理与权限体系完善/`。换机前须核对各批次的实际版本与回退前提，禁止批量重放历史 SQL。


共享账号联调使用 `AUTH_MODE=shared`、`SHARED_AUTH_DATABASE_URL` 及已迁移的本地认证库。共享学习数据使用 `LEARNING_DATABASE_URL`。迁移顺序、数据库授权、功能写开关和 P01 两端上线步骤见[运行手册](docs/operations.md)。

生产使用 `PRODUCTION_STRICT=true`。业务写入开关、专用连接和映射由应用启动时加载并校验；修改生产配置后须重启 API。关闭的写入不使用专用连接，开户预览仍可只读校验，但不能确认。开发模式保留各功能原有的配置读取方式。认证终审只有在开发模式且未提供 `CERTIFICATION_WRITE_DATABASE_URL` 时，才尝试旧的 `CERTIFICATION_DATABASE_URL`；显式空值不会回退。

## 代码与文档导航

~~~text
app/
├── main.py                      FastAPI 应用与路由装配
├── api/                         健康检查与通用契约描述
├── core/                        配置、数据库连接与通用依赖
│   ├── database.py              连接池及跨域一致性只读事务初始化
│   └── readiness.py             生产启动校验与只读就绪检查
├── auth/                        登录、会话、本人资料、密码重置
├── admin_accounts/              独立开户、启停、升降级及旧 local 任免
├── learning/                    课程、路线、分发、作业、进度
│   ├── dependencies.py          学习读事务及路线/课程版本的写入初始化
│   ├── course/、version/        课程草稿、章节和发布版本
│   ├── route/                   路线编排、发布、匹配与分配
│   ├── progress/                学员进度查询与教师结课确认
│   ├── assignment/              作业契约及附件
│   ├── task/                    课程章节任务
│   └── summary/                 课程汇总与查询
├── tasks/                       异步任务
│   ├── router.py、authorization.py  接单、会话和授权
│   ├── store.py、workers.py       任务状态、投递与执行
│   ├── redis_clients.py          队列与缓存连接
│   └── certificate_export.py、notifications.py  导出与通知处理
├── members/                     成员查询、变更及账号导入
├── organizations/               部门、训练营及分组
│   └── schemas.py               目录、分组与批量变更的请求响应模型
├── teaching_assistants/         助教任期、撤销及权限范围
│   └── schemas.py               任期、分工与撤任的请求响应模型
├── certification/               工程师认定、证书及人工授级
├── badges/                      徽章与图标
│   ├── schemas.py               徽章、授予与历史的请求响应模型
│   ├── repository.py            徽章、授予记录与成员档案的读写
│   └── service.py               徽章维护、图标读取与授予用例
├── notifications/               通知
│   ├── schemas.py               受众、发送与回执的请求响应模型
│   ├── repository.py            通知、回执与发送记录的读写
│   └── service.py               受众解析、发送与列表用例
├── library/                     资料文件、目录和路线归档资料
│   └── route_archives.py        保留发布快照中的固定资料版本查询
├── overview/                    协会概览
├── seating/                     年度排座与学校查询缓存
├── seed.py                      本地管理员初始化
└── seed_shared_admin.py         共享管理员初始化
docs/database/5175/             本机历史增量、哈希和演练边界
migrations/
├── versions/                    本地认证库 Alembic 迁移
└── shared/                      共享业务库 SQL 迁移
scripts/admin_tasks.py            队列、Worker、投递和维护入口
scripts/check_code_style.py       只读 Python 规范审计
scripts/demo_teaching_assistants.py  本地助教流程的隔离接口与样例数据
tests/
├── check_readiness.py            隔离验证生产配置、启动和就绪检查
├── engine_lifecycle_postgres.py  多角色连接池生命周期回归
├── j2_transaction_probe.py      合成库事务属性、快照、实际超时与归还验证
├── v104_acceptance_sample.py     学习情况与助教管理的本地样例启动器
├── v104_course_fixture_check.py  核对课程、附件和导入前后的演示统计
├── v104_certification_fixture.py  独立认证读写及共享会话回归，可启动本地 API
├── v104_certification_integration.py  综合验收样例的认证证据和隔离写入装配
├── check_api_contract.py        OpenAPI 与路由顺序断言
├── openapi_baseline.json        OpenAPI 契约基线
└── run_regression.py            隔离回归入口
docs/
├── field-specs/                  字段表说明
└── operations.md                数据库、权限与部署运行手册
~~~

业务契约见 [API_REFERENCE.md](API_REFERENCE.md)。路由装配及 Python 规范见 [AGENTS.md](AGENTS.md)，自动验证入口见 [CI 工作流](.github/workflows/api-regression.yml)。

## 学习模块导航

`app/main.py` 保持原路由注册顺序。`app/learning/` 下按子域定位路由和实现。

| 子域 | 入口及关联文件 |
| --- | --- |
| summary | router.py、repository.py 处理课程汇总与查询 |
| assignment | router.py、contract.py、files.py、uploads.py 处理作业与文件 |
| version | router.py、schemas.py 处理课程版本 |
| task | router.py、storage.py 处理学习任务 |
| course | router.py、schemas.py、drafts.py、storage.py 处理课程与草稿 |
| progress | router.py、confirmations.py 处理进度与教师结课 |
| route | router.py、schemas.py、repository.py、storage.py、workflow.py、match.py、distribution.py 处理路线与分发 |

公共依赖、权限、诊断及能力路由保留在学习域根目录。为保持同名模型的 OpenAPI 标识稳定，Counts、Badge 位于 progress/__init__.py，路线匹配模型保留在 route_match.py。接口基线见 tests/openapi_baseline.json 和 tests/route_order_baseline.json。变更导入时同时检查 tests、scripts 与管理员前端的隔离 API 夹具。

## 分层与依赖规则

[main.py](app/main.py) 创建应用，处理启动配置校验和退出时的连接池释放，按顺序注册路由。固定子路径应先于可能覆盖它的 `:path` 详情路由注册。修改请求或响应后同步核对接口文档、OpenAPI、路由顺序基线和前端调用。

| 层次 | 主要职责 | 示例 |
|---|---|---|
| 接口与模型 | 解析路径、校验字段、注入身份、返回 HTTP 响应 | [通知路由](app/notifications/router.py)、[请求模型](app/notifications/schemas.py) |
| 业务用例 | 校验操作资格、版本与业务范围，协调事务和结果 | [通知服务](app/notifications/service.py)、[管理员状态](app/admin_accounts/lifecycle.py) |
| 数据访问 | 查询、写入、行映射与并发约束 | [通知仓储](app/notifications/repository.py)、[课程存储](app/learning/course/storage.py) |
| 共享基础 | 配置、连接池、就绪检查、认证与会话 | [数据库](app/core/database.py)、[鉴权依赖](app/auth/dependencies.py) |

通常按业务域定位代码，简单接口可直接调用仓储。现存两个需要关注的边界：

- [进度路由](app/learning/progress/router.py) 同时包含响应模型、SQL 与接口处理。修改统计口径时，用 [进度回归](tests/shared_learning_progress.py) 同时核对旧报名、固定课程版本和学员可见范围。
- 学习域引用成员归属规则，成员等多个业务域又复用 [learning/common.py](app/learning/common.py) 与 [learning/dependencies.py](app/learning/dependencies.py)。新增跨域逻辑时区分通用分页、连接和具体业务规则，避免业务模块互相调用路由处理函数。

## Redis 与异步任务

**默认关闭。** 代码和客户端依赖已包含在仓库中。安装依赖不会部署 Redis 服务、创建任务表、启动 Worker 或切换 Web 按钮。原同步导出和通知接口继续保留。异步任务在 `app/tasks/`，课程章节任务在 `app/learning/task/`。

~~~text
客户端 → API 鉴权与接单 → PostgreSQL 任务及 outbox 记录
投递进程 → Redis 队列 → RQ Worker → 业务结果、执行记录与产物
客户端 → 本人任务状态、结果及下载接口
~~~

| 方法与路径（相对 /api/auth/tasks） | 约定 |
|---|---|
| POST /certificate-export | 请求头 `Idempotency-Key`，请求体提供证书 ID 列表 |
| POST /notification | 请求体包含 `message` 和已确认名单 `confirmed`，幂等键在 `message.idempotency_key` |
| GET /{task_id}、GET /{task_id}/result | 查询本人任务及结果。创建时返回 202 仅表示已受理 |
| GET /{task_id}/download | 核对当前权限和已登记的导出产物 |
| POST /{task_id}/cancel、POST /{task_id}/retry | 受现有状态、任务归属及授权规则约束 |

部署前阅读[运行模板](docs/admin_tasks.md)。[任务表增量](migrations/shared/admin_async_task.sql) 作用于独立授权的业务库，和本地认证 Alembic 分开执行。任务连接用 `ADMIN_TASK_DATABASE_URL`，导出目录用 `ADMIN_TASK_ARTIFACT_DIR`。API 与 Worker 按职责分别授予数据库权限。

| 能力 | 默认关闭的配置 |
|---|---|
| 队列与缓存连接 | `ADMIN_REDIS_QUEUE_ENABLED`、`ADMIN_REDIS_CACHE_ENABLED` |
| 任务处理与接收新单 | `ADMIN_ASYNC_TASK_ENABLED`、`ADMIN_ASYNC_ADMISSION_ENABLED` |
| 恢复、清理 | `ADMIN_TASK_RECOVERY_ENABLED`、`ADMIN_TASK_CLEANUP_ENABLED` |
| 导出、通知 | `ADMIN_ASYNC_EXPORT_ENABLED`、`ADMIN_ASYNC_NOTIFICATION_ENABLED` |
| 营期学校查询 | `ADMIN_SCHOOL_CACHE_ENABLED`，另需环境唯一的 `ADMIN_SCHOOL_CACHE_NAMESPACE` |

队列和缓存使用分离的实例、端口及凭据。通知仍需原有写入许可和专用连接。投递维护入口见 [scripts/admin_tasks.py](scripts/admin_tasks.py)。操作前核对环境、队列及 Worker 心跳。停用时先关接单，再核对在途任务、业务回执和产物。结果不明的 `review` 任务须人工复核，禁止直接重发、清队列或删表。

## 共享管理员的权限与密码

以下为管理员账号功能增量。[接口文档 0.6](API_REFERENCE.md) 含早期任免表述，当前 shared 模式走独立账号接口。普通管理员与超级管理员均可生成普通账号、启停其他普通账号和本人改密。代重置他人密码与升降级限超级管理员。实际权限还需核对目标保护和对应业务授权。

仅 shared 管理端开启。管理员身份变更使用 ADMIN_ROLE_CHANGE_ENABLED 和 ADMIN_ROLE_CHANGE_DATABASE_URL。管理员密码操作使用 ADMIN_PASSWORD_RESET_ENABLED 和 ADMIN_PASSWORD_RESET_DATABASE_URL。均须可信 Origin，默认关闭。原 PASSWORD_RESET_ENABLED 仅控制成员重置。
- PATCH /api/auth/admin-accounts/{id}/role 由超级管理员提交 expected_role_version、expected_role、role。成功返回 role、role_version，版本冲突 409，禁止自改和修改待改密账号。
- POST /api/auth/admin-accounts/{id}/password-reset 提交 expected_role_version。只允许超级管理员为其他在任普通管理员签发。版本来自详情，不复用旧版本。
- 临时密码仅展示一次，有效 24 小时，累计输错 5 次失效。首次登录不签发业务会话，10 分钟内使用 change_token 和 new_password 调用 POST /api/auth/password-change，完成后重新登录。
- POST /api/auth/me/password 仅针对登录者，以 current_password 和 new_password 校验本人改密，新密码长度 12 至 128。成功返回 204，原会话失效。管理 Web 在个人设置提供本人改密，按 `admin_password_change_self` 能力展示。


### 账号创建与启停

仅 shared 模式支持，两种在任管理员均可操作。须管理会话和可信 Origin。使用 ADMIN_ACCOUNT_CREATE_ENABLED、ADMIN_ACCOUNT_CREATE_DATABASE_URL 和 ADMIN_ACCOUNT_STATUS_ENABLED、ADMIN_ACCOUNT_STATUS_DATABASE_URL 两套默认关闭的权限。
- POST /api/auth/admin-accounts 仅接受 name、account，去除首尾空格，1–128 个可打印字符。登录名按现有数据库唯一约束比较，含停用账号。201 返回 admin_account_id、role、role_version、temporary_password 和 expires_at。首次登录凭据只展示一次，不记录响应正文，按原临时密码流程改密。不得提交学员 ID、角色或指定密码。
- PATCH /api/auth/admin-accounts/{id}/status 接受 status（active 或 disabled）和 expected_role_version（取自详情）。200 仅返回 status 和 role_version。禁止本人和超级管理员目标。启用不改变原密码、到期时间和尝试次数。
- 401 登录无效，403 权限或来源受限，404 目标缺失，409 重复账号、状态或版本冲突，422 输入错误，503 写入未开启或事务不可用。旧任免接口仍限 local 模式。

## 回归测试

先完成 `uv sync --locked`。仓库包含数据库集成用例，执行完整单元测试也需 PostgreSQL 工具，请核对输出中的跳过项。

仅在独立测试工作树和隔离环境运行。不要继承在用数据库或生产凭据。

~~~bash
uv run --locked python tests/check_api_contract.py
uv run --locked python -m unittest discover -s tests -p 'test_*.py'
uv run --locked python tests/run_regression.py --help
uv run --locked python tests/run_regression.py
~~~

契约检查以默认应用配置核对 OpenAPI 和路由注册顺序。隔离回归使用临时 PostgreSQL，本地默认工具路径为 `/usr/lib/postgresql/18/bin`，可通过 `PG_BIN` 覆盖。CI 默认使用 PostgreSQL 16。可在命令末尾加场景名，例如 `password_reset`，或用 `--help` 查看全部可选场景。

### 如何解释测试结果

- 在非 root 的独立工作区运行数据库场景。完整回归中的部分脚本还会访问同级 `szumiee-service-api` 及其 Python 环境。只克隆管理 API 时先跑契约检查，用 `--help` 选择具备前提的场景，单列未运行项。
- [GitHub Actions](.github/workflows/api-regression.yml) 使用原版回归入口。上次本地验收单元测试 57/57，原版数据库测试 28/33；单独适配的隔离对照为 33/33。对照夹具和运行器未包含在本仓库，不能据此推断新环境或 CI 全绿。
- 原版五个差异分别是 `admin_appointments` 的角色及改密字段、`certification_commands` 和 `manual_awards` 的共享认证夹具、`password_reset` 的版本和审计口径、`course_confirmations` 的旧学员端读取口径。人工授级与徽章颁发是两条业务链。若出现新错误，应先按失败位置核实，不直接归为历史差异。
- 异步任务专项脚本独立于上述 33 组。部分用例要求仅有回环网络的沙箱和独立 Redis 程序，见 [tasks_fixture.py](tests/tasks_fixture.py)。不要在日常运行环境绕过隔离检查。

## Python 规范审计

~~~bash
uv run --locked python scripts/check_code_style.py --summary
uv run --locked python scripts/check_code_style.py --check scripts/check_code_style.py
~~~

扫描 `app/`、`migrations/`、`scripts/`、`tests/` 中已跟踪或未被 Git 忽略的 `.py` 文件。默认打印路径、行号和改法。`--summary` 仅输出统计和最长文件，`--check` 有命中时退出 1。提供仓库相对文件路径可缩小范围。语法错误在普通扫描中也返回非零。
>>>>>>> 3d31cbd1b2bda70336a25a5061ddb8332d488533

## 提交前检查

在各自仓库根目录核对当前工作树和实际暂存内容。尤其留意新增文件、已删除的旧路径、锁文件及迁移或测试夹具。两个仓库分别记录对应的提交版本，便于同伴复现联调组合。

```bash
git status --short --untracked-files=all
git diff --stat
git diff --cached --stat
git diff --cached --check
```

<<<<<<< HEAD
- 提交源文件、测试夹具、静态资源和锁文件。排除 \`.next/\`、\`node_modules/\`、浏览器报告、测试输出及本机配置。
- 当前 [忽略规则](.gitignore) 覆盖 \`*.local\`，但普通 \`.env\`、\`.env.production\` 等文件不会被自动排除。使用进程环境变量或本地 \`.env.local\`，上传前核查实际文件列表。
- 公开仓库前另行确认原型、截图、字段表和工作簿样例的共享范围。原型中包含账号与明文密码字段，未经核实和脱敏不得公开发布。业务配置、数据库及服务凭据不随前端分发。
=======
- 应包含 `app/tasks/`、`scripts/admin_tasks.py`、迁移及回退脚本、同版契约快照、测试、`uv.lock` 和经过脱敏检查的 `.env.example`。保留包目录内的源码文件，即使其中没有 `__init__.py`。
- 核对 [忽略规则](.gitignore) 与实际暂存内容。禁止上传 `.env`、`.venv/`、`.local/`、数据库转储、导出文件、任务产物、会话或日志。历史迁移资料和业务样例在公开前需确认共享范围。
>>>>>>> 3d31cbd1b2bda70336a25a5061ddb8332d488533

## 在原电脑运行 5175 联调版

<details>
<summary>仅供原机维护人员查看，其他开发者无需执行</summary>


Windows 负责启动，应用和 PostgreSQL 在 WSL 2 的 Ubuntu 内运行。工作区为 `~/projects/卓工平台/`。本机已有环境请优先用这一节，不用重新安装、迁移或初始化账号。

|组件|位置|访问关系|
|---|---|---|
|管理 Web|admin-frontend|浏览器 → 5175 → 8001|
|管理 API|admin-backend|8001 → 55437 业务库与认证库|
|现有学员端|szumiee-service-web、szumiee-service-api|5176 → 8002 → 55437 业务库|
|本地联调实例|admin-integration-database|业务库 zhuogong_5175_integration，认证库 admin5175_integration_auth|

在 **Windows PowerShell** 检查状态。脚本位于开发资料目录，依赖原机路径、已构建的前端、虚拟环境和专用本地配置。

```powershell
$control = 'E:\管理员后台开发\管理员后台前端开发\04_正式前端开发\完善\20_55437真实数据联调\02_运行维护\管理联调.ps1'
& $control -Action status
```

1. 若显示 `55437 ready` 和四个服务端口，直接打开[管理员登录页](http://127.0.0.1:5175/login)。使用已授权的管理员账号，学员账号不能通用。
2. 服务未启动时，先核实实例、端口和工作目录。确认后双击桌面「管理员后台 5175」，或执行 `& $control -Action start`。启动器会按需拉起两侧应用。配置校验失败时请先查明原因。
3. 关闭浏览器不会停服。确认无人共用后才可执行 `& $control -Action stop`，该操作影响四个应用。

不要在运行目录原地重装依赖或并行启动第二套进程。保留 5174 对照环境，不向 55435、55436、55437 或云端共享库试写。换机需另行交接工作树、配置和数据，仓库本身不含这套启动环境。

</details>
<<<<<<< HEAD
=======


原机受管 API 的工作目录为 `admin-integration-database/runtime/admin`，通过 `--app-dir` 指向源码。直接从仓库启动会读取不同位置的配置。
>>>>>>> 3d31cbd1b2bda70336a25a5061ddb8332d488533
