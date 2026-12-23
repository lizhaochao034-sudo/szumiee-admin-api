# 综合管理后台 API 接口文档 0.6


> 第 48 项。本文的业务管理员包括 shared 模式下在任的两种管理员和 local 模式下的超级管理员。成员、座位、学习及资料的具体操作仍检查业务条件、数据归属和写入配置。登录与每次受保护请求校验停用状态和会话权限版本。管理员密码重置与旧 local 任免单独授权。

- 项目：卓工平台综合管理后台
- 版本日期：2026-12-07；2026-12-14 增补就绪检查，校准 79 助教任命必填项。
- 2026-12-19 更新 WSL 5175 版的[写入能力](#write-capabilities)、课程创建、路线候选、成员开户与历史任务保护。
- 来源：项目交付目录中的《综合管理后台_API接口文档0.6.docx》

<a id="v104-local"></a>

## V1.0.4 本地实现增量

以下增量覆盖下文 0.6 对应条目的旧口径。当前机器契约见 [OpenAPI 快照](tests/openapi_baseline.json)。

| 界面 | 方法和路径 | 变更 |
|---|---|---|
| 概览 | GET /api/auth/overview | 增 camp_active_students、school_students、certification_pending。认证无读取权限可返回不可用，其他基础统计继续返回。训练营名单入口展示该年度参与者，卡片另区分在训人数。新增可空 `active_association_assistants`、`active_camp_assistants`。在任总数按账号去重并包含待分配人员。 |
| 成员 | GET /api/auth/members 及成员详情 | 列表增 grade、department、identity、association_status 筛选和 matched_count；训练营成员部门按参营年份推导，身份包含训练营组长。详情增 department_duties、camp_years、association_status。 |
| 训练营 | GET /api/auth/organizations/{organization_id} | 增 q、grade、camp_role、training_status，并回传 active_count、school_count、matched_count 及行上的账号和职责。组长名单增姓名与账号。 |
| 助教 | GET /api/auth/teaching-assistants | 增 school、type（association 或 camp）、year（四位正式任命年度），回传域内汇总及账号、部门、年级、类型和年度。历史任期缺年度时不会命中年度筛选。`assignment_type`（`association` 或 `camp`）筛现行分工，`type` 筛任命类别。可选 `classroom_id` 和 `grade` 长度 1–256，分别匹配在任助教最新分工的教室或负责年级，可与其他筛选组合。无匹配返回空页，所选分工来源缺失或不可读时返回 503。 |
| 课程库 | GET /api/auth/learning/courses | 列表项新增 `latest_version_number`，无发布记录或缺版本表时为空。 |
| 课程库 | POST /api/auth/learning/courses/{course_id}/copy | 同源业务管理员及课程版本写入配置，按已登录管理员登记创建者。无请求体，201 返回新草稿。优先复制当前草稿，否则复制最近发布内容。课程、章节、任务使用新 ID，保留期次和资料引用。首次发布在同一事务激活副本并生成 v1。权限、源不存在、冲突或写入不可用分别返回 403、404、409、503。 |
| 课程库 | PATCH /api/auth/learning/courses/{course_id}/availability | 按更新时间版本停用或恢复课程。详见[图 3-3 课程停用与恢复](#图-3-3-课程停用与恢复)。 |
| 管理员 | GET 管理员列表及详情 | 已登录普通管理员可读取。 |
| 认证 | GET /api/auth/certification/applications 及申请详情 | 清单增 q，姓名、登录账号及账号 ID 不区分大小写的字面包含。清单和详情增 username、reviewer_name。清单增 pending_total，按已提交且待处理的申请计数，不随筛选变化。 |
| 资料 | GET /api/auth/library/files/{file_id} | [文件详情](#_ApiHead68)新增可空 course_usages，业务管理员可查看课程草稿和历史发布的固定资料引用。 |
| 资料 | POST /api/auth/library/files | 创建的 multipart 增 description，最多 2000 字，同事务保存。替换请求拒绝该字段。文件上限 10 MiB。 |
| 徽章 | GET /api/auth/badges | 增 badge_total、award_total，列表项增 awarded_count。 |
| 徽章 | GET /api/auth/badges/{badge_id}/awarded-owners | 重复传入 1–100 个 account_ids，返回其中已获该徽章的账号 ID。 |
| 徽章 | GET /api/auth/badge-awards | 增 q，按徽章名、姓名、登录账号做字面包含搜索。流水增可空 badge_name、owner_name、username、operator_name。 |
| 座位 | GET /api/auth/seating/camps 和 GET /api/auth/seating/members/{account_id}/camps | 从 zg.account.camp_periods 返回年度列表 years。 |
| 座位 | GET /api/auth/seating/camps/{camp_year}/schools 及 /members | 学校清单返回 schools，元素可空。成员列表加 school_missing，默认 false，与具体 school 互斥，冲突返回 422。 |
| 座位 | POST /api/auth/seating/layout-imports/sheets | 业务管理员与可信 Origin，上传 Excel 后返回 sheets，只解析文件。旧导入预览加强名称长度及公式检验。 |
| 座位 | PATCH /api/auth/seating/classrooms/{classroom_id}/layout | add_seat 增严格布尔 is_active，默认 true。 |
| 学习 | GET /api/auth/learning/progress/released-course-stats | 可选 route_id、school。课程应学按已发布路线内在训学员计算，在学及完成匹配固化报名版本。顶层 learning 按账号去重且不受学校过滤。版本不可解析时，对应进度字段为 null。 |
| 学习 | GET /api/auth/learning/progress/released-course-audit | 管理员只读。必填 route_id、course_id、version_id（UUID），school 可选。与课程卡共用统计范围，按账号 ID 去重。发布范围不匹配时返回 404。 |
| 学习 | POST、PUT 章节任务及 PUT 课程草稿 | estimated_minutes 必须提供，接受 null 或 1–1440 的严格整数，null 按现有存储用 0 表示。 |
| 学习 | GET /api/auth/learning/progress/students/{student_id} | courses[] 增 version、versionId，历史未绑版本可为空。教师确认复用既有 #81，个人 CSV 在 Web 生成。 |
| 训练营 | GET /api/auth/camps/{camp_year}/leader-candidates | 按姓名或登录账号搜索本期已编组在训成员。q 最长 120，offset 默认 0，limit 默认 20、最大 100。返回 items（account_id、username、name、group_id）及 next_offset。期次不存在返回 404，来源缺失返回 503。 |
| 训练营 | POST /api/auth/camps/{camp_year}/leader-changes | 沿用原请求体。任命时在事务内复核账户级在训状态和同年度同小组归属。已退出培训的现任可撤销，每组一人。 |
| 资料（图 3-35） | GET /api/auth/library/folders 及 GET /api/auth/library/folders/{folder_id}/path | 目录列表每项和路径末项附直接内容计数。详见[图 3-35 资料目录计数](#图-3-35-资料目录计数)。 |
| 徽章 | POST /api/auth/badges、PATCH /api/auth/badges/{badge_id} | 名称 1–40 字、介绍最多 500 字，超限为 422。历史超长文本保留，修改其他字段时可省略原文本。 |
| 学习路线 | 路线详情及批量保存草稿 | 路线课程项增加可空 course_version_id，回读另有 course_version_number。显式选版复用已发布课程版本，历史引用保持兼容。 |
| 通知 | GET /api/auth/notifications | 列表增可空 sender_name，取当前管理员显示名。表列或权限不足时返回 null，界面显示 sender_id。 |
| 通知 | GET /api/auth/notifications/{message_id}/recipients | 按 offset、limit 分页读取实际收件人，返回 items（account_id、name、is_read、is_deleted）和 next_offset。不存在返回 404，limit 默认 20、最大 100。 |
| 认证 | POST /api/auth/certification/manual-awards/batch、/batch/preview | 批量人工授级单批 1–50 人，等级与依据按批统一填写、受管证书按人绑定。预览只返回逐人资格不写入；提交在单事务内重新校验并整体入库，逐人失败时返回该人的 account\_id 与原因。同操作者同一幂等键同参重试回放原回执，异参返回 409。 |
| 助教 | GET /api/auth/teaching-assistants/options | 新增分配弹窗的选项来源：负责年级、正式已发布课程编号到名称、训练营年度到教室映射。共享学习库不可读时返回 503。 |

### 响应口径与权限

- 概览 certification_pending 按已提交、部长已初审的申请 ID 去重。缺表或无相应 SELECT 时标记不可用。school_students 按当前接口范围返回逐校在训人数，空集合返回 []。
- 成员 GET/PATCH 详情还返回 current_course 和 camp_groups（year、name、is_leader）。助教 statistics 含 total、association、camp、schools。组织小组回传组长姓名与登录账号。
- 管理员列表及详情路径为 GET /api/auth/admin-accounts 和 GET /api/auth/admin-accounts/{admin_account_id}，任免和后台重置维持超管权限。
- 徽章颁发写入响应和通知发送请求沿用原定义。资料元数据单字段上限另见 OpenAPI。

### 图 3-3 课程停用与恢复

`PATCH /api/auth/learning/courses/{course_id}/availability` 使用管理员会话 Cookie 与可信 `Origin`。仅 `super_admin` 可调用，复用课程版本写入开关及连接，无需创建人映射。

请求示例 `{"disabled":true,"expected_updated_at":"2026-12-01T00:00:00Z"}`。`disabled` 必须为 JSON 布尔值。`expected_updated_at` 原样提交课程目录、详情或上次成功响应中的 `updated_at`，保留时区和小数秒。

成功时返回 HTTP 200，例如 `{"course_id":"camp/a","status":"disabled","updated_at":"2026-12-01T01:00:00.123456Z"}`。恢复时传 `false`，返回原业务状态（例如 `draft` 或 `active`）。时间匹配且已达到目标状态时返回当前值。目录和详情回读有效状态及并发时间，草稿正文、草稿版本和已发布快照保持原值。

| HTTP 状态 | 触发条件与调用方动作 |
|---|---|
| 401 / 403 | 会话失效时重新登录。角色或请求来源无权时停止写入。 |
| 404 | 课程不存在，刷新目录。 |
| 409 | 并发版本过期，返回 `{"detail":"课程已更新，请刷新后重新确认"}`。重新读取课程，由用户确认后用新时间提交。 |
| 422 | 请求体或路径编号校验失败，修正请求。 |
| 503 | 写开关、连接、迁移或权限不可用，保持当前显示状态。 |

`GET /api/auth/learning/capabilities` 的可选布尔字段 `can_manage_course_availability` 只在业务管理员、课程版本写配置及课程读写连接上的迁移和列权限均满足时返回 `true`。未返回该字段时按不可用处理，写入接口仍会检查权限及事务条件。

路线草稿禁止新加或移动停用课程，也禁止更换停用课程的固定版本（422）。既有同阶段、同版本引用可保留或移除。含停用课程的路线重新发布及单独发布停用课程均返回 409。历史路线发布快照可继续读取。

本轮在独立 Unix socket PostgreSQL 测试。共享库部署前需审核[迁移提案](migrations/shared/admin_course_availability.sql)、核对表触发器及为管理端读取、路线写入和课程版本写入角色配置相应列权限。课程删除待单独核对依赖。


## 目录

- [1. 接口设计原则](#section-1)
- [2. 技术选择与接入环境](#section-2)
- [3. 数据接口及规范](#section-3)
- [3.1 接口总表](#section-3-1)
- [3.2 逐接口契约](#section-3-2)
- [01–05 运行、会话与能力](#section-01-05)
- [06–13 学习路线](#section-06-13)
- [14–19 课程与任务](#section-14-19)
- [20–23 大作业](#section-20-23)
- [24–26 学习进度与发布预览](#section-24-26)
- [27–30 成员与管理员目录](#section-27-30)
- [31–38 通知与徽章](#section-31-38)
- [39–48 座位管理](#section-39-48)
- [49–57 资料库](#section-49-57)
- [58–61 课程版本](#section-58-61)
- [62–69 助教、概览、个人与认证目录](#section-62-69)
- [70–81 路线、组织与人员维护](#section-70-81)
- [82–90 认证、开户、任免与徽章图标](#section-82-90)
- [91–93 P01 密码重置与首次改密](#section-91-93)
- [3.3 业务接口详述](#section-3-3)
- [附录 A　请求与响应模型](#appendix-models)

<a id="section-1"></a>
## 1. 接口设计原则

0.6 版覆盖管理 API 的 76 条路径及 93 项操作。实现依据为 szumiee-admin-api 当前工作区（HEAD 97cf43d，含本期本地改动）。接口清单已比对应用生成的 OpenAPI，运行规则补充自路由、权限依赖与业务代码。下文联调记录引用已有测试，目标部署环境仍需验收。

<a id="section-2"></a>
## 2. 技术选择与接入环境

WSL 验证版管理员 Web 为 `http://127.0.0.1:5175`，FastAPI 为 `http://127.0.0.1:8001`。Web 通过同源代理请求 `/api` 下的相对路径，使用 `credentials: same-origin`。运维检查 `/health`、`/ready` 和 `/openapi.json` 可直连 8001。Windows 旧版 5174 使用独立的 8074 后端。培养 API 为另一套服务。

管理端登录设置 admin\_session，Path=/api/auth，HttpOnly，SameSite=Lax，Max-Age=1800，Secure 由环境配置。登录、退出和各接口注明需校验来源的操作要求恰好一个已配置的可信 Origin。受保护响应带 Cache-Control: no-store。Identity 为 {id, name, role}，角色为 admin 或 super\_admin。

默认使用 JSON。上传由浏览器生成 multipart boundary。下载按二进制附件处理。204 不读 JSON。路径 ID 按路径段编码。通常 `offset` 为 0–1000000，`limit` 为 1–100。#10 候选搜索最大偏移量为 100000。分页始终使用服务端返回的 `next_offset`，为 `null` 时结束。

请求格式错误典型响应为 HTTP 422 和 {"detail":"请求格式无效"}，业务校验也使用字符串 detail。401 需重新登录，403 核对来源、角色或开关，404 核对对象及归属，409 刷新并处理版本或关联冲突，413/415 调整文件或媒体类型，503 等待依赖恢复。写入超时先回读资源，再决定是否重试。

字段、约束和路由以 [OpenAPI 快照](./tests/openapi_baseline.json) 与 [注册顺序](./tests/route_order_baseline.json) 核对。业务组合条件见第 3.3 节。历史交付报告只代表原验证环境。

### 证据口径

隔离真实联调注明调用端、数据库与浏览器是否真实。模拟、单位或模块回归按各条证据注明。所有条目均列目标环境复测条件。部分跨端证据只覆盖所列环节。

<a id="section-3"></a>
## 3. 数据接口及规范

<a id="section-3-1"></a>
### 3.1 接口总表

编号沿用交付基线。逐项见 3.2，业务权限、开关和字段联动见 3.3。

#### 01–05  运行、会话与能力

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| 运维 | `GET /ready` | 无鉴权、无参数 | 200 `{"status":"ready"}` 或 503 `{"status":"not_ready"}` | 就绪检查；503 暂停上线 | 认证迁移版本、核心表与已启用依赖（不试写） |
| [01](#_ApiHead8) | `GET /health` | — | 200 status=ok | 运维存活检查 | 应用进程 |
| [02](#_ApiHead9) | `POST /api/auth/login` | JSON account、password | 200 Identity 并设置 Cookie，或返回 ChangeRequired 并转首次改密流程 | 管理员登录 | 管理员账号、会话 |
| [03](#_ApiHead10) | `GET /api/auth/me` | 会话 Cookie | 200 Profile（含 `write_capabilities`） | 恢复登录状态和本人资料 | 管理员账号、会话和本人资料 |
| [04](#_ApiHead11) | `POST /api/auth/logout` | 可信来源；Cookie 可缺省 | 204 空正文 | 退出 | 会话 |
| [05](#_ApiHead12) | `GET /api/auth/learning/capabilities` | — | 200 [LearningCapabilities](#write-capabilities) | 学习管理入口启用 | 管理员角色及环境配置 |

#### 06–26  学习路线、课程、大作业与进度

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [06](#_ApiHead14) | `GET /api/auth/learning/routes` | offset=0、limit=30 | 200 路线分页 | 学习路线列表 | 路线和课程关联 |
| [07](#_ApiHead15) | `POST /api/auth/learning/routes` | name、description?、period、stages? | 201 RouteDetail | 新增路线 | 路线及阶段、课程关联 |
| [08](#_ApiHead16) | `GET /api/auth/learning/routes/{route_id}` | route\_id | 200 RouteDetail | 路线详情 | 路线及阶段、课程关联 |
| [09](#_ApiHead17) | `PUT /api/auth/learning/routes/{route_id}/draft` | 草稿字段、expected\_updated\_at | 200 RouteDetail | 保存路线草稿 | 路线及阶段、课程关联 |
| [10](#_ApiHead18) | `GET /api/auth/learning/students` | q 默认空、offset=0、limit=100 | 200 {students, next_offset} | 分配路线候选搜索 | 账号、登录绑定、路线 |
| [11](#_ApiHead19) | `GET /api/auth/learning/routes/{route_id}/recipients` | route\_id | 200 Distribution | 查看分发名单 | 账号路线归属及发布快照 |
| [12](#_ApiHead20) | `PUT /api/auth/learning/routes/{route_id}/recipients` | student\_ids、expected\_revision、expected\_assignments | 200 Distribution | 保存分发名单 | 账号路线归属及发布快照 |
| [13](#_ApiHead21) | `POST /api/auth/learning/routes/{route_id}/publish` | expected\_updated\_at、expected\_revision | 200 Distribution | 发布路线 | 发布快照 |
| [14](#_ApiHead23) | `GET /api/auth/learning/courses` | offset=0、limit=30 | 200 课程分页 | 课程库 | 课程及章节 |
| [15](#_ApiHead24) | `POST /api/auth/learning/courses` | name、description?、level、period、chapters?、require_course_version?、client_request_id? | 201 CourseCreated | 创建课程 | 课程、期次及章节 |
| [16](#_ApiHead25) | `GET /api/auth/learning/courses/{course_id}` | course\_id | 200 CourseDetail | 课程详情 | 课程、章节、任务和资料 |
| [17](#_ApiHead26) | `POST /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks` | task\_id、任务编辑字段 | 201 Task | 新增章节任务 | 任务定义 |
| [18](#_ApiHead27) | `PUT /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks/{task_id}` | 任务编辑字段、expected\_revision | 200 Task | 编辑章节任务 | 任务定义 |
| [19](#_ApiHead28) | `DELETE /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks/{task_id}` | JSON expected\_revision | 204 空正文 | 删除章节任务 | 任务、进度和待办引用 |
| [20](#_ApiHead30) | `GET /api/auth/learning/courses/{course_id}/assignments` | course\_id | 200 {items, can\_write} | 课程大作业列表 | 作业定义及文件 |
| [21](#_ApiHead31) | `POST /api/auth/learning/courses/{course_id}/assignments` | multipart name、requirement\_pdf，选填简介和附件 | 201 Assignment | 新增大作业 | 作业定义及文件 |
| [22](#_ApiHead32) | `PUT /api/auth/learning/courses/{course_id}/assignments/{assignment_id}` | multipart name、revision，选填简介和附件变更 | 200 Assignment | 编辑大作业 | 作业定义及文件 |
| [23](#_ApiHead33) | `GET /api/auth/learning/courses/{course_id}/assignments/{assignment_id}/files/{file_id}/download` | 三个路径 ID | 200 二进制附件 | 大作业文件下载 | 作业文件字节 |
| [24](#_ApiHead35) | `GET /api/auth/learning/progress/students` | q、route\_id?、offset=0、limit=50 | 200 RosterPage | 学习情况名单 | 成员档案、选课及任务进度 |
| [25](#_ApiHead36) | `GET /api/auth/learning/progress/students/{student_id}` | student\_id | 200 StudentDetail | 学员详情、动态、徽章 | 报名、章节开放、任务进度和徽章 |
| [26](#_ApiHead116) | `GET /api/auth/learning/routes/{route_id}/release` | route\_id | 200 RouteRelease | 已发布预览 | zg.learning\_route\_release |

#### 27–38  成员、后台账号、通知与徽章

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [27](#_ApiHead39) | `GET /api/auth/members` | q、school?、grade?、department?、identity?、association\_status?、training\_status?、offset=0、limit=20 | 200 成员摘要分页 | 成员名单、通用选人 | account、member\_identity、account\_term、admin\_association\_membership |
| [28a](#_ApiHead40a) | `PATCH /api/auth/members/{account_id}/association-status` | status、expected\_revision | 200 MemberDetail | 修改协会成员状态 | admin\_association\_membership |
| [28](#_ApiHead40) | `GET /api/auth/members/{account_id}` | account\_id | 200 MemberDetail | 成员档案 | 同上 |
| [29](#_ApiHead41) | `GET /api/auth/admin-accounts` | q?、role?、status?、offset、limit | 200 后台账号摘要分页 | 后台账号名单 | 当前认证账号表 |
| [30](#_ApiHead42) | `GET /api/auth/admin-accounts/{admin_account_id}` | admin\_account\_id | 200 AdminAccountDetail | 后台账号详情 | 同上 |
| [31](#_ApiHead44) | `GET /api/auth/notifications` | kind?、status?、offset、limit | 200 发送历史分页 | 通知管理 | message、通知扩展 |
| [32](#_ApiHead45) | `POST /api/auth/notifications/recipients/preview` | Audience | 200 接收人预览 | 通知选人 | 成员档案及任期 |
| [33](#_ApiHead46) | `POST /api/auth/notifications` | Send | 201 发送结果 | 通知及助教任务 | message、received\_message、通知扩展 |
| [34](#_ApiHead47) | `GET /api/auth/badges` | type?、status?、q?、offset、limit | 200 徽章分页 | 徽章管理 | badge、徽章扩展 |
| [35](#_ApiHead48) | `POST /api/auth/badges` | CreateBadge | 201 徽章定义 | 新增徽章 | badge、徽章扩展 |
| [36](#_ApiHead49) | `PATCH /api/auth/badges/{badge_id}` | badge\_id、PatchBadge | 200 徽章定义 | 修改或停用徽章 | 同上 |
| [37](#_ApiHead50) | `POST /api/auth/badges/{badge_id}/awards` | badge\_id、AwardBody | 201 颁发结果 | 批量颁发 | badge\_award、徽章扩展 |
| [38](#_ApiHead51) | `GET /api/auth/badge-awards` | badge\_id?、account\_id?、awarded\_from?、awarded\_before?、offset、limit | 200 颁发流水分页 | 颁发历史 | badge\_award、徽章扩展 |

#### 39–48  座位管理

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [39](#_ApiHead53) | `GET /api/auth/seating/classrooms` | 无 | 200 {items:\[{classroom\_id,name,has\_layout}\]}，has\_layout 由已确认布局派生。 | 教室列表 | 教室、年度成员、座位扩展 |
| [40](#_ApiHead54) | `GET /api/auth/seating/classrooms/{classroom_id}/layout` | 查询参数 camp\_year | 200 {classroom\_id,name,cells,seat\_count,assigned\_count,layout\_revision}。待补布局时 cells=\[\]，数量为 0，版本为 null。 | 教室座位图 | 教室、年度成员、座位扩展 |
| [41](#_ApiHead55) | `GET /api/auth/seating/camps/{camp_year}/members` | 可选 q,school,offset,limit | 200 {items,next\_offset}，成员项含 account\_id,username,name,school,seat\_assignment。 | 候选成员 | 教室、年度成员、座位扩展 |
| [42](#_ApiHead56) | `GET /api/auth/seating/camps/{camp_year}/members/{account_id}/seat` | 路径参数 | 200 {seat\_assignment}。成员详情可复用同一查询。 | 成员座位 | 教室、年度成员、座位扩展 |
| [43](#_ApiHead57) | `PUT /api/auth/seating/camps/{camp_year}/members/{account_id}/seat` | seat\_id、两个预期状态 | 200 {changes:\[{account\_id,seat\_assignment}\]}，含所有受影响成员。 | 分配或换座 | 教室、年度成员、座位扩展 |
| [44](#_ApiHead58) | `DELETE /api/auth/seating/camps/{camp_year}/members/{account_id}/seat` | 查询参数 expected\_seat\_id，必填 | 204。当前座位与所传 ID 不符返回 409。 | 清空座位 | 教室、年度成员、座位扩展 |
| [45](#_ApiHead59) | `PATCH /api/auth/seating/classrooms/{classroom_id}/layout` | {expected\_layout\_revision,changes} | 200 {classroom\_id,cells,layout\_revision}。 | 编辑布局 | 教室、年度成员、座位扩展 |
| [46](#_ApiHead60) | `GET /api/auth/seating/layout-imports/template` | 无 | 200 XLSX 文件，含下载文件名。 | 下载模板 | 教室、年度成员、座位扩展 |
| [47](#_ApiHead61) | `POST /api/auth/seating/layout-imports/preview` | multipart file,sheet\_name，目标教室或新教室名称 | 200 {cells,seat\_count,errors,preview\_id}。 | 导入预览 | 教室、年度成员、座位扩展 |
| [48](#_ApiHead62) | `POST /api/auth/seating/layout-imports/confirm` | {preview\_id} | 201 {classroom\_id,seat\_count}。 | 确认导入 | 教室、年度成员、座位扩展 |

#### 49–57  资料库

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [49](#_ApiHead64) | `GET /api/auth/library/folders` | parent\_id?、kind?、include\_archived?、offset?、limit? | 200 FolderPage，每项含计数 | 图 3-35 目录列表 | 资料目录、资料文件 |
| [增量](#图-3-35-资料目录计数) | `GET /api/auth/library/folders/{folder_id}/path` | folder\_id（UUID） | 200 从根到目标的数组，仅末项含计数 | 图 3-35 目录路径 | 资料目录、资料文件 |
| [50](#_ApiHead65) | `POST /api/auth/library/folders` | parent\_id?、kind、name | 201 新目录 | 创建目录 | 资料目录 |
| [51](#_ApiHead66) | `PATCH /api/auth/library/folders/{folder_id}` | expected\_version、parent\_id?、name?、archived? | 200 更新后的目录 | 移动、改名、归档或恢复 | 资料目录，活跃文件引用 |
| [52](#_ApiHead67) | `GET /api/auth/library/files` | folder\_id?、root\_only?、q?、purpose?、category?、include\_references?、offset?、limit? | 200 文件分页 | 资料列表 | 资料文件和引用 |
| [53](#_ApiHead68) | `GET /api/auth/library/files/{file_id}` | file\_id | 200 资料详情、可见引用与可空 course_usages | 文件详情 | 资料文件、引用和课程固定绑定 |
| [54](#_ApiHead69) | `POST /api/auth/library/files` | multipart file、purpose、folder\_id?、title?、replace\_file\_id?、expected\_version? | 201 文件详情 | 上传或替换文件 | 资料文件及内容版本 |
| [55](#_ApiHead70) | `PATCH /api/auth/library/files/{file_id}` | expected\_version、title?、category?、description?、folder\_id?、add\_references?、remove\_references? | 200 文件详情 | 更新文件与引用 | 资料文件和引用 |
| [56](#_ApiHead71) | `GET /api/auth/library/files/{file_id}/content` | disposition?、content\_version? | 200 二进制内容 | 预览或下载 | 资料内容版本 |
| [57](#_ApiHead72) | `DELETE /api/auth/library/files/{file_id}` | expected\_version | 200 归档结果 | 归档资料 | 文件及引用 |

#### 58–61  课程版本

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [58](#_ApiHead74) | `PUT /api/auth/learning/courses/{course_id}/draft` | expected\_revision、课程草稿正文 | 200 更新后的草稿和 draft\_revision | 保存课程草稿 | 课程、章节及任务 |
| [59](#_ApiHead75) | `GET /api/auth/learning/courses/{course_id}/versions` | offset?、limit? | 200 发布版本分页 | 发布历史 | 课程发布快照 |
| [60](#_ApiHead76) | `POST /api/auth/learning/courses/{course_id}/versions` | expected\_revision、release\_notes? | 201 已发布版本摘要 | 发布课程 | 课程发布快照 |
| [61](#_ApiHead77) | `GET /api/auth/learning/courses/{course_id}/versions/{version_id}` | course\_id、version\_id | 200 发布版本与快照正文 | 查看已发布课程 | 课程发布快照 |

#### 62–74  助教、概览、成员、认证与组织

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [62](#_ApiHead79) | `GET /api/auth/teaching-assistants` | state?、q?、account\_id?、assistant\_id?、course\_id?、school?、type?、year?、assignment\_type?、classroom\_id?、grade?、offset?、limit? | 200 助教任期分页及分类计数 | 查助教与分工 | account\_term、teaching\_assignment |
| [63](#_ApiHead80) | `GET /api/auth/overview` | school?、camp\_year? | 200 Overview | 协会概览 | 成员、任期、获证与实时任务统计 |
| [64](#_ApiHead81) | `PATCH /api/auth/me` | name?、contact?、avatar\_file\_id? | 200 Profile（含 `write_capabilities`） | 保存本人资料 | 本端认证库、头像资料 |
| [65](#_ApiHead82) | `PATCH /api/auth/members/{account_id}` | expected\_revision、name?、school?、major?、grade?、student\_number? | 200 MemberDetail | 编辑成员档案 | account.personal |
| [66](#_ApiHead83) | `POST /api/auth/members/training-status-changes` | account\_ids、target\_status | 200 TrainingBatch | 批量调整培训状态 | account.personal、account\_term |
| [67](#_ApiHead84) | `GET /api/auth/certification/applications` | school?、level?、stage?、status?、offset?、limit? | 200 ApplicationPage | 认证审核工作台申请清单 | certification、account.personal |
| [68](#_ApiHead85) | `GET /api/auth/certification/certificates` | account\_id?、level?、status?、offset?、limit? | 200 Page\[Certificate\] | 查询已颁证书元数据 | certification、account.personal |
| [69](#_ApiHead86) | `GET /api/auth/certification/applications/{application_id}` | application\_id | 200 ApplicationDetail | 读取申请状态和审核摘要 | certification、account.personal |
| [70](#_ApiHead88) | `POST /api/auth/learning/routes/{route_id}/archive` | expected\_updated\_at、reason | 200 ArchiveResult | 归档路线并记录原因 | route、admin\_route\_archive |
| [71](#_ApiHead89) | `POST /api/auth/learning/route-match-feedback` | route\_id、student\_id、reason | 201 FeedbackResult | 登记路线错配 | account\_term、admin\_route\_match\_feedback |
| [72](#_ApiHead90) | `POST /api/auth/learning/route-matches/preview` | student\_ids、candidates | 200 Preview | 按样本试算路线匹配 | route、account.personal、account\_term |
| [73](#_ApiHead91) | `GET /api/auth/organizations` | kind?、camp\_year? | 200 OrganizationDirectory | 查询部门与训练营索引 | 账号职务部门、参营期次 |
| [74](#_ApiHead92) | `GET /api/auth/organizations/{organization_id}` | organization\_id、school?、offset?、limit? | 200 OrganizationDetail，名单含可空年级 | 查询组织和分页名单 | 账号档案、当前部门任期 |

#### 75–90  课程确认、人员维护、终审与证书

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [75](#_ApiHead93) | `GET /api/auth/learning/progress/course-summary` | school?、route\_id?、version\_id?、camp\_year?、offset?、limit? | 200 CourseSummaryPage | 课程或集体学习报告预览 | 选课完成记录、版本绑定、账号档案 |
| [76](#_ApiHead94) | `PATCH /api/auth/departments/{department_id}/members` | expected\_revision、changes | 200 DepartmentBatchResult | 批量调整部门成员与职务 | 账号职务部门、account\_term |
| [77](#_ApiHead95) | `POST /api/auth/camps/{camp_year}/leader-changes` | camp\_year、changes | 200 LeaderBatchResult | 批量调整当期训练营小组组长 | 小组、组员与账号参营期次 |
| [78](#_ApiHead96) | `POST /api/auth/teaching-assistant-revocations` | assistant\_ids、reason | 200 RevocationResult | 批量撤销助教任期 | account\_term、teaching\_assignment、撤任流水 |
| [79](#_ApiHead97) | `POST /api/auth/teaching-assistant-appointments` | account\_id、assistant\_type、camp\_year（训练营必填） | 200 AppointmentResult | 任命协会或训练营助教 | account、account\_term、任命流水 |
| [80](#_ApiHead98) | `PUT /api/auth/teaching-assistants/{assistant_id}/assignments` | expected\_revision、course\_ids、route\_ids、grades、classroom\_ids | 200 ScopeResult | 整体保存助教分工 | teaching\_assignment、分工历史 |
| [81](#_ApiHead99) | `POST /api/auth/learning/course-confirmations` | course\_id、version\_id、account\_ids、evidence、idempotency\_key | 200 ConfirmationResult | 教师批量确认课程完成 | course.teacher\_id、enrollment\_data、确认流水 |
| [82](#_ApiHead101) | `POST /api/auth/certification/certificate-exports` | certificate\_ids | 200 ZIP 附件 | 下载已签发 PDF | certification、受管 PDF 目录 |
| [83](#_ApiHead102) | `POST /api/auth/admin-appointments` | items | 201 任命清单 | 由成员档案开通普通后台管理员 | 成员档案、本端认证库 |
| [84](#_ApiHead103) | `DELETE /api/auth/admin-appointments/{admin_account_id}` | admin\_account\_id | 200 撤任回执 | 停用管理员并撤销会话 | 本端认证库 |
| [85](#_ApiHead104) | `POST /api/auth/certification/applications/{application_id}/returns` | stage、expected\_status、reason、supplement\_items? | 200 终审回执 | 终审退回并记录补充项 | certification、终审审计 |
| [86](#_ApiHead105) | `POST /api/auth/certification/reviews` | items | 200 逐项结果 | 批量终审确认或驳回 | certification、终审审计 |
| [87](#_ApiHead106) | `POST /api/auth/member-account-imports/preview` | rows、affiliation?、camp_year? | 200 逐行校验结果 | 开户名单预览 | 成员档案、培养账号 |
| [88](#_ApiHead107) | `POST /api/auth/certification/manual-awards` | account\_id、level、evidence、idempotency\_key、certificate\_id | 200 授级回执 | 为有效学员登记最高等级及正式证书 | 学员任期、档案、正式证书、独立授级流水 |
| [89](#_ApiHead108) | `POST /api/auth/member-account-imports/confirm` | preview\_id、idempotency\_key | 200 开户回执 | 确认开通培养账号 | 培养账号、成员档案、学员任期、身份绑定 |
| [90](#_ApiHead109) | `GET /api/auth/badges/{badge_id}/icon` | badge\_id | 200 PNG、JPEG 或 WebP 二进制 | 读取徽章固定的资料图标 | admin\_badge\_icon、admin\_library\_file\_version |

#### 91–93  P01 密码重置与首次改密

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [91](#_ApiHead111) | `POST /api/auth/members/{account_id}/password-reset` | 成员业务 ID、管理员 Cookie、可信 Origin | 200 ResetResult | 成员管理 | 服务账号绑定、凭据、审计 |
| [92](#_ApiHead112) | `POST /api/auth/admin-accounts/{admin_account_id}/password-reset` | 后台账号 ID、超管 Cookie、可信 Origin | 200 ResetResult | 后台账号管理 | 管理员凭据、审计 |
| [93](#_ApiHead113) | `POST /api/auth/password-change` | change\_token、new\_password、可信 Origin | 204 空正文 | 后台首次改密 | 管理员凭据 |

#### 94–96  批量人工授级与助教选项

| 编号 | 方法和路径 | 请求摘要 | 成功响应 | 页面或调用方 | 数据来源 |
| --- | --- | --- | --- | --- | --- |
| [94](#_ApiHead117) | `POST /api/auth/certification/manual-awards/batch/preview` | level、evidence、items、idempotency\_key? | 200 BatchPreview | 批量授级预览 | account、account\_term、certification 只读 |
| [95](#_ApiHead118) | `POST /api/auth/certification/manual-awards/batch` | level、evidence、items、idempotency\_key | 201 BatchReceipt | 批量登记等级与证书 | 学员任期、账号档案、正式证书、独立授级流水 |
| [96](#_ApiHead119) | `GET /api/auth/teaching-assistants/options` | 无请求体 | 200 TutorOptions | 助教分配弹窗 | 共享学习库的账号年级、正式已发布课程、教室 |

#### 现有增量接口索引

沿用历史接口编号。下表补齐总表未单列的 13 项。完整范围为 95 条路径、112 项方法与路径组合，含健康与就绪接口。请求约束、响应结构和状态码见[同版 OpenAPI 快照](tests/openapi_baseline.json)。

| 方法与路径 | 请求要点 | 成功结果 |
|---|---|---|
| `GET /api/auth/badges/{badge_id}/awarded-owners` | 重复传 `account_ids` | 200 已获徽章的账号 ID 数组 |
| `GET /api/auth/camps/{camp_year}/leader-candidates` | `q`、`offset`、`limit` | 200 组长候选分页 |
| `GET /api/auth/learning/progress/released-course-audit` | `route_id`、`course_id`、`version_id`，可选 `school` | 200 课程分组名单 |
| `GET /api/auth/learning/progress/released-course-stats` | 可选 `route_id` 和 `school` | 200 发布课程统计 |
| `GET /api/auth/library/route-archives` | `offset`、`limit` | 200 已归档路线资料分页 |
| `GET /api/auth/notifications/{message_id}/recipients` | `offset`、`limit` | 200 实际收件人分页 |
| `GET /api/auth/seating/camps` | 无请求体 | 200 参营年度 |
| `GET /api/auth/seating/camps/{camp_year}/schools` | `camp_year` | 200 该期院校 |
| `GET /api/auth/seating/members/{account_id}/camps` | `account_id` | 200 成员参营年度 |
| `PATCH /api/auth/learning/courses/{course_id}/availability` | `disabled`、`expected_updated_at` | 200 课程可用状态 |
| `POST /api/auth/learning/courses/{course_id}/copy` | 无请求体 | 201 独立课程草稿 |
| `POST /api/auth/learning/courses/{course_id}/draft/materials` | `expected_revision`、`library_file_id`、`library_content_version`、`name` | 200 课程草稿 |
| `POST /api/auth/seating/layout-imports/sheets` | multipart 文件字段 `file` | 200 工作表名称列表 |

<a id="section-3-2"></a>
### 3.2 逐接口契约

参数与响应表以当前 OpenAPI 为基础，并补列本版复核确认的运行分支。受保护接口还可能因会话失效返回 401。接口的业务条件、写入配置和逐项结果见 §3.3。模型字段见附录 A。响应允许 null 与请求允许省略是不同约束。

<a id="section-01-05"></a>
### 01–05 运行、会话与能力

<a id="_ApiHead8"></a>
#### 01 · 运维存活检查

`GET /health`

验证　真实 HTTP 启动冒烟。

待验收　目标部署健康检查。

权限　公开健康检查。

请求摘要　—

成功行为　200 status=ok

源码入口　app/api/health.py:8 health

处理说明　返回服务进程的存活状态。 Returns: 当前 API 进程的存活标记。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · 字典〈字符串, 字符串〉 | 成功 |

<a id="_ApiHead9"></a>
#### 02 · 管理员登录

`POST /api/auth/login`

验证　隔离真实 HTTP + 管理 Web 会话流程，P01 分支另有隔离回归。

待验收　目标域名 Cookie 和 P01 临时登录页面。

权限　登录凭据与可信 Origin。

请求摘要　JSON account、password

成功行为　200 Identity 并设置 Cookie，或返回 ChangeRequired 并转首次改密流程

接入规则　临时登录返回 {"password\_change\_required":true,"change\_token":"…"}，清除旧管理 Cookie，前端进入本端首次改密页。见 §3.3.34。

源码入口　app/auth/router.py:26 login

处理说明　验证账号密码，写入新会话，并设置本端 Cookie。

请求体　application/json · 必填 · LoginBody

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串，最长 128 | — |
| password | 必填 | 字符串，最长 1024，格式 "password" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Identity 或 ChangeRequired | 成功 |
| 401 | application/json · {detail: 字符串} | 账号或密码错误 |
| 403 | application/json · {detail: 字符串} | 请求来源不受信任 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | application/json · {detail: 字符串} | 认证配置或依赖不可用 |

<a id="_ApiHead10"></a>
#### 03 · 恢复登录状态和本人资料

`GET /api/auth/me`

验证　隔离真实 HTTP + 管理 Web 会话恢复。

待验收　目标浏览器 Cookie 与本人资料回读。

权限　管理会话 Cookie，角色与业务限制参见 3.3。

请求摘要　会话 Cookie

成功行为　200 Profile

源码入口　app/auth/router.py:104 me

处理说明　校验会话并返回当前账号信息及[各模块写入能力](#write-capabilities)。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Profile | 成功 |
| 401 | application/json · {detail: 字符串} | 未登录或会话失效 |
| 503 | application/json · {detail: 字符串} | 认证配置或依赖不可用 |

<a id="_ApiHead11"></a>
#### 04 · 退出

`POST /api/auth/logout`

验证　隔离真实 HTTP + Chromium 退出与后续 401。

待验收　目标反代下退出及 Cookie 清理。

权限　Cookie 可缺省，校验可信 Origin。

请求摘要　可信来源；Cookie 可缺省

成功行为　204 空正文

源码入口　app/auth/router.py:146 logout

处理说明　撤销匹配的会话并清理本端 Cookie，允许重复退出。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 204 | 空正文 | 成功 |
| 403 | application/json · {detail: 字符串} | 请求来源不受信任 |
| 503 | application/json · {detail: 字符串} | 认证配置或依赖不可用 |

<a id="_ApiHead12"></a>
#### 05 · 学习管理入口启用

`GET /api/auth/learning/capabilities`

验证　隔离后端 HTTP 回归覆盖能力标志。

待验收　按角色和功能开关核对按钮状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。

请求摘要　—

成功行为　200 LearningCapabilities，字段及组合条件见[管理员写入能力](#write-capabilities)。

接入规则　独立建课同时检查基础建课和版本写入。路线写入还要求映射的成员账号存在。入口状态只对当前会话和运行配置有效。

源码入口　app/learning/capability\_router.py:13 get\_capabilities

处理说明　返回当前管理员可见的写入入口。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · LearningCapabilities | 成功 |
| 401 | application/json · {detail: 字符串} | 未登录或会话失效 |
| 503 | application/json · {detail: 字符串} | 认证配置或依赖不可用 |

<a id="section-06-13"></a>
### 06–13 学习路线

<a id="_ApiHead14"></a>
#### 06 · 学习路线列表

`GET /api/auth/learning/routes`

验证　有 12 月 4 日模拟页面证据，未找到隔离库对路线列表的独立断言。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　offset=0、limit=30

成功行为　200 路线分页

源码入口　app/learning/routes.py:24 list\_routes

处理说明　按路线编号分页，并保留路线期次。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 30，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_Route\_ | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead15"></a>
#### 07 · 新增路线

`POST /api/auth/learning/routes`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　name、description?、period、stages?

成功行为　201 RouteDetail

源码入口　app/learning/routes.py:107 create\_route

处理说明　创建共享路线草稿。

请求体　application/json · 必填 · RouteDraft

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 可省略 | 字符串 或 null | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| period | 必填 | 字符串，最短 1，最长 64 | — |
| stages | 可省略 | 数组〈RouteStageWrite〉，最多项数 3 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · RouteDetail | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead16"></a>
#### 08 · 路线详情

`GET /api/auth/learning/routes/{route_id}`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　route\_id

成功行为　200 RouteDetail

源码入口　app/learning/routes.py:170 get\_route

处理说明　按等级顺序读取阶段及各阶段课程。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · RouteDetail | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead17"></a>
#### 09 · 保存路线草稿

`PUT /api/auth/learning/routes/{route_id}/draft`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　草稿字段、expected\_updated\_at

成功行为　200 RouteDetail

源码入口　app/learning/routes.py:130 update\_route\_draft

处理说明　保存已有共享路线草稿。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串 | — |

请求体　application/json · 必填 · RouteDraftUpdate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 可省略 | 字符串 或 null | — |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| period | 必填 | 字符串，最短 1，最长 64 | — |
| stages | 可省略 | 数组〈RouteStageWrite〉，最多项数 3 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · RouteDetail | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead18"></a>
#### 10 · 分配路线候选搜索

`GET /api/auth/learning/students`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　q 默认空，offset 默认 0，limit 默认 100。

成功行为　200 StudentSearch，按账号和成员 ID 排序，返回 `students` 与 `next_offset`。

源码入口　`app/learning/distribution.py` 的 `search_students`。

处理说明　要求 `can_write_routes`。按账号或姓名查找具有成员任期的账号，允许空关键词。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query q | 可省略 | 字符串，默认 ""，最长 128 | — |
| query offset | 可省略 | 整数，0–100000 | 按响应中的 `next_offset` 续页 |
| query limit | 可省略 | 整数，1–100 | 默认 100 |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · StudentSearch | 成功 |
| 401 | 见通用错误体 | 会话失效 |
| 403 | 见通用错误体 | 无路线写入能力 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 共享库或所需配置不可用 |

<a id="_ApiHead19"></a>
#### 11 · 查看分发名单

`GET /api/auth/learning/routes/{route_id}/recipients`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　route\_id

成功行为　200 Distribution

源码入口　app/learning/distribution.py:281 list\_recipients

处理说明　显示当前成员路线名单及发布状态。返回完整名单，`next_offset` 默认为 `null`。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Distribution | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead20"></a>
#### 12 · 保存分发名单

`PUT /api/auth/learning/routes/{route_id}/recipients`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　student\_ids、expected\_revision、expected\_assignments

成功行为　200 Distribution

源码入口　app/learning/distribution.py:305 update\_recipients

处理说明　保存范围变更，对已发布内容即时更新可见名单。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串 | — |

请求体　application/json · 必填 · RecipientsUpdate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_assignments | 必填 | 字典〈字符串, 字符串 或 null〉 | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[a-f0-9\]{64}$" | — |
| student\_ids | 必填 | 数组〈字符串〉，最多项数 500 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Distribution | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead21"></a>
#### 13 · 发布路线

`POST /api/auth/learning/routes/{route_id}/publish`

验证　隔离跨端，管理端真实发布后培养端真实路由按同库快照读取，课程新版由测试数据预置。

待验收　目标环境页面及路线草稿、分发或发布状态。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　expected\_updated\_at、expected\_revision

成功行为　200 Distribution

源码入口　app/learning/distribution.py:357 publish\_route

处理说明　发布保存后的路线内容，并保留原草稿的编辑入口。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串 | — |

请求体　application/json · 必填 · PublishRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 "^\[a-f0-9\]{64}$" | — |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Distribution | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="section-14-19"></a>
### 14–19 课程与任务

<a id="_ApiHead23"></a>
#### 14 · 课程库

`GET /api/auth/learning/courses`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及课程与任务保存。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.2。

请求摘要　offset=0、limit=30

成功行为　200 课程分页

源码入口　app/learning/courses.py:25 list\_courses

处理说明　按课程编号分页读取课程摘要。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 30，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page_CourseCatalogEntry_ | 成功 |
| 401 | 见通用错误体 | 会话失效 |
| 403 | 见通用错误体 | 无学习读取权限 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 数据库或应用配置暂不可用 |

<a id="_ApiHead24"></a>
#### 15 · 创建课程

`POST /api/auth/learning/courses`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及课程与任务保存。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.2。

请求摘要　name、description?、level、period、chapters?、require_course_version?、client_request_id?

成功行为　201 CourseCreated

源码入口　app/learning/courses.py:50 create\_course

处理说明　业务管理员通过受信任来源创建课程与章节。系统登记实际管理员，独立建课应显式传 `require_course_version: true`。详见[管理员写入能力](#write-capabilities)。

请求体　application/json · 必填 · CourseCreate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapters | 可省略 | 数组〈ChapterCreate〉，最多项数 100 | — |
| description | 可省略 | 字符串 或 null | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶"\] | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| period | 必填 | 字符串，固定 "2026-2027" | — |
| require_course_version | 可省略 | 布尔，默认 false | 独立建课传 true，首次插入前复核课程版本写入配置 |
| client_request_id | 可省略 | UUID v4 或 null | 同一次创建动作固定使用同一随机标识，首次响应不确定时按原内容重试 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · CourseCreated | 成功 |
| 401 | 见通用错误体 | 会话失效 |
| 403 | 见通用错误体 | 角色、来源或基础建课开关不允许 |
| 409 | 见通用错误体 | 课程数据冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 写入依赖不可用。要求版本写入却缺少版本配置时，在首次插入前拒绝 |

<a id="_ApiHead25"></a>
#### 16 · 课程详情

`GET /api/auth/learning/courses/{course_id}`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及课程与任务保存。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.2。

请求摘要　course\_id

成功行为　200 CourseDetail

源码入口　app/learning/courses.py:103 get\_course

处理说明　读取课程、章节、任务和资料，保留库内排序。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · CourseDraftDetail | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead26"></a>
#### 17 · 新增章节任务

`POST /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及课程与任务保存。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.2。

请求摘要　task\_id、任务编辑字段

成功行为　201 Task

源码入口　app/learning/tasks.py:68 create\_chapter\_task

处理说明　将任务追加到本章末尾。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串 | — |
| path chapter\_id | 必填 | 字符串 | — |

请求体　application/json · 必填 · TaskCreate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts\_toward\_progress | 必填 | 布尔 | — |
| description | 可省略 | 字符串，默认 ""，最长 2000 | — |
| estimated_minutes | 必填 | 1–1440 的整数或 null | 不接受小数和数值字符串 |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| requirement | 可省略 | 字符串，默认 "required"，枚举 \["required","optional"\] | — |
| task\_id | 必填 | 字符串，格式 "uuid" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · Task | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead27"></a>
#### 18 · 编辑章节任务

`PUT /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks/{task_id}`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及课程与任务保存。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.2。

请求摘要　任务编辑字段、expected\_revision

成功行为　200 Task

源码入口　app/learning/tasks.py:93 update\_chapter\_task

处理说明　以读取时取得的版本号更新任务。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串 | — |
| path chapter\_id | 必填 | 字符串 | — |
| path task\_id | 必填 | 字符串 | — |

请求体　application/json · 必填 · TaskUpdate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts\_toward\_progress | 必填 | 布尔 | — |
| description | 可省略 | 字符串，默认 ""，最长 2000 | — |
| estimated_minutes | 必填 | 1–1440 的整数或 null | 不接受小数和数值字符串 |
| expected\_revision | 必填 | 字符串，最短 1，最长 32 | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| requirement | 可省略 | 字符串，枚举 \["required","optional"\] | 省略时保留原值，包括旧任务的空值。 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Task | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead28"></a>
#### 19 · 删除章节任务

`DELETE /api/auth/learning/courses/{course_id}/chapters/{chapter_id}/tasks/{task_id}`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及课程与任务保存。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.2。

请求摘要　JSON expected\_revision

成功行为　204 空正文

源码入口　app/learning/tasks.py:119 delete\_chapter\_task

处理说明　校验任务修订和全部已发布版本、待办及进度引用。已发布任务即使尚无绑定报名也受保护。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串 | — |
| path chapter\_id | 必填 | 字符串 | — |
| path task\_id | 必填 | 字符串 | — |

请求体　application/json · 必填 · TaskDelete

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，最短 1，最长 32 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 204 | 空正文 | 成功 |
| 409 | 见通用错误体 | 版本过期、已发布版本引用、学员进度或待办引用等删除冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="section-20-23"></a>
### 20–23 大作业

<a id="_ApiHead30"></a>
#### 20 · 课程大作业列表

`GET /api/auth/learning/courses/{course_id}/assignments`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及作业上传、版本冲突与下载。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.3。

请求摘要　course\_id

成功行为　200 {items, can\_write}

源码入口　app/learning/assignments.py:147 list\_assignments

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 128 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · AssignmentList | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead31"></a>
#### 21 · 新增大作业

`POST /api/auth/learning/courses/{course_id}/assignments`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及作业上传、版本冲突与下载。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.3。

请求摘要　multipart name、requirement\_pdf，选填简介和附件

成功行为　201 Assignment

源码入口　app/learning/assignments.py:323 create\_assignment

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 128 | — |

请求体　multipart/form-data · 必填 · 对象，额外字段 false

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| attachments | 可省略 | 数组〈二进制 / File〉，最多项数 5 | 重复提交同名文件字段，每份最多 10 MiB。 |
| description | 可省略 | 字符串 | 作业简介。空字符串和纯空白按空值处理。去除首尾空白后最多 10000 字。 |
| name | 必填 | 字符串 | 去除首尾空白后 1–200 字。 |
| requirement\_pdf | 必填 | 二进制 / File，格式 "binary" | 作业要求 PDF，单文件最多 10 MiB。 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · Assignment | 成功 |
| 413 | 见通用错误体 | 文件或请求超限 |
| 415 | 见通用错误体 | 不支持的媒体类型 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead32"></a>
#### 22 · 编辑大作业

`PUT /api/auth/learning/courses/{course_id}/assignments/{assignment_id}`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及作业上传、版本冲突与下载。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.3。

请求摘要　multipart name、revision，选填简介和附件变更

成功行为　200 Assignment

源码入口　app/learning/assignments.py:346 update\_assignment

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 128 | — |
| path assignment\_id | 必填 | 字符串，最短 1，最长 128 | — |

请求体　multipart/form-data · 必填 · 对象，额外字段 false

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| attachments | 可省略 | 数组〈二进制 / File〉，最多项数 5 | 重复提交同名文件字段，每份最多 10 MiB。 |
| description | 可省略 | 字符串 | 省略保留原值，空字符串或纯空白清空，非空文本去掉首尾空白后保存。去除首尾空白后最多 10000 字。 |
| name | 必填 | 字符串 | 去除首尾空白后 1–200 字。 |
| remove\_attachment\_ids | 可省略 | 数组〈字符串〉，最多项数 5 | 重复提交同名字段，每个 ID 须属于当前作业。 |
| requirement\_pdf | 可省略 | 二进制 / File，格式 "binary" | 作业要求 PDF，单文件最多 10 MiB。省略则保留原文件关联。 |
| revision | 必填 | 字符串 | 上次回读的作业版本。 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Assignment | 成功 |
| 401 | application/json · {detail: 字符串} | 未登录或会话失效 |
| 403 | application/json · {detail: 字符串} | 来源或作业写权限不符 |
| 404 | application/json · {detail: 字符串} | 课程或作业不存在 |
| 409 | application/json · {detail: 字符串} | 作业版本冲突 |
| 413 | 见通用错误体 | 文件或请求超限 |
| 415 | 见通用错误体 | 不支持的媒体类型 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | application/json · {detail: 字符串} | 写入配置或服务不可用 |

<a id="_ApiHead33"></a>
#### 23 · 大作业文件下载

`GET /api/auth/learning/courses/{course_id}/assignments/{assignment_id}/files/{file_id}/download`

验证　12 月 4 日学习模块隔离后端回归，范围为业务场景。

待验收　目标环境页面及作业上传、版本冲突与下载。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.3。

请求摘要　三个路径 ID

成功行为　200 二进制附件

源码入口　app/learning/assignments.py:170 download\_file

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 128 | — |
| path assignment\_id | 必填 | 字符串，最短 1，最长 128 | — |
| path file\_id | 必填 | 字符串，格式 "uuid" | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/octet-stream · 二进制 / File，格式 "binary" | 附件原始字节。响应头 Content-Disposition、X-Content-Type-Options |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="section-24-26"></a>
### 24–26 学习进度与发布预览

<a id="_ApiHead35"></a>
#### 24 · 学习情况名单

`GET /api/auth/learning/progress/students`

验证　隔离双端真实 HTTP + 管理 Chromium 名单回读。

待验收　共享环境真实学员、选课和名单筛选。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.4。

请求摘要　q、route\_id?、offset=0、limit=50

成功行为　200 RosterPage

源码入口　app/learning/progress.py:270 list\_students

处理说明　读取管理员学习名单，支持姓名或账号搜索、路线筛选及分页。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 50，最小 1，最大 100 | — |
| query q | 可省略 | 字符串，默认 ""，最长 128 | — |
| query route\_id | 可省略 | 字符串 或 null | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · RosterPage | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead36"></a>
#### 25 · 学员详情、动态、徽章

`GET /api/auth/learning/progress/students/{student_id}`

验证　隔离双端真实 HTTP + 管理 Chromium，覆盖 true、false、null 与双进度。

待验收　共享环境身份绑定、报名、动态章节及真实任务回读。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.4。

请求摘要　student\_id

成功行为　200 StudentDetail

源码入口　app/learning/progress.py:290 student\_detail

处理说明　按业务学员 ID 读取档案、课程任务、最近动态和徽章。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path student\_id | 必填 | 字符串，最短 1，最长 200 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · StudentDetail | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

#### 26 · 已发布预览

`GET /api/auth/learning/routes/{route_id}/release`

验证　隔离 PostgreSQL 回归验证成功回读，另有模拟 API 验证失败及页面重试。

待验收　目标库真实发布快照与培养端可见性。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.1。

请求摘要　route\_id

成功行为　200 RouteRelease

源码入口　app/learning/routes.py:155 get\_route\_release

处理说明　读取路线最近一次发布的快照。空描述返回空字符串。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · RouteRelease | 成功 |
| 404 | application/json · 对象 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="section-27-30"></a>
### 27–30 成员与管理员目录

<a id="_ApiHead39"></a>
#### 27 · 成员名单、通用选人

`GET /api/auth/members`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.5。

请求摘要　q、school?、grade?、department?、identity?、association\_status?、training\_status?、offset=0、limit=20

成功行为　200 成员摘要分页

源码入口　app/members/router.py:19 list\_members

处理说明　查询后台人员列表及选人所需的成员摘要。 Args: request: 提供共享业务库连接配置的请求。 admin: 已认证的后台管理员。 query: 成员筛选及分页参数。 Returns: 匹配成员的当前页。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query q | 可省略 | 字符串，默认 ""，最长 120 | 姓名或登录账号的子串。 |
| query school | 可省略 | 字符串 或 null | — |
| query grade | 可省略 | 字符串或 null，1–120 字 | 成员年级 |
| query department | 可省略 | 字符串或 null，1–120 字 | 匹配正式部门或任一参营年份对应的训练营 |
| query identity | 可省略 | 字符串 或 null | — |
| query association\_status | 可省略 | 字符串 或 null，枚举 in\_association、withdrawn、graduated、non\_association | 未显式维护时，有参营记录的成员默认为非协会成员。 |
| query training\_status | 可省略 | 字符串 或 null | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · MemberPage | 含分页前的 `matched_count` |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead40a"></a>
#### 更新成员协会状态

`PATCH /api/auth/members/{account_id}/association-status`

仅业务管理员可通过受控成员写连接维护协会状态。请求体包含 status 和 expected_revision，后者取自最新成员详情的 revision。保存成功后返回完整成员详情和新版本。档案与协会状态共用版本，过期请求返回 409，重新读取后再操作。可选状态为 in_association、withdrawn、graduated、non_association。

<a id="_ApiHead40"></a>
#### 28 · 成员档案

`GET /api/auth/members/{account_id}`

验证　隔离 PostgreSQL 与管理路由回读，覆盖成员变更前后对照。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.5。

请求摘要　account\_id

成功行为　200 MemberDetail

源码入口　app/members/router.py:35 get\_member

处理说明　按成员业务账号 ID 获取档案。 Args: request: 提供共享业务库连接配置的请求。 admin: 已认证的后台管理员。 account\_id: 共享业务库中的成员账号 ID。 Returns: 匹配的成员档案。 Raises: HTTPException: 成员不存在时返回 404。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path account\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · MemberDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead41"></a>
#### 29 · 后台账号名单

`GET /api/auth/admin-accounts`

验证　本地认证模式有隔离 PostgreSQL HTTP 回归，共享认证模式有模拟回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.6。

请求摘要　q?、role?、status?、offset、limit

成功行为　200 后台账号摘要分页

源码入口　app/admin\_accounts/router.py:35 list\_admin\_accounts

处理说明　查询当前认证来源的后台账号名单。 Args: request: 提供认证配置的请求。 query: 查询条件及分页参数。 Returns: 后台账号摘要分页。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query q | 可省略 | 字符串，默认 ""，最长 128 | — |
| query role | 可省略 | 字符串 或 null | — |
| query status | 可省略 | 字符串 或 null | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_AdminAccountSummary\_ | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead42"></a>
#### 30 · 后台账号详情

`GET /api/auth/admin-accounts/{admin_account_id}`

验证　本地认证模式有隔离 PostgreSQL HTTP 回归，共享认证模式有模拟回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.6。

请求摘要　admin\_account\_id

成功行为　200 AdminAccountDetail

源码入口　app/admin\_accounts/router.py:50 get\_admin\_account

处理说明　读取单个后台管理员账号的公开详情。 Args: request: 提供认证配置的请求。 admin\_account\_id: 当前认证来源中的管理员标识。 Returns: 后台管理员账号详情。 Raises: HTTPException: 查无记录时返回 404。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path admin\_account\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · AdminAccountDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-31-38"></a>
### 31–38 通知与徽章

<a id="_ApiHead44"></a>
#### 31 · 通知管理

`GET /api/auth/notifications`

验证　隔离 PostgreSQL 与真实管理路由测试，使用注入的管理身份。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　kind?、status?、offset、limit

成功行为　200 发送历史分页

源码入口　app/notifications/router.py:145 list\_notifications

处理说明　读取发送历史，缺少分类元数据的基线消息标记为 legacy。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |
| query kind | 可省略 | 字符串 或 null | — |
| query status | 可省略 | 字符串 或 null | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_NotificationHistoryItem\_ | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead45"></a>
#### 32 · 通知选人

`POST /api/auth/notifications/recipients/preview`

验证　隔离 PostgreSQL 与真实管理路由测试，使用注入的管理身份。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　Audience

成功行为　200 接收人预览

源码入口　app/notifications/router.py:175 preview\_recipients

处理说明　按发送口径试算接收人，不写入共享库。

请求体　application/json · 必填 · Audience

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 可省略 | 数组〈字符串〉，最多项数 500 | — |
| department | 可省略 | 字符串 或 null | — |
| roles | 可省略 | 数组〈字符串〉，最多项数 20 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_notifications\_\_schemas\_\_Preview | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead46"></a>
#### 33 · 通知及助教任务

`POST /api/auth/notifications`

验证　隔离跨端，管理端实际发送后培养本人入口回读。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　Send

成功行为　201 发送结果

源码入口　app/notifications/router.py:182 send\_notification

处理说明　原子写入基线消息、每人回执和后台发送元数据。

请求体　application/json · 必填 · Send

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| audience | 必填 | Audience | — |
| content | 必填 | 字符串，最短 1，最长 10000 | — |
| deadline\_at | 可省略 | 整数 或 null | — |
| idempotency\_key | 必填 | 字符串，最短 1，最长 128 | — |
| kind | 必填 | 字符串，枚举 \["notification","ta\_message","ta\_task"\] | — |
| title | 必填 | 字符串，最短 1，最长 120 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · SendResult | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead47"></a>
#### 34 · 徽章管理

`GET /api/auth/badges`

验证　隔离 PostgreSQL 与真实管理路由测试，使用注入的管理身份。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　type?、status?、q?、offset、limit

成功行为　200 徽章分页

源码入口　app/badges/router.py:171 list\_badges

处理说明　读取已有徽章并兼容尚未安装后台扩展的业务库。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |
| query type | 可省略 | 字符串 或 null | — |
| query status | 可省略 | 字符串 或 null | — |
| query q | 可省略 | 字符串 或 null | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · BadgeListing | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead48"></a>
#### 35 · 新增徽章

`POST /api/auth/badges`

验证　隔离跨端，管理端创建徽章，配合颁发核对培养端回读。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　CreateBadge

成功行为　201 徽章定义

源码入口　app/badges/router.py:191 create\_badge

处理说明　将定义和初始维护状态写入同一个事务。

请求体　application/json · 必填 · CreateBadge

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| icon\_file\_id | 可省略 | 字符串 或 null | — |
| image\_url | 可省略 | 字符串 或 null | — |
| intro | 必填 | 字符串，最长 2000 | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| type | 必填 | 字符串，枚举 \["activity","project","study"\] | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · app\_\_badges\_\_schemas\_\_Badge | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead49"></a>
#### 36 · 修改或停用徽章

`PATCH /api/auth/badges/{badge_id}`

验证　隔离跨端，管理端更新和停用后核对培养端回读。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　badge\_id、PatchBadge

成功行为　200 徽章定义

源码入口　app/badges/router.py:211 patch\_badge

处理说明　校验预期版本后编辑元数据或停用，不删除既有颁发。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path badge\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · PatchBadge

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_version | 必填 | 整数，最小 0 | — |
| icon\_file\_id | 可省略 | 字符串 或 null | — |
| image\_url | 可省略 | 字符串 或 null | — |
| intro | 可省略 | 字符串 或 null | — |
| name | 可省略 | 字符串 或 null | — |
| status | 可省略 | 字符串 或 null | — |
| type | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_badges\_\_schemas\_\_Badge | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead50"></a>
#### 37 · 批量颁发

`POST /api/auth/badges/{badge_id}/awards`

验证　隔离跨端，管理端颁发后培养本人入口回读。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　badge\_id、AwardBody

成功行为　201 颁发结果

源码入口　app/badges/router.py:258 create\_awards

处理说明　批量创建颁发流水、账号索引和后台依据，保留已颁事实。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path badge\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · AwardBody

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 500 | — |
| idempotency\_key | 必填 | 字符串，最短 1，最长 128 | — |
| reason | 必填 | 字符串，最短 1，最长 2000 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · AwardResult | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead51"></a>
#### 38 · 颁发历史

`GET /api/auth/badge-awards`

验证　隔离 PostgreSQL 与真实管理路由测试，使用注入的管理身份。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　badge\_id?、account\_id?、awarded\_from?、awarded\_before?、offset、limit

成功行为　200 颁发流水分页

源码入口　app/badges/router.py list\_awards

处理说明　按现有颁发事实回读，不根据定义停用状态隐藏历史。图 3-34 的操作人列优先显示 `items[].operator_name`，值为当前管理员账号的显示名。旧库缺少名称列、现有只读账号缺少查询所需列权限、找不到可见账号或名称为空白时，返回 `null`。调用方在值为 `null` 或旧接口未返回该字段时使用原 `items[].operator_id`。名称不参与关键词搜索。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |
| query badge\_id | 可省略 | 字符串 或 null | — |
| query account\_id | 可省略 | 字符串 或 null | — |
| query awarded\_from | 可省略 | 整数 或 null | — |
| query awarded\_before | 可省略 | 整数 或 null | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_AwardHistoryItem\_ | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-39-48"></a>
### 39–48 座位管理

<a id="_ApiHead53"></a>
#### 39 · 教室列表

`GET /api/auth/seating/classrooms`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　无

成功行为　200 {items:\[{classroom\_id,name,has\_layout}\]}，has\_layout 由已确认布局派生。

源码入口　app/seating/router.py:79 list\_classrooms

处理说明　查询已有教室及是否已配置布局。 Args: request: 提供共享读取配置的请求。 admin: 已认证的管理员。 Returns: 教室及布局状态列表。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Classrooms | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead54"></a>
#### 40 · 教室座位图

`GET /api/auth/seating/classrooms/{classroom_id}/layout`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　查询参数 camp\_year

成功行为　200 {classroom\_id,name,cells,seat\_count,assigned\_count,layout\_revision}。待补布局时 cells=\[\]，数量为 0，版本为 null。

源码入口　app/seating/router.py:94 get\_layout

处理说明　按年度查询教室当前布局和座位占用。 Args: request: 提供共享读取配置的请求。 admin: 已认证的管理员。 classroom\_id: 教室标识。 camp\_year: 查询占用状态的年度。 Returns: 当前布局和指定年度的占用。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path classroom\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |
| query camp\_year | 必填 | 整数，最小 1000，最大 9999 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Layout | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead55"></a>
#### 41 · 候选成员

`GET /api/auth/seating/camps/{camp_year}/members`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　可选 q,school,offset,limit

成功行为　200 {items,next\_offset}，成员项含 account\_id,username,name,school,seat\_assignment。

源码入口　app/seating/router.py:111 list\_candidates

处理说明　按学校和搜索词分页查询参营候选名单。 Args: request: 提供共享读取配置的请求。 admin: 已认证的管理员。 camp\_year: 参营年度。 q: 姓名或用户名搜索词。 school: 精确筛选的学校。 offset: 起始偏移。 limit: 每页最大条数。 Returns: 筛选后的候选分页。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path camp\_year | 必填 | 整数，最小 1000，最大 9999 | — |
| query q | 可省略 | 字符串，默认 ""，最长 128 | — |
| query school | 可省略 | 字符串 或 null | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Candidates | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead56"></a>
#### 42 · 成员座位

`GET /api/auth/seating/camps/{camp_year}/members/{account_id}/seat`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　路径参数

成功行为　200 {seat\_assignment}。成员详情可复用同一查询。

源码入口　app/seating/router.py:137 get\_member\_seat

处理说明　回读成员在选择年度的座位。 Args: request: 提供共享读取配置的请求。 admin: 已认证的管理员。 camp\_year: 参营年度。 account\_id: 成员账号。 Returns: 成员座位，未分配时座位为空。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path camp\_year | 必填 | 整数，最小 1000，最大 9999 | — |
| path account\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · SeatResult | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead57"></a>
#### 43 · 分配或换座

`PUT /api/auth/seating/camps/{camp_year}/members/{account_id}/seat`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　seat\_id、两个预期状态

成功行为　200 {changes:\[{account\_id,seat\_assignment}\]}，含所有受影响成员。

源码入口　app/seating/router.py:154 put\_member\_seat

处理说明　按两个预期状态检查后进行分配、移座或换座。 Args: admin: 写操作管理员。 camp\_year: 参营年度。 account\_id: 发起分配的成员账号。 body: 目标座位及双方预期状态。 Returns: 本次操作影响的成员和座位。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path camp\_year | 必填 | 整数，最小 1000，最大 9999 | — |
| path account\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |

请求体　application/json · 必填 · Assign

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_current\_seat\_id | 必填 | 字符串 或 null | — |
| expected\_target\_account\_id | 必填 | 字符串 或 null | — |
| seat\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Changes | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead58"></a>
#### 44 · 清空座位

`DELETE /api/auth/seating/camps/{camp_year}/members/{account_id}/seat`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　查询参数 expected\_seat\_id，必填

成功行为　204。当前座位与所传 ID 不符返回 409。

源码入口　app/seating/router.py:172 delete\_member\_seat

处理说明　按预期座位清空分配。 Args: admin: 写操作管理员。 camp\_year: 参营年度。 account\_id: 要清空分配的成员账号。 expected\_seat\_id: 管理员读到的当前座位。 Returns: 无正文的 204 响应。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path camp\_year | 必填 | 整数，最小 1000，最大 9999 | — |
| path account\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |
| query expected\_seat\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 204 | 空正文 | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead59"></a>
#### 45 · 编辑布局

`PATCH /api/auth/seating/classrooms/{classroom_id}/layout`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　{expected\_layout\_revision,changes}

成功行为　200 {classroom\_id,cells,layout\_revision}。

源码入口　app/seating/router.py:191 patch\_layout

处理说明　按预期版本维护教室布局。 Args: admin: 写操作管理员。 classroom\_id: 要编辑的教室标识。 body: 布局预期版本和变更集合。 Returns: 提交后的布局和版本。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path classroom\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |

请求体　application/json · 必填 · EditLayout

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈Add 或 Move 或 SetActive〉，至少项数 1，最多项数 1600 | — |
| expected\_layout\_revision | 必填 | 整数，最小 1，最大 9223372036854776000 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · EditedLayout | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead60"></a>
#### 46 · 下载模板

`GET /api/auth/seating/layout-imports/template`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　无

成功行为　200 XLSX 文件，含下载文件名。

源码入口　app/seating/router.py:208 download\_template

处理说明　返回标准 XLSX 布局模板。 Args: admin: 已认证的管理员。 Returns: 带下载文件名的 XLSX 响应。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/vnd.openxmlformats-officedocument.spreadsheetml.sheet · 二进制 / File，格式 "binary" | 成功。响应头 Content-Disposition |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead61"></a>
#### 47 · 导入预览

`POST /api/auth/seating/layout-imports/preview`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　multipart file,sheet\_name，目标教室或新教室名称

成功行为　200 {cells,seat\_count,errors,preview\_id}。

源码入口　app/seating/router.py:225 preview\_import

处理说明　解析单个工作表并为有效结果创建短期预览。 Args: admin: 导入管理员。 file: 上传的工作簿。 sheet\_name: 要解析的工作表名称。 target\_classroom\_id: 待补录教室标识。 new\_classroom\_name: 待创建教室名称。 Returns: 解析结果和有效预览标识。

请求体　multipart/form-data · 必填 · Body\_preview\_import\_api\_auth\_seating\_layout\_imports\_preview\_post

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| file | 必填 | 二进制 / File | — |
| new\_classroom\_name | 可省略 | 字符串 或 null | — |
| sheet\_name | 必填 | 字符串，最短 1，最长 31 | — |
| target\_classroom\_id | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_seating\_\_schemas\_\_Preview | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 413 | 见通用错误体 | 文件或请求超限 |
| 415 | 见通用错误体 | 不支持的媒体类型 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead62"></a>
#### 48 · 确认导入

`POST /api/auth/seating/layout-imports/confirm`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.8。

请求摘要　{preview\_id}

成功行为　201 {classroom\_id,seat\_count}。

源码入口　app/seating/router.py:263 confirm\_import

处理说明　确认属于操作者且尚未过期的预览。 Args: admin: 预览的创建者。 body: 含预览标识的请求。 Returns: 教室标识和已保存的启用座位数。

请求体　application/json · 必填 · Confirm

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| preview\_id | 必填 | 字符串，格式 "uuid" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · ImportedLayout | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-49-57"></a>
### 49–57 资料库

<a id="_ApiHead64"></a>
#### 49 · 目录导航

`GET /api/auth/library/folders`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.9。

请求摘要　parent\_id?、kind?、include\_archived?、offset?、limit?

成功行为　200 目录分页

源码入口　[folder_router.py](app/library/folder_router.py#L78) 的 list\_folders。

处理说明　按父节点和分类分页，归档目录仅供业务管理员查看。`items[]` 均为 FolderListItem。见[图 3-35 资料目录计数](#图-3-35-资料目录计数)。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query parent\_id | 可省略 | 字符串 或 null | — |
| query kind | 可省略 | 字符串 或 null | — |
| query include\_archived | 可省略 | 布尔，默认 false | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · FolderPage | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead65"></a>
#### 50 · 创建目录

`POST /api/auth/library/folders`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.9。

请求摘要　parent\_id?、kind、name

成功行为　201 新目录

源码入口　app/library/folder\_router.py:69 create\_folder

处理说明　创建根目录或现有父目录的子节点。

请求体　application/json · 必填 · CreateFolder

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| kind | 必填 | 字符串，格式约束 "^\[a-z\]\[a-z0-9\_-\]{0,31}$" | — |
| name | 必填 | 字符串，最短 1，最长 128，格式约束 "^\[^/\\\\\\\\\\\\x00-\\\\x1f\\\\x7f\]+$" | — |
| parent\_id | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · Folder | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead66"></a>
#### 51 · 移动、改名、归档或恢复

`PATCH /api/auth/library/folders/{folder_id}`

验证　隔离 PostgreSQL + 真实管理 HTTP 路由回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.9。

请求摘要　expected\_version、parent\_id?、name?、archived?

成功行为　200 更新后的目录

源码入口　app/library/folder\_router.py:77 update\_folder

处理说明　按当前版本更新目录并回传结果。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path folder\_id | 必填 | 字符串，格式 "uuid" | — |

请求体　application/json · 必填 · UpdateFolder

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| archived | 可省略 | 布尔 或 null | — |
| expected\_version | 必填 | 整数，最小 1，最大 9223372036854776000 | — |
| name | 可省略 | 字符串 或 null | — |
| parent\_id | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Folder | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead67"></a>
#### 52 · 资料列表

`GET /api/auth/library/files`

验证　隔离 PostgreSQL + 真实 ASGI 路由，以测试身份和文件验证资料操作。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.10。

请求摘要　folder\_id?、root\_only?、q?、purpose?、category?、include\_references?、offset?、limit?

成功行为　200 文件分页

源码入口　app/library/router.py:49 list\_files

处理说明　分页列出当前管理员可见的资料，可选返回引用数量。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query folder\_id | 可省略 | 字符串 或 null | — |
| query root\_only | 可省略 | 布尔，默认 false | — |
| query q | 可省略 | 字符串 或 null | — |
| query purpose | 可省略 | 字符串 或 null | — |
| query category | 可省略 | 字符串 或 null | — |
| query include\_references | 可省略 | 布尔，默认 false | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_FileSummary\_ | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead68"></a>
#### 53 · 文件详情

`GET /api/auth/library/files/{file_id}`

验证　隔离 PostgreSQL + 真实 ASGI 路由，验证既有资料操作、角色隔离、草稿与历史发布版本绑定及缺表和缺授权回退。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.10。

请求摘要　file\_id

成功行为　200 资料详情、可见引用与可空课程引用

源码入口　app/library/router.py:56 get\_file

处理说明　查询资料详情、当前管理员可见的引用及业务管理员可见的课程固定引用。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path file\_id | 必填 | 字符串，格式 "uuid" | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · FileReadDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

**课程引用**

`course_usages` 在 HTTP 200 中始终返回，可为数组或 `null`。业务管理员可读取该资料绑定的课程引用，文件仍须满足现有可见且未归档条件。local 普通管理员读取自己的文件时此字段为 `null`，因为课程来源无法按资料所有者安全归属。所需表、列或读取授权不可用时也返回 `null`，资料详情及原有 `references` 继续返回。只有三种来源均完成查询且没有匹配时才返回 `[]`。

| 数组项字段 | 类型 | 含义 |
| --- | --- | --- |
| `course_id`、`course_name` | 字符串 | 课程业务 ID 和对应来源的课程名。发布记录使用发布时的名称。 |
| `source` | `draft` 或 `published` | 当前可编辑课程正文或指定历史发布版本。 |
| `course_version_id`、`course_version_number` | UUID 字符串或 null、整数或 null | 精确的发布版本 ID 与版本号。草稿两项均为空。 |
| `chapter_id`、`chapter_name` | 字符串或 null | 章内引用的章节 ID 和对应来源的章节名。课程级引用两项均为空。 |
| `content_version` | 正整数 | 绑定时固定的资料内容版本，可能早于详情的当前内容版本。 |

草稿读取 `zg.course_material` 和 `zg.admin_chapter_library_material`。已发布引用取 `zg.admin_course_version.snapshot` 的课级和章内绑定，使用发布时的名称、章节和固定资料版本。按课程 ID、来源（草稿在前）、发布版本号倒序、章节 ID（课级在前）和资料内容版本排序，合并相同位置和内容版本的重复引用。手工维护的 `references` 与其计数保持独立，归档资格仍由原有归档检查决定。该字段仅用于文件详情 GET。

<a id="_ApiHead69"></a>
#### 54 · 上传或替换文件

`POST /api/auth/library/files`

验证　隔离 PostgreSQL + 真实 ASGI 路由，以测试身份和文件验证资料操作。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.10。

请求摘要　multipart file、purpose、folder\_id?、title?、replace\_file\_id?、expected\_version?

成功行为　201 文件详情

接入规则　替换时成对提交 replace\_file\_id 和 expected\_version，并省略 title 和 description。单文件上限 10 MiB，整份请求上限 10 MiB + 32 KiB。见 §3.3.10。 证书模板使用 purpose=template，服务端校验 .pdf 扩展名及 %PDF- 文件头，不符时返回 415。图 3-26 的弹窗提交真实资料目录，成功后获得文件记录。现用模板配置与签发另行接入。

源码入口　app/library/router.py:63 upload\_file

处理说明　上传新资料文件或追加一个内容版本。

请求体　multipart/form-data · 必填 · 对象，额外字段 false

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_version | 可省略 | 整数 或 null | — |
| description | 可省略 | 字符串 或 null | 新资料的可选说明 |
| file | 必填 | 二进制 / File，格式 "binary" | — |
| folder\_id | 可省略 | 字符串 或 null | — |
| purpose | 必填 | 字符串，枚举 \["general","avatar","template"\] | — |
| replace\_file\_id | 可省略 | 字符串 或 null | — |
| title | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · FileDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 413 | 见通用错误体 | 文件或请求超限 |
| 415 | 见通用错误体 | 不支持的媒体类型 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead70"></a>
#### 55 · 更新文件与引用

`PATCH /api/auth/library/files/{file_id}`

验证　隔离 PostgreSQL + 真实 ASGI 路由，以测试身份和文件验证资料操作。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.10。

请求摘要　expected\_version、title?、category?、description?、folder\_id?、add\_references?、remove\_references?

成功行为　200 文件详情

源码入口　app/library/router.py:78 edit\_file

处理说明　按预期版本原子编辑资料元数据及引用。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path file\_id | 必填 | 字符串，格式 "uuid" | — |

请求体　application/json · 必填 · EditFile

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| add\_references | 可省略 | 数组〈Reference〉，最多项数 100 | — |
| category | 可省略 | 字符串 或 null | — |
| description | 可省略 | 字符串 或 null | — |
| expected\_version | 必填 | 整数，最小 1，小于 9223372036854776000 | — |
| folder\_id | 可省略 | 字符串 或 null | — |
| remove\_references | 可省略 | 数组〈Reference〉，最多项数 100 | — |
| title | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · FileDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead71"></a>
#### 56 · 预览或下载

`GET /api/auth/library/files/{file_id}/content`

验证　隔离 PostgreSQL + 真实 ASGI 路由，以测试身份和文件验证资料操作。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.10。

请求摘要　disposition?、content\_version?

成功行为　200 二进制内容

接入规则　disposition 默认为 download，返回 application/octet-stream 附件。preview 仅支持 PNG、JPEG、WebP，其他类型返回 415。成功响应带 Content-Disposition（UTF-8 filename\*）、X-Content-Type-Options: nosniff 和 Content-Security-Policy。

源码入口　app/library/router.py:86 get\_content

处理说明　按当前会话及文件可见范围读取内容。省略版本时返回当前内容，指定版本时读取对应的历史二进制内容。文件归档、不可见或版本不存在均返回 404。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path file\_id | 必填 | 字符串，格式 "uuid" | — |
| query disposition | 可省略 | 字符串，默认 "download"，枚举 \["preview","download"\] | — |
| query content\_version | 可省略 | 整数，1 ≤ 值 < 2⁶³ − 1 | 内容版本号，区别于资料元数据版本 |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/octet-stream · 二进制 / File，格式 "binary" / image/jpeg · 二进制 / File，格式 "binary" / image/png · 二进制 / File，格式 "binary" / image/webp · 二进制 / File，格式 "binary" | 通过访问检查的资料文件 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 415 | 见通用错误体 | 不支持的媒体类型 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead72"></a>
#### 57 · 归档资料

`DELETE /api/auth/library/files/{file_id}`

验证　隔离 PostgreSQL + 真实 ASGI 路由，以测试身份和文件验证资料操作。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.10。

请求摘要　expected\_version

成功行为　200 归档结果

源码入口　app/library/router.py:109 archive\_file

处理说明　按预期版本归档资料，仍有关联时返回冲突。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path file\_id | 必填 | 字符串，格式 "uuid" | — |
| query expected\_version | 必填 | 整数 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ArchivedFile | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-58-61"></a>
### 58–61 课程版本

<a id="_ApiHead74"></a>
#### 58 · 保存课程草稿

`PUT /api/auth/learning/courses/{course_id}/draft`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.11。

请求摘要　expected\_revision、课程草稿正文

成功行为　200 更新后的草稿和 draft\_revision

源码入口　app/learning/course\_versions.py:78 update\_course\_draft

处理说明　按预期草稿版本一次保存课程、章节、任务和资料引用。

整课保存尝试移除受已发布版本、学员进度或待办保护的任务时返回 409。整笔保存回滚，重新读取详情和任务引用后再编辑。

学习材料说明使用可选字段 `material_notes`，最多 2000 字。省略保留，空白或 null 清空。保存后可从课程详情读取，发布时写入版本快照。旧库或旧快照没有该字段时返回 null。

章节要点随课程发布冻结在快照中。目标库缺章节要点列时，实际变更要点返回 503，草稿保存事务回滚。

图 3-5 的章节外部参考链接通过 `chapters[].reference_links` 保存。省略时保留原值，新章节默认空数组。提交数组按顺序全量替换，`[]` 清空。显式 `null`、超出长度或数量限制、非法 URL 返回 422。

章节资料使用 `chapters[].library_materials`，每项只提交 `library_file_id`（UUID）和 `library_content_version`（正整数）。省略保留，`[]` 清空，数组按顺序替换。保存时仅接受通用且未归档的资料内容版本，不可用返回 404。文件 ID 同章不可重复，外链与资料合计最多 100 项，违反时返回 422。缺关联表时仍可读，绑定非空资料返回 503 并回滚。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 200 | — |

请求体　application/json · 必填 · CourseDraftUpdate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapters | 必填 | 数组〈DraftChapter〉，最多项数 100 | — |
| description | 必填 | 字符串 或 null | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| level | 必填 | 字符串 或 null | — |
| material_notes | 可省略 | 字符串或 null | 草稿提交时最多 2000 字，省略保留，空白或 null 清空 |
| materials | 必填 | 数组〈DraftMaterial〉，最多项数 200 | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · CourseDraftDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

#### 58a · 追加课程草稿附件

`POST /api/auth/learning/courses/{course_id}/draft/materials` 仅向指定课程草稿追加一个固定内容版本。要求业务管理员会话、受信任的 Origin 及启用的课程版本专用写入连接。

| JSON 字段 | 约束 |
| --- | --- |
| `expected_revision` | 课程详情返回的 `draft_revision`，64 位小写十六进制字符串 |
| `name` | 附件显示名，1–120 字符 |
| `library_file_id` | 普通资料的 UUID |
| `library_content_version` | 上传响应返回的正整数内容版本 |

成功返回 200 和 `CourseDraftDetail`。同一文件及内容版本已存在时，使用当前修订号重试返回现有草稿。修订已变化或附件达到 200 项时返回 409。课程、资料或指定版本不可用时返回 404。接口复用现有课程写锁和资料归档互斥校验。已发布课程版本与路线版本各自通过原发布流程管理。

<a id="_ApiHead75"></a>
#### 59 · 发布历史

`GET /api/auth/learning/courses/{course_id}/versions`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.11。

请求摘要　offset?、limit?

成功行为　200 发布版本分页

源码入口　app/learning/course\_versions.py:87 list\_course\_versions

处理说明　按版本号倒序分页列出当前课程的已发布版本。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 200 | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 30，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_CourseVersionSummary\_ | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead76"></a>
#### 60 · 发布课程

`POST /api/auth/learning/courses/{course_id}/versions`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.11。

请求摘要　expected\_revision、release\_notes?

成功行为　201 已发布版本摘要

源码入口　app/learning/course\_versions.py:104 publish\_course\_version

处理说明　发布预期草稿的快照，并为当前课程分配递增版本号。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 200 | — |

请求体　application/json · 必填 · CourseVersionCreate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| release\_notes | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · CourseVersionSummary | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead77"></a>
#### 61 · 查看已发布课程

`GET /api/auth/learning/courses/{course_id}/versions/{version_id}`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.11。

请求摘要　course\_id、version\_id

成功行为　200 发布版本与快照正文

源码入口　app/learning/course\_versions.py:123 get\_course\_version

处理说明　读取指定课程的发布正文及资料引用。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path course\_id | 必填 | 字符串，最短 1，最长 200 | — |
| path version\_id | 必填 | 字符串，格式 "uuid" | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · CourseVersionDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-62-69"></a>
### 62–69 助教、概览、个人与认证目录

<a id="_ApiHead79"></a>
#### 62 · 查助教与分工

`GET /api/auth/teaching-assistants`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.12。

请求摘要　state?、q?、account\_id?、assistant\_id?、course\_id?、school?、type?、year?、assignment\_type?、classroom\_id?、grade?、offset?、limit?

成功行为　200 助教任期分页及分类计数

负责范围筛选通过 `assignment_type` 区分协会和训练营。训练营可组合 `year` 与 `classroom_id`，协会可组合 `grade` 与 `course_id`。`grade` 和 `classroom_id` 匹配助教最新分工快照。

源码入口　app/teaching\_assistants/router.py:49 get\_directory

处理说明　按任期、成员或课程读取目录，并返回当前分工版本。 Args: request: 当前 API 请求。 admin: 已认证的后台管理员。 state: 任期状态筛选。 q: 姓名或账号搜索词。 account\_id: 成员账号筛选。 assistant\_id: 助教任期筛选。 course\_id: 现行课程筛选。 offset: 分页起点。 limit: 分页大小。 Returns: 助教分页及不受状态筛选影响的任期计数。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query state | 可省略 | 字符串，默认 "active"，枚举 \["active","ended","all"\] | — |
| query q | 可省略 | 字符串，默认 ""，最长 128 | — |
| query account\_id | 可省略 | 字符串 或 null | — |
| query assistant\_id | 可省略 | 字符串 或 null | — |
| query course\_id | 可省略 | 字符串 或 null | 现行课程 |
| query school | 可省略 | 字符串 或 null | 来源学校 |
| query type | 可省略 | 字符串 或 null | 任命类别 association 或 camp |
| query year | 可省略 | 整数 或 null | 训练营任命年度 |
| query assignment\_type | 可省略 | 字符串 或 null | 现行分工类别 association 或 camp |
| query classroom\_id | 可省略 | 字符串 或 null | 最新分工快照中的负责教室 |
| query grade | 可省略 | 字符串 或 null | 最新分工快照中的负责年级 |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Directory | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead80"></a>
#### 63 · 协会概览

`GET /api/auth/overview`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.13。

请求摘要　school?、camp\_year?

成功行为　200 Overview

`grade_students` 是同一院校和营年度范围内的在训学员年级分布。每项包含 `grade` 和 `students`。年级缺失归入「未填写年级」；范围有效但无人时返回空数组；指定年度缺少参营来源时返回 null。

源码入口　app/overview/router.py:41 overview

处理说明　返回当前成员及学习活动的聚合指标。 Args: request: 提供共享库配置的请求。 response: 用于禁止缓存统计结果的响应。 admin: 已认证的后台管理员。 school: 可选的院校名称。 camp\_year: 可选的四位参营年度。 Returns: 统一成员范围内的统计，缺少数据来源的指标为 None。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query school | 可省略 | 字符串 或 null | — |
| query camp\_year | 可省略 | 整数 或 null | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Overview | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead81"></a>
#### 64 · 保存本人资料

`PATCH /api/auth/me`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.14。

请求摘要　name?、contact?、avatar\_file\_id?

成功行为　200 Profile

源码入口　app/auth/router.py:125 update\_me

处理说明　保存当前账号自己的个人资料。 Args: body: 要更新的姓名、联系方式或头像引用。 request: 携带可信来源及服务配置的请求。 response: 用于禁止缓存个人资料的响应。 admin: 已认证的管理员身份。 Returns: 更新后的本人资料和当前角色。

请求体　application/json · 必填 · ProfilePatch

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| avatar\_file\_id | 可省略 | 字符串 或 null | — |
| contact | 可省略 | 字符串 或 null | — |
| name | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Profile | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead82"></a>
#### 65 · 编辑成员档案

`PATCH /api/auth/members/{account_id}`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.15。

请求摘要　expected\_revision、name?、school?、major?、grade?、student\_number?

成功行为　200 MemberDetail

源码入口　app/members/router.py:58 patch\_member

处理说明　按预期版本局部更新成员基础档案。 Args: request: 提供请求来源和写入配置。 admin: 当前后台管理员。 account\_id: 成员档案的业务主键。 body: 所需变更与当前档案版本。 Returns: 含新版本的成员详情。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path account\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · MemberPatch

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9\]{1,10}$" | — |
| grade | 可省略 | 字符串 或 null | — |
| major | 可省略 | 字符串 或 null | — |
| name | 可省略 | 字符串 或 null | — |
| school | 可省略 | 字符串 或 null | — |
| student\_number | 可省略 | 字符串 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · MemberDetail | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead83"></a>
#### 66 · 批量调整培训状态

`POST /api/auth/members/training-status-changes`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.15。

请求摘要　account\_ids、target\_status

成功行为　200 TrainingBatch

源码入口　app/members/router.py:78 change\_training

处理说明　对当前学员批量调整培训状态。 Args: request: 提供请求来源和写入配置。 admin: 当前后台管理员。 body: 账号列表与目标培训状态。 Returns: 顺序与输入一致的逐项结果。

请求体　application/json · 必填 · TrainingChange

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 100 | — |
| target\_status | 必填 | 字符串，枚举 \["active","withdrawn"\] | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · TrainingBatch | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead84"></a>
#### 67 · 认证审核工作台申请清单

`GET /api/auth/certification/applications`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.16。

请求摘要　school?、level?、stage?、status?、offset?、limit?

成功行为　200 ApplicationPage

源码入口　app/certification/router.py:19 get\_applications

处理说明　读取认证审核工作台的筛选结果。 Args: request: 提供共享库配置的 HTTP 请求。 admin: 已通过管理会话验证的管理员。 query: 申请筛选和分页条件。 Returns: 申请列表及筛选后的总数。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query school | 可省略 | 字符串 或 null | — |
| query level | 可省略 | 字符串 或 null | — |
| query stage | 可省略 | 字符串 或 null | — |
| query status | 可省略 | 字符串 或 null | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ApplicationPage | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead85"></a>
#### 68 · 查询已颁证书元数据

`GET /api/auth/certification/certificates`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.16。

请求摘要　account\_id?、level?、status?、offset?、limit?

成功行为　200 Page\[Certificate\]

源码入口　app/certification/router.py:61 get\_certificates

处理说明　读取当前正式证书的元数据。 Args: request: 提供共享库配置的 HTTP 请求。 admin: 已通过管理会话验证的管理员。 query: 证书筛选和分页条件。 Returns: 已颁发证书的分页结果。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query account\_id | 可省略 | 字符串 或 null | — |
| query level | 可省略 | 字符串 或 null | — |
| query status | 可省略 | 字符串，默认 "passed"，固定 "passed" | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · Page\_Certificate\_ | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead86"></a>
#### 69 · 读取申请状态和审核摘要

`GET /api/auth/certification/applications/{application_id}`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.17。

请求摘要　application\_id

成功行为　200 ApplicationDetail

源码入口　app/certification/router.py:36 get\_application

处理说明　查询申请当前状态及已保存的审核摘要。 Args: request: 提供共享库配置的 HTTP 请求。 admin: 已通过管理会话验证的管理员。 application\_id: 认证记录的业务主键。 Returns: 申请详情及材料关联的可用状态。 Raises: HTTPException: 申请不存在时返回 404。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path application\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ApplicationDetail | 成功 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-70-81"></a>
### 70–81 路线、组织与人员维护

<a id="_ApiHead88"></a>
#### 70 · 归档路线并记录原因

`POST /api/auth/learning/routes/{route_id}/archive`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.18。

请求摘要　expected\_updated\_at、reason

成功行为　200 ArchiveResult

源码入口　app/learning/route\_workflow.py:56 archive\_route

处理说明　按预期版本归档路线，保留分发名单和发布快照。 Args: request: 提供请求来源和共享库配置。 admin: 已认证的管理员。 body: 预期版本与归档原因。 route\_id: 路线业务编号。 Returns: 归档状态及时间。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path route\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · ArchiveRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |
| reason | 必填 | 字符串，最短 1，最长 1000 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ArchiveResult | 成功 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead89"></a>
#### 71 · 登记路线错配

`POST /api/auth/learning/route-match-feedback`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.18。

请求摘要　route\_id、student\_id、reason

成功行为　201 FeedbackResult

源码入口　app/learning/route\_workflow.py:93 report\_mismatch

处理说明　登记反馈供后续人工调整名单。 Args: request: 提供请求来源和共享库配置。 admin: 已认证的管理员。 body: 路线、学员与反馈原因。 Returns: 反馈编号及时间。

请求体　application/json · 必填 · FeedbackRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| reason | 必填 | 字符串，最短 1，最长 1000 | — |
| route\_id | 必填 | 字符串，最短 1，最长 256 | — |
| student\_id | 必填 | 字符串，最短 1，最长 256 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · FeedbackResult | 成功 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead90"></a>
#### 72 · 按样本试算路线匹配

`POST /api/auth/learning/route-matches/preview`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.19。

请求摘要　student\_ids、candidates

成功行为　200 Preview

源码入口　app/learning/route\_match.py:137 preview\_route\_matches

处理说明　为管理端表单试算候选规则。 Args: request: 提供共享库配置的请求。 admin: 已认证的管理端用户。 body: 学员样本和显式候选条件。 Returns: 每个样本的推荐、冲突或未匹配原因。

请求体　application/json · 必填 · app\_\_learning\_\_route\_match\_\_PreviewRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| candidates | 必填 | 数组〈MatchCandidate〉，至少项数 1，最多项数 30 | — |
| student\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 500 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_learning\_\_route\_match\_\_Preview | 成功 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead91"></a>
#### 73 · 查询部门与训练营索引

`GET /api/auth/organizations`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.20。

请求摘要　kind?、camp\_year?

成功行为　200 OrganizationDirectory

源码入口　app/organizations/router.py:54 list\_organizations

处理说明　按组织类别或训练营期次读取索引。 Args: request: 提供共享库配置。 admin: 已认证的后台管理员。 kind: 可选组织类型。 camp\_year: 可选训练营年份。 Returns: 已有成员记录的组织和训练营数据来源状态。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query kind | 可省略 | 字符串 或 null | — |
| query camp\_year | 可省略 | 整数 或 null | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · OrganizationDirectory | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead92"></a>
#### 74 · 查询组织和分页名单

`GET /api/auth/organizations/{organization_id}`

验证　源码与 OpenAPI 已核对，年级已通过隔离 PostgreSQL 只读角色回归。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.20。

请求摘要　organization\_id、school?、offset?、limit?

成功行为　200 OrganizationDetail。部门及训练营的 `members.items[].grade` 始终返回，类型为字符串或 `null`。取成员档案原值（例如 `"2025级"`），未填写、空字符串或历史库缺少年级属性时返回 `null`。

源码入口　app/organizations/router.py:73 get\_organization

处理说明　按索引返回的 ID 读取组织详情及名单。 Args: request: 提供共享库配置。 admin: 已认证的后台管理员。 organization\_id: 索引返回的组织标识。 school: 可选的学校筛选值。 offset: 跳过的匹配成员数。 limit: 一页的最大成员数。 Returns: 组织摘要与稳定排序的成员页。 Raises: HTTPException: 组织不存在或缺少对应数据源。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path organization\_id | 必填 | 字符串，最短 1，最长 256 | — |
| query school | 可省略 | 字符串 或 null | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · OrganizationDetail | 成功 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead93"></a>
#### 75 · 课程或集体学习报告预览

`GET /api/auth/learning/progress/course-summary`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.21。

请求摘要　school?、route\_id?、version\_id?、camp\_year?、offset?、limit?

成功行为　200 CourseSummaryPage

源码入口　app/learning/course\_summary.py:40 course\_summary

处理说明　用现存报名和其完成标记计算每个课程版本的完成率。 Args: request: 提供共享库连接配置。 admin: 已认证的管理员。 school: 选填的学校精确匹配值。 route\_id: 选填的当前学员路线 ID。 version\_id: 选填的报名绑定课程版本 ID。 camp\_year: 选填的参营年份。 offset: 跳过的汇总行数。 limit: 一页最多返回的汇总行数。 Returns: 按课程和版本分页的完成计数及来源缺失标识。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| query school | 可省略 | 字符串 或 null | — |
| query route\_id | 可省略 | 字符串 或 null | — |
| query version\_id | 可省略 | 字符串 或 null | — |
| query camp\_year | 可省略 | 整数 或 null | — |
| query offset | 可省略 | 整数，默认 0，最小 0，最大 1000000 | — |
| query limit | 可省略 | 整数，默认 20，最小 1，最大 100 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · CourseSummaryPage | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead94"></a>
#### 76 · 批量调整部门成员与职务

`PATCH /api/auth/departments/{department_id}/members`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.22。

请求摘要　expected\_revision、changes

成功行为　200 DepartmentBatchResult

源码入口　app/organizations/department\_mutations.py:140 update\_department\_members

处理说明　校验管理权限并原子提交部门成员调整。 Args: request: 当前请求，含可信来源信息。 admin: 已认证的后台管理员。 department\_id: 组织索引返回的部门 ID。 batch: 预期版本和成员最终状态。 Returns: 部门的新版本和批次结果。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path department\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · DepartmentBatch

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈DepartmentChange〉，至少项数 1，最多项数 100 | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · DepartmentBatchResult | 成功 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead95"></a>
#### 77 · 批量调整当期训练营小组组长

`POST /api/auth/camps/{camp_year}/leader-changes`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.23。

请求摘要　camp\_year、changes

成功行为　200 LeaderBatchResult

源码入口　app/organizations/camp\_groups.py:133 change\_leaders

处理说明　按训练营期次提交小组组长变更。 Args: request: 含可信来源的后台请求。 admin: 已认证的后台管理员。 camp\_year: 训练营期次。 batch: 一批小组组长变更。 Returns: 变更后的小组列表。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path camp\_year | 必填 | 整数，最小 1900，最大 9999 | — |

请求体　application/json · 必填 · LeaderBatch

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈LeaderChange〉，至少项数 1，最多项数 100 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · LeaderBatchResult | 成功 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead96"></a>
#### 78 · 批量撤销助教任期

`POST /api/auth/teaching-assistant-revocations`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.24。

请求摘要　assistant\_ids、reason

成功行为　200 RevocationResult

源码入口　app/teaching\_assistants/revocations.py:96 revoke\_assistants

处理说明　通过成员写连接撤销指定助教任期。 Args: request: 含可信来源的请求。 admin: 已认证的管理员。 batch: 撤任的任期标识和原因。 Returns: 按请求顺序排列的结果。

请求体　application/json · 必填 · RevocationBatch

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assistant\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 100 | — |
| reason | 必填 | 字符串，最短 1，最长 2000 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_teaching\_assistants\_\_schemas\_\_RevocationResult | 成功 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead97"></a>
#### 79 · 任命协会或训练营助教

`POST /api/auth/teaching-assistant-appointments`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.25。

请求摘要　account\_id、assistant\_type、camp\_year（训练营必填）

成功行为　200 AppointmentResult

源码入口　app/teaching\_assistants/appointments.py:85 appoint\_assistant

处理说明　通过专用成员写连接提交助教任命。新任命缺少类别或传 null 返回 422，历史无类别任期仍可在分配时补登记。 Args: request: 当前请求，包含来源信息。 admin: 已认证的后台管理员。 body: 待任命成员和任命范围。 Returns: 任命结果及助教任期 ID。

请求体　application/json · 必填 · Appointment

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| assistant\_type | 必填 | 字符串，枚举 \["association","camp"\] | — |
| camp\_year | 可省略 | 整数 或 null | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_teaching\_assistants\_\_schemas\_\_AppointmentResult | 成功 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead98"></a>
#### 80 · 整体保存助教分工

`PUT /api/auth/teaching-assistants/{assistant_id}/assignments`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　业务管理员会话、可信 Origin、成员专用写入配置。见 §3.3.26。

请求摘要　可选的 kind 和 camp\_year，以及 expected\_revision、course\_ids、route\_ids、grades、classroom\_ids

成功行为　200 ScopeResult。类别、营期或四类分工变化后返回新 revision。旧版本返回 409，相同版本及相同内容重复保存维持原版本。切换已有类别会清空不兼容的分工。

源码入口　app/teaching\_assistants/scopes.py:173 update\_scope

处理说明　保存指定助教任期的最新分工。 Args: request: 提供可信来源校验信息的请求。 admin: 已认证的管理员。 assistant\_id: 助教目录返回的任期标识。 body: 预期版本及四类完整范围。 Returns: 保存后的分工及最新版本。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path assistant\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · ScopeUpdate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| kind | 可选 | association、camp 或 null | 省略或为空时保留已有类别 |
| camp\_year | 可选 | 1900 至 9999 的整数或 null | 指定 camp 时提供该成员所属期次，其他类别不传或传 null |
| classroom\_ids | 必填 | 数组〈字符串〉，最多项数 100 | — |
| course\_ids | 必填 | 数组〈字符串〉，最多项数 100 | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| grades | 必填 | 数组〈字符串〉，最多项数 100 | — |
| route\_ids | 必填 | 数组〈字符串〉，最多项数 100 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ScopeResult | 成功 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead99"></a>
#### 81 · 教师批量确认课程完成

仅在任课教师主动提交并通过授课范围、课程状态、选课版本与幂等校验后确认完成。此操作独立于作业收讫，不代签作业，不更改学员提交或助教审核记录。

`POST /api/auth/learning/course-confirmations`

验证　隔离跨端，教师确认与培养任务进度并发回归。

待验收　目标环境真实调用与页面确认。

权限　教师本人的后台会话、可信 Origin、教师档案映射和课程归属检查。见 §3.3.27。

请求摘要　course\_id、version\_id、account\_ids、evidence、idempotency\_key

成功行为　200 ConfirmationResult

源码入口　app/learning/course\_confirmations.py:153 confirm\_course

处理说明　使用教师的后台会话提交单个课程版本的批量确认。 Args: request: 当前请求，包含来源及认证模式。 admin: 已认证的后台管理员。 body: 确认范围、依据与幂等键。 Returns: 批次流水标识及逐项结果。

请求体　application/json · 必填 · Confirmation

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 100 | — |
| course\_id | 必填 | 字符串，最短 1，最长 200 | — |
| evidence | 必填 | 字符串，最短 1，最长 2000 | — |
| idempotency\_key | 必填 | 字符串，格式约束 "^\[a-zA-Z0-9.\_:-\]{1,128}$" | — |
| version\_id | 必填 | 字符串，格式 "uuid" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ConfirmationResult | 成功 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-82-90"></a>
### 82–90 认证、开户、任免与徽章图标

<a id="_ApiHead101"></a>
#### 82 · 下载已签发 PDF

`POST /api/auth/certification/certificate-exports`

验证　隔离 HTTP 使用测试 PDF，覆盖 20 件 / 25 MiB 及超限。

待验收　正式模板与签发 PDF、部署后下载和并发容量。

权限　管理员会话和可信 Origin。见 §3.3.28。

请求摘要　certificate\_ids

成功行为　200 ZIP 附件

接入规则　certificate\_ids 须为 1–20 个不同 ID。单份 PDF 上限 5 MiB，整批上限 25 MiB，超过任一上限返回 413。错误响应按 JSON 处理。

源码入口　app/certification/exports.py:116 export\_certificates

处理说明　校验管理员会话，查证书签发状态并下载 ZIP。 Args: request: 传入的 HTTP 请求及应用配置。 admin: 已认证的管理员会话。 body: 按顺序请求的一批证书 ID。 Returns: 附件方式下载的 ZIP 文件。

请求体　application/json · 必填 · ExportRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| certificate\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 20 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/zip · 二进制 / File，格式 "binary" | 成功。响应头 Content-Disposition |
| 401 | application/json · {detail: 字符串} | 未登录或会话失效 |
| 403 | application/json · {detail: 字符串} | 请求来源不受信任 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 413 | 见通用错误体 | 文件或请求超限 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead102"></a>
#### 83 · 由成员档案开通普通后台管理员

`POST /api/auth/admin-appointments`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　local 模式的超管会话和可信 Origin。见 §3.3.29。

请求摘要　items

成功行为　201 任命清单

源码入口　app/admin\_accounts/appointments.py:164 appoint

处理说明　为每位选中的成员创建普通管理员账号，批次整体提交。 Args: body: 成员主键和开户口令列表。 request: 提供认证与成员查询配置的请求。 admin: 当前后台身份。 Returns: 不包含任何凭据的新建账号结果。

请求体　application/json · 必填 · AppointmentRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈AppointmentItem〉，至少项数 1，最多项数 20 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · app\_\_admin\_accounts\_\_appointments\_\_AppointmentResult | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead103"></a>
#### 84 · 停用管理员并撤销会话

`DELETE /api/auth/admin-appointments/{admin_account_id}`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　local 模式的超管会话和可信 Origin。见 §3.3.29。

请求摘要　admin\_account\_id

成功行为　200 撤任回执

源码入口　app/admin\_accounts/appointments.py:203 revoke

处理说明　停用账号并清空现有会话，保留账号和成员绑定。 Args: admin\_account\_id: 要撤任的本端后台账号 UUID。 request: 携带会话和可信浏览器来源的请求。 admin: 当前后台身份。 Returns: 停用状态及操作结果。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path admin\_account\_id | 必填 | 字符串，格式 "uuid" | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · app\_\_admin\_accounts\_\_appointments\_\_RevocationResult | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead104"></a>
#### 85 · 终审退回并记录补充项

`POST /api/auth/certification/applications/{application_id}/returns`

验证　部分隔离跨端，实际管理退回后培养端本人回读。

待验收　实际学员补交、真实部长初审及正式签发。

权限　共享认证管理员会话和可信 Origin。见 §3.3.30。

请求摘要　stage、expected\_status、reason、supplement\_items?

成功行为　200 终审回执

接入规则　新操作只受理 minister\_approved，退回后进入 rejected。符合重放条件时返回原回执。见 §3.3.30。

源码入口　app/certification/commands.py:225 return\_application

处理说明　保存终审退回结果及补充要求，原认证记录进入 rejected。 Args: request: 已通过来源校验的请求。 admin: 发起终审的共享管理员。 body: 预期阶段、状态、退回原因及补充项。 application\_id: 可含斜杠的认证申请编号。 Returns: 申请驳回回执。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path application\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　application/json · 必填 · ReturnRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_status | 必填 | 字符串，枚举 \["submitted","minister\_approved","processing","rejected","passed"\] | — |
| reason | 必填 | 字符串，最短 1，最长 1000 | — |
| stage | 必填 | 字符串，固定 "admin\_review" | — |
| supplement\_items | 可省略 | 数组〈SupplementItem〉，最多项数 20 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ReviewReceipt | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead105"></a>
#### 86 · 批量终审确认或驳回

`POST /api/auth/certification/reviews`

验证　部分隔离跨端，实际管理终审与培养端回读，初审和补交用 SQL 夹具。

待验收　真实补交和部长初审至正式签发的全链路。

权限　共享认证管理员会话和可信 Origin。见 §3.3.30。

请求摘要　items

成功行为　200 逐项结果

接入规则　新操作只受理 minister\_approved。通过进入 processing，拒绝进入 rejected。HTTP 200 的 items 中可能包含逐项 404 或 409。见 §3.3.30。

源码入口　app/certification/commands.py:246 review\_applications

处理说明　批量保存后台终审决定，逐项返回不存在和状态冲突。 Args: request: 已通过来源校验的请求。 admin: 发起终审的共享管理员。 body: 一条或多条后台终审决定。 Returns: 与请求顺序一致的逐项结果。 Raises: HTTPException: 写入服务不可用时返回 503，并回滚本次批量写入。

请求体　application/json · 必填 · BatchReviewRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈ReviewItem〉，至少项数 1，最多项数 50 | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · BatchReviewResult | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead106"></a>
#### 87 · 开户名单预览

`POST /api/auth/member-account-imports/preview`

验证　隔离 HTTP，实际开户及培养端登录链路的预览前置操作。

待验收　目标环境真实调用与页面确认。

权限　共享认证业务管理员会话和可信 Origin。见 §3.3.31。

请求摘要　rows、affiliation?、camp_year?。训练营归属要求指定已有参营年度。

成功行为　200 逐行校验结果

源码入口　app/members/account\_imports.py:143 preview\_accounts

处理说明　先校验批次归属和年份，再逐行校验格式、名单内重复及现有账号冲突。详见第 3.3.31 节。

请求体　application/json · 必填 · app\_\_members\_\_account\_imports\_\_PreviewRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| rows | 必填 | 数组〈未限定〉，至少项数 1，最多项数 100 | — |
| affiliation | 可省略 | association 或 camp，默认 association | 整批归属 |
| camp_year | 可省略 | 1000–9999 的整数或 null | camp 必填已存在的年份，association 不得传非空值 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · PreviewResult | 成功 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |

<a id="_ApiHead107"></a>
#### 88 · 为有效学员登记最高等级及正式证书

`POST /api/auth/certification/manual-awards`

验证　源码与 OpenAPI 已核对。

待验收　目标环境真实调用与页面确认。

权限　共享认证管理员会话和可信 Origin。见 §3.3.32。

请求摘要　account\_id、level、evidence、idempotency\_key、certificate\_id

成功行为　200 授级回执

源码入口　app/certification/manual\_awards.py:169 create\_manual\_award

处理说明　从受管证书登记一笔独立的最高等级授予。 Args: request: 通过 Origin 校验的 HTTP 请求。 admin: 已认证的后台管理员。 body: 学员、等级、依据、幂等键和证书编号。 Returns: 与正式证书编号绑定的授级回执。

请求体　application/json · 必填 · ManualAwardRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| certificate\_id | 必填 | 字符串，格式 "uuid" | — |
| evidence | 必填 | 字符串，最短 1，最长 1000 | — |
| idempotency\_key | 必填 | 字符串，格式 "uuid" | — |
| level | 必填 | 字符串，固定 "卓越" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · AwardReceipt | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 413 | 见通用错误体 | 文件或请求超限 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead108"></a>
#### 89 · 确认开通培养账号

`POST /api/auth/member-account-imports/confirm`

验证　实际双 API 隔离回归，培养端登录和会话回读。

待验收　现场开户、期次名单及角色授权。

权限　共享认证业务管理员会话和可信 Origin。见 §3.3.31。

请求摘要　preview\_id、idempotency\_key、skip\_invalid

成功行为　200 开户回执

源码入口　app/members/account\_imports.py:193 confirm\_accounts

处理说明　将有效预览原子写入共享培养账号、成员档案、学员任期和身份绑定。 Args: request: 携带来源及应用配置的请求。 admin: 发起预览的共享业务管理员。 body: 待确认的预览编号和幂等键。 Returns: 开户回执。初始口令仅随首次成功响应返回。 Raises: HTTPException: 权限不足、预览不可用、存在冲突或写入失败。

请求体　application/json · 必填 · ConfirmRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| idempotency\_key | 必填 | 字符串，格式 "uuid" | — |
| preview\_id | 必填 | 字符串，格式 "uuid" | — |
| skip\_invalid | 可选 | 布尔，默认 false | 预览包含异常行时必须显式传 true，仅提交通过的行。 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ConfirmResult | 成功 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead109"></a>
#### 90 · 读取徽章固定的资料图标

`GET /api/auth/badges/{badge_id}/icon`

验证　双 API 隔离验证固定版本，并核对培养端本人读取权限。

待验收　目标环境真实图标和资料目录。

权限　管理会话 Cookie，角色与业务限制参见 3.3。 业务规则见 3.3.7。

请求摘要　badge\_id

成功行为　200 PNG、JPEG 或 WebP 二进制

源码入口　app/badges/router.py:238 get\_badge\_icon

处理说明　读取管理员可见徽章的固定光栅图标。 Args: request: 提供业务库配置的 HTTP 请求。 admin: 当前管理会话身份。 badge\_id: 徽章标识。 Returns: 图标的原始二进制内容及实际媒体类型。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path badge\_id | 必填 | 字符串，最短 1，最长 256 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | image/jpeg · 二进制 / File，格式 "binary" / image/png · 二进制 / File，格式 "binary" / image/webp · 二进制 / File，格式 "binary" | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-91-93"></a>
### 91–93 P01 密码重置与首次改密

<a id="_ApiHead111"></a>
#### 91 · 成员管理

`POST /api/auth/members/{account_id}/password-reset`

验证　两套真实 ASGI 应用 + 隔离 PostgreSQL 18，培养端实际改密及重新登录。管理 Web 使用模拟 API。

待验收　共享库迁移、正式账号与浏览器全链路。

权限　普通管理员或超管会话和可信 Origin。使用成员业务 ID。见 §3.3.34。

请求摘要　成员业务 ID、管理员 Cookie、可信 Origin

成功行为　200 ResetResult

接入规则　成员业务 ID 最长 200 字符。未绑定返回 404，多重绑定返回 409。成功响应仅本次返回六位临时密码。

源码入口　app/auth/password\_reset.py:114 reset\_service\_password

处理说明　为成员关联的服务平台登录账号签发临时密码。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path account\_id | 必填 | 字符串 | — |

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ResetResult | 成功 |
| 401 | application/json · {detail: 字符串} | 未登录或会话失效 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 409 | 见通用错误体 | 状态、版本或幂等冲突 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead112"></a>
#### 92 · 后台账号管理

`POST /api/auth/admin-accounts/{admin_account_id}/password-reset`

验证　管理端隔离 HTTP + PostgreSQL，覆盖角色和账号隔离。

隔离验收覆盖管理员角色与旧会话失效。

权限　超管会话和可信 Origin，目标为普通后台管理员。见 §3.3.34。

请求摘要　后台账号 ID、超管 Cookie、可信 Origin

成功行为　200 ResetResult

接入规则　后台账号 ID 最长 256 字符。不存在返回 404，受保护返回 403，冲突返回 409。成功响应仅本次返回六位临时密码。

源码入口　app/auth/password\_reset.py:120 reset\_admin\_password

处理说明　由超级管理员重置普通管理员的后台密码。

| 位置及字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| path admin\_account\_id | 必填 | 字符串 | — |

请求体　必填正整数 expected_role_version。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · ResetResult | 成功 |
| 401 | application/json · {detail: 字符串} | 未登录或会话失效 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | 见通用错误体 | 资源、归属或功能不可用 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead113"></a>
#### 93 · 后台首次改密

`POST /api/auth/password-change`

验证　管理端隔离 HTTP 与单次消费回归，管理 Web 使用模拟 API。

待验收　目标环境强制改密及重新登录页面。

权限　本端临时登录签发的 change\_token 和可信 Origin。见 §3.3.34。

请求摘要　change\_token、new\_password、可信 Origin

成功行为　204 空正文

接入规则　204 无响应体，前端应返回登录页，用新密码重新登录。

源码入口　app/auth/password\_reset.py:152 change\_admin\_password

处理说明　持限改密令牌替换临时密码，成功后重新登录。

请求体　application/json · 必填 · ChangeBody

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| change\_token | 必填 | 字符串，最短 1，最长 4096，格式 "password" | — |
| new\_password | 必填 | 字符串，最短 12，最长 128，格式 "password" | — |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 204 | 空正文 | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-94-96"></a>
### 94–96 批量人工授级与助教选项

<a id="_ApiHead117"></a>
#### 94 · 批量授级预览

`POST /api/auth/certification/manual-awards/batch/preview`

验证　真实 ASGI 应用 + 隔离 PostgreSQL，覆盖在训判定、已授等级、证书占用与逐人失败口径；管理 Web 使用模拟 API。

待验收　页面批量预览交互、目标环境出具方证书目录。

权限　共享认证管理员会话和可信 Origin，且须启用人工授级写入并配置专用库，未启用返回 503。见 §3.3.35。

请求摘要　level、evidence、items、idempotency\_key?

成功行为　200 BatchPreview，按输入顺序返回逐人 account\_id、eligible、message

接入规则　单批 1–50 人，为空或超出返回 422。只读：不写证书、不写授级流水、不消费幂等键。逐人不可授级时 eligible=false，message 给出原因（学员不存在、不在训、无有效学员任期、已获得该等级、缺证书、证书已使用）。批次内学员重复或证书重复返回 422。

源码入口　app/certification/manual\_award\_batches.py:251 preview\_manual\_award\_batch

处理说明　逐人检查学员档案、在训状态、未结束的学员任期、已授等级与受管证书，供提交前确认。

请求体　application/json · 必填 · BatchPreviewRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| level | 必填 | 字符串，枚举：初阶、中阶、高阶、卓越 | 本批统一登记的等级 |
| evidence | 必填 | 字符串，最短 1，最长 1000 | 授级依据，整批共用 |
| items | 必填 | 数组，最短 1，最长 50 | 逐人授级项 |
| items[].account\_id | 必填 | 字符串，最短 1，最长 256 | 学员业务 ID |
| items[].certificate\_id | 必填 | 字符串，格式 UUID 或 null | 该学员的受管证书；无证书传 null |
| idempotency\_key | 可选 | 字符串，格式 UUID | 预览不校验，提交时必填 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · BatchPreview | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 422 | application/json · {detail: 字符串} | 请求格式或业务字段无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead118"></a>
#### 95 · 提交批量人工授级

`POST /api/auth/certification/manual-awards/batch`

验证　隔离 PostgreSQL 覆盖整批提交、幂等回放、异参 409 与逐人失败整批回滚；管理 Web 使用模拟 API。

待验收　目标环境正式证书目录、档案触发器与页面回执展示。

权限　共享认证管理员会话和可信 Origin；与 94 相同的人工授级写入配置。见 §3.3.35。

请求摘要　level、evidence、items、idempotency\_key

成功行为　201 BatchReceipt，按输入顺序返回逐人回执

接入规则　提交时逐人重做资格检查并锁住学员行，任一人失败整批回滚，外层状态码取该人错误码、响应体为 {detail: {account\_id, message}}：学员不存在 404，状态或证书冲突 409，缺证书或证书 UUID 格式无效 422，证书文件超限 413。同一操作者用同一幂等键和相同参数重试回放原回执（201），参数不同返回 409。

源码入口　app/certification/manual\_award\_batches.py:268 create\_manual\_award\_batch

处理说明　在单事务内写入正式证书、更新账号档案并登记授级批次流水。

请求体　application/json · 必填 · BatchSubmitRequest

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| level | 必填 | 字符串，枚举：初阶、中阶、高阶、卓越 | 本批统一登记的等级 |
| evidence | 必填 | 字符串，最短 1，最长 1000 | 授级依据，整批共用 |
| items | 必填 | 数组，最短 1，最长 50 | 逐人授级项 |
| items[].account\_id | 必填 | 字符串，最短 1，最长 256 | 学员业务 ID |
| items[].certificate\_id | 必填 | 字符串，格式 UUID | 该学员的受管证书，不接受 null |
| idempotency\_key | 必填 | 字符串，格式 UUID | 幂等键，按操作者与整批生效 |

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 201 | application/json · BatchReceipt | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 404 | application/json · {detail: {account\_id, message}} | 该学员不存在 |
| 409 | application/json · {detail: {account\_id, message}} | 状态、证书或幂等键冲突 |
| 413 | application/json · {detail: {account\_id, message}} | 证书文件超过大小限制 |
| 422 | application/json · {detail: {account\_id, message}} 或 {detail: 字符串} | 该人字段无效，或请求体整体无效 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="_ApiHead119"></a>
#### 96 · 分配可选项

`GET /api/auth/teaching-assistants/options`

验证　隔离 PostgreSQL 覆盖年级、课程与教室映射；管理 Web 使用模拟 API。

待验收　目标环境共享库角色授权与页面选项联动。

权限　普通管理员或超管会话和可信 Origin。见 §3.3.36。

请求摘要　无请求体

成功行为　200 TutorOptions

接入规则　共享学习库不可读或角色缺权限时返回 503，管理 Web 据此回退到演示数据。响应只读，不写入任何表。

源码入口　app/teaching\_assistants/router.py:75 get\_options

处理说明　读取档案年级、正式已发布课程编号与名称、教室表，并按训练营年度聚合教室。

请求体　无。

| HTTP | 响应体 / 媒体类型 | 处理说明 |
| --- | --- | --- |
| 200 | application/json · TutorOptions | 成功 |
| 401 | 见通用错误体 | 会话失效或登录凭据错误 |
| 403 | 见通用错误体 | 权限或来源校验失败 |
| 503 | 见通用错误体 | 服务依赖或功能暂不可用 |

<a id="section-3-3"></a>
### 3.3 业务接口详述

#### 3.3.1 路线草稿、分发与发布（06–13、26）

路线列表按 route\_id 排序。摘要包含 route\_id、name、description、period、status、updated\_at、course\_count。详情增加有序 stages，每个阶段包含 stage\_id、level 和 courses，课程项含 course\_id、name、pos。

创建与保存草稿可传有序 stages，省略默认 \[\]。每条路线最多 3 个阶段，每阶段最多 100 门课，同一课程在一条路线中不得重复。阶段可传 stage\_id，保存已有阶段时沿用其 ID。课程项传 course\_id，prerequisite\_id 可省略或传 null。修改携带最新 expected\_updated\_at。已有路线期次固定，课程须符合期次约束。草稿更新与名单变更、发布分别提交。

管理员必须映射到路线写库中实际存在的业务账号。新建与更新草稿会校验该账号。候选搜索、分配及发布会检查当前路线写入能力。映射缺失或无效时应先核对身份，不要把管理员登录名当作成员 ID。

路线候选 `GET /api/auth/learning/students` 要求 `can_write_routes`，按姓名或账号搜索具有成员任期的账号，按账号及成员 ID 排序。每页最多 100 条，返回 `students` 和 `next_offset`。各行的 `student_id` 对应进度名单的 `id`，`linked` 表示是否存在培养登录绑定。除账号、姓名和路线信息，还返回学校、年级、部门、有效身份及历次参营部门。

Distribution 返回 students、next_offset（完整名单为 null）、revision、published\_at、published\_updated\_at。名单 PUT 是全量替换，空数组清空。expected\_assignments 只带新增成员原 route\_id 或 null，无新增则传 {}。每人最多一条路线。未分配成员可加入草稿路线，跨路线转入要求目标路线已发布。

发布至少需要一门课，同时核对草稿时间戳和名单 revision，以已保存草稿生成独立快照。Distribution 仍只返回名单和发布元数据。已发布预览通过独立的快照接口读取正文。发布后仍可编辑草稿。遇到 409，重读路线详情和名单，核对新的版本后再确认。路线快照和课程内容版本分别维护。

<a id="_ApiHead116"></a>
#### 26 · 读取最近一次发布的路线

GET /api/auth/learning/routes/{route\_id}/release 要求 admin 或 super\_admin 的管理员会话及共享学习读取权限，只需传路径参数 route\_id，按路径段编码。成功时返回 HTTP 200、JSON 和 Cache-Control: no-store。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| route\_id | string | 路线业务 ID |
| published\_at | date-time | 最近一次发布时间 |
| published\_updated\_at | date-time | 发布所用草稿的更新时间 |
| snapshot.name、snapshot.description | string | 发布时的路线名称和说明。无说明时为空字符串 |
| snapshot.stages\[\] | object | 按发布顺序排列的阶段，每项含 name 和 courses |
| snapshot.stages\[\].courses\[\] | object | 按发布顺序排列的课程，每项含 course\_id、name 和 course\_version\_id。历史快照或发布时没有独立课程版本时，管理端省略 course\_version\_id。空阶段的 courses 是空数组 |

未登录返回 401，共享学习读取权限不足返回 403，共享库不可用返回 503。未知路线与没有发布记录均返回 404，detail 分别为「路线不存在」和「路线尚未发布」。前端只使用返回的快照渲染已发布预览。草稿改名、增删课程或调整顺序须重新发布才会反映到此接口。发布时有独立课程版本的条目绑定当时最新发布版本及其名称。该课程后续发布新版本后，旧路线保持原绑定，直到路线再次发布。路线发布角色需要版本表查询权限。培养 API 回读已绑定的版本 ID，兼容省略该字段的历史快照。快照到课程列表为止，每条路线只保留最近一次发布。此接口只读已有表。

以下为虚构路线的响应示例。

{

"route\_id": "route-example",

"published\_at": "2026-12-05T06:30:00Z",

"published\_updated\_at": "2026-12-05T06:20:00Z",

"snapshot": {

"name": "初阶路线",

"description": "",

"stages": \[{"name": "初阶", "courses": \[{"course\_id": "course-c", "name": "C 语言", "course\_version\_id": "00000000-0000-4000-8000-000000000001"}\]}\]

}

}

#### 3.3.2 课程创建与任务编辑（14–19）

课程列表按 course\_id 排序，摘要含 course\_id、name、description、status、updated\_at、chapter\_count。详情提供 chapters、materials、level、periods。periods 来源是课程期次关联。章节和任务按存储顺序展示，no 用于展示，变更使用业务 ID。

创建课程当前接受期次 2026-2027，等级为初阶、中阶、高阶。name 和初始章节名称去掉首尾空白后为 1–120 字，简介最多 2000 字，初始章节最多 100 个，每项传 {name}。写入后用返回的 course\_id 回读详情。

创建和复制课程时在业务事务内登记实际管理员，由 `created_by_admin_actor_id` 保存归属。已存在的旧成员归属记录保留。独立建课还需后续保存正文的能力，见[建课条件](#write-capabilities)。

任务编辑字段为 name、description、estimated\_minutes、counts\_toward\_progress，以及可选 requirement。预计时长必传，填 `null` 或 1–1440 的整数。未填写时存储为 0。创建传 task\_id，重试沿用同一 ID。创建省略 requirement 时取 required。更新省略时保留现值，显式 null 或其他枚举值返回 422。历史记录的 requirement 仍可为 null，counts\_toward\_progress 独立存储。

修改或删除须按最新 `revision` 提交 `expected_revision`，DELETE 也需要 JSON 请求体。任务已被任一发布版本、进度或待办引用时，单项删除与整课保存移除任务均拒绝变更并回滚。遇到 409 先回读详情和引用，保留编辑内容供核对。成功删除返回 204，调用方再读课程详情。

#### 3.3.3 大作业定义和文件（20–23）

列表返回 items 和 can\_write。写入口要求业务管理员及作业专用写入配置，新增作业还需有效的业务创建人映射，仍由服务端检查来源和共享库。作业对象含 assignment\_id、course\_id、name、description、revision、requirement\_pdf、attachments。

| 表单字段 | 创建 | 更新 | 语义 |
| --- | --- | --- | --- |
| name | 必填 | 必填 | 去空白后 1–200 字 |
| description | 可省略 | 可省略 | 去空白后最多 10000 字。创建空值为 null。更新省略保留，空白清空 |
| requirement\_pdf | 必填 | 可省略 | PDF，更新省略保留原关联 |
| attachments | 可重复 | 可重复 | 新增配套资料，最终最多 5 份 |
| revision | — | 必填 | 列表回读的版本字符串 |
| remove\_attachment\_ids | — | 可重复 | 当前作业配套资料 UUID，最多 5 个且不重复 |

单文件最多 10 MiB，整个请求最多 60 MiB + 128 KiB。附件允许 .pdf、.docx、.xlsx、.pptx、.txt、.csv、.md、.zip、.7z、.png、.jpg、.jpeg、.webp。空文件、重复单值字段等返回 422。不支持的格式返回 415，大小超限返回 413。版本冲突返回 409，须回读列表再处理。尝试移除不属于本作业的附件或保存后附件超过 5 份时返回 422。

FileRef 返回 file\_id、original\_name、size\_bytes、download\_url。size\_bytes 是字节数，旧库记录缺大小时由 payload 字节数补足。API 核对课程、作业、文件归属，成功下载返回 HTTP 200、application/octet-stream、UTF-8 Content-Disposition 和 X-Content-Type-Options: nosniff。现有 Web 仅渲染同源且属于学习 API 前缀的下载 URL。仅存在旧 OSS 键的作业要求在列表中返回 null。学员提交、审核和汇报排期另属后续契约。

#### 3.3.4 学习情况与双进度（24–25）

名单 q 默认空且最长 128 字符，按姓名或账号查找。可选 route\_id 长 1–200 字符，与 q 组合使用。名单按账号、业务学员 ID 排序，空结果为 {"items":\[\],"next\_offset":null}。详情传名单 id，长度 1–200 字符，查无学员返回 404。

| 字段 | 返回或计算口径 |
| --- | --- |
| id、account、name、school、grade、department、training | id 为业务学员 ID。档案可空，training 有 active、withdrawn 和 null |
| identities、camp_departments | 当前有效任期和组长身份、历次参营部门。未设置时按空数组处理。正式部门优先，缺少正式部门时用最近一期训练营作为主显示 |
| route、routeId、routePublished | 路线名、ID、发布记录存在标记，可空 |
| currentCourse、currentCourseId、stage、tutor、percent | 唯一报名或多门中恰有一门未完成时显示该课程，全部完成时显示最后一门及 100%。没有报名但有可用发布快照时显示首阶段首门课及 0%，不创建学习事实 |
| courses\[\].total、courses\[\].required | 基于实时读取的任务定义和进度记录累计。total.count 计所有 counts=true 的任务，required.count 只计其中 requirement=required 的任务。各自 done 计对应集合内 done=true 的任务。历史未分类计入项只进总进度 |
| courses\[\].percent、courses\[\].requiredPercent | 各使用对应 done/count 四舍五入到整数百分比。分母 0 返回 null |
| courses[].state、courses[].version、courses[].versionId | `completed`、`learning`、`not-started`。版本号与版本 ID 可空，旧报名可能未绑定 |
| courses\[\].chapters\[\].accessible、tasks\[\].done | 开放状态来自共享库，可空。任务无记录 = null，已完成 = true，撤销后 = false |
| events、badges | 动态来自报名开始、完成及任务更新时间，倒序最多 30 条。徽章来自历史颁发记录 |

#### 3.3.5 成员名单与档案（27–28，对应 A03–A04）

名单按登录账号、成员 ID 排序。q 对姓名和登录账号做不区分大小写的子串搜索，school 精确匹配，多个筛选条件取交集。

响应使用 `MemberPage`。`matched_count` 为分页前命中人数，`next_offset` 为下一页偏移量。`grade`、`department`、`identity`、`association_status`、`training_status` 可以组合。主部门优先取正式部门，否则使用最近一期训练营。部门筛选同时匹配 `camp_departments` 的各参营年份。

`identity` 支持 `student`、`ta`、`lecturer`、`department_officer`、`department_head`、`camp_leader`。`roles` 来自未结束的成员任期和训练营组长关系，与后台账号角色分开。`training_status` 为 `active`、`withdrawn` 或 `null`，与协会状态独立。

按业务 `account_id` 取详情。`camp_years` 为参营年份，来源不可用时为 `null`，已知没有记录时为空数组。`association_status` 以显式值优先，无记录时有参营年份默认 `non_association`，否则默认 `in_association`。通过 #28a 单独更新，保存后使用返回的新修订号。

两项 GET 均要求管理员会话，响应带 Cache-Control: no-store。未认证返回 401，禁止读取返回 403，共享业务库不可用返回 503，详情查无档案返回 404。

已在共享开发库只读事务验证查询和活跃学员筛选，HTTP 行为经本地模拟测试验证。Web 调用及登录联调待接入。

#### 3.3.6 后台账号目录（29–30，对应 A13–A14）

两类已登录管理员均可读，状态取自账号停用时间。名单按登录名、账号 ID 排序，关键词匹配登录名或显示名，支持角色及状态筛选。详情找不到返回 404。响应字段仅含账号公开信息，凭据字段不参与查询。

目录与登录采用相同账号来源。shared 模式返回 active，筛选 disabled 得到空页，member\_account\_id 为 null。local 模式读取停用状态和成员绑定，支持 disabled 筛选。后台管理员任免见 §3.3.29。

#### 3.3.7 通知与徽章（31–38、90，对应 A47–A54 及图标读取）

两个模块均要求管理员会话。发送、发布类写入，以及使用 POST 的名单预览均校验浏览器 Origin。预览只读取候选成员，发送以提交时匹配结果为准。

通知和徽章写入默认关闭，分别通过 ADMIN\_NOTIFICATION\_WRITE\_ENABLED 和 ADMIN\_BADGE\_WRITE\_ENABLED 启用，并使用对应的 ADMIN\_NOTIFICATION\_WRITE\_DATABASE\_URL 和 ADMIN\_BADGE\_WRITE\_DATABASE\_URL。查询和名单预览使用 LEARNING\_DATABASE\_URL。三条连接应指向同一共享业务库，写连接缺失或权限不足时返回 503。本地认证通过 ADMIN\_ENGAGEMENT\_OPERATOR\_MAP 映射共享管理员。隔离回归已覆盖独立读写角色，目标环境的迁移与授权待验收。

发送与批量颁发支持幂等请求，同键异参返回 409。徽章编辑通过 expected\_version 检测冲突。创建时须在 HTTPS image\_url 与资料 icon\_file\_id 中选择一个，编辑可省略两项以保留图标。local 普通管理员可选择本人活跃的通用 PNG、JPEG 或 WebP 资料，业务管理员可选择任意此类资料。配置成功后固定当前内容版本，返回 icon\_file\_id 和 icon\_content\_version，image\_url 指向管理会话可访问的图标接口。改回 HTTPS 会解除绑定。培养端 GET /api/me/badges 将资料图标改写为本服务的 GET /api/me/badges/{badge\_id}/icon。隔离库验证仅已获颁的学员可读取固定版本，其他账号和未绑定账号返回 404，匿名返回 401。外部 HTTPS 图片继续使用原地址。

接收人按显式账号，或符合角色与部门条件的成员圈选并去重。助教任务必须提供 Unix 毫秒截止时间。部分账号不可达时，可返回 201 和 partially\_sent。发送记录与收件记录在同一事务提交。 recipient\_count 统计已写入站内收件记录的去重成员数。培养端可见性还取决于当前登录账号的成员绑定及该账号的收件记录是否已删除。

批量颁发包含无效成员时整批拒绝，已有颁发记录按徽章与持有人去重。流水时间区间含起点、不含终点。

隔离 PostgreSQL 18 验证管理端发送与颁发后，培养端通过 GET /api/me/notifications 和 GET /api/me/badges 能读回本人记录。测试覆盖分页、未绑定与其他账号、删除通知过滤、读取后保留未读及徽章停用后保留颁发历史。两个读取接口默认 limit=20，上限 100，返回 items 与 next\_offset。培养端通知接口已在隔离库验证回读 kind 和 deadline\_at\_ms。历史记录或未安装通知扩展表时返回 legacy 和 null。任务完成状态仍待接入。

#### 3.3.8 座位管理（39–48，对应 A55–A64）

查询按 camp\_year 返回占用。旧库缺布局时，教室和布局查询可返回未配置状态，年度成员及个人座位查询依赖座位迁移，缺失时返回 503。

分配和换座要求同时传 expected\_current\_seat\_id 和 expected\_target\_account\_id，缺少原座或目标为空时对应传 null。清空时提交 expected\_seat\_id。编辑布局时提交 expected\_layout\_revision。收到 409 后重新查询，再确认操作。

预览上传 XLSX，限 2 MiB 和 40 × 40 格。target\_classroom\_id 与 new\_classroom\_name 二选一。工作表校验未通过时 preview\_id 为 null。确认时提交当前操作者生成的有效预览 ID。

当前实现将座位写入限定为业务管理员，要求可信 Origin、SEATING\_WRITE\_ENABLED 和独立的 SEATING\_WRITE\_DATABASE\_URL。隔离 PostgreSQL HTTP 回归已覆盖换座、版本冲突及分配与停用并发。共享环境迁移与前端联调待验收。

#### 3.3.9 资料目录（49–51，对应 A38–A40）

GET 查询指定父目录的直接子节点。省略 parent\_id 查询根目录。默认只列出活跃目录，业务管理员可以带 include\_archived=true 一起查询归档节点。

PATCH 须带 expected\_version，省略字段保留原值，显式 parent\_id: null 移到根目录。同分类同级名称按大小写不敏感去重，禁止环、跨分类移动、归档含活跃子节点或资料的目录。版本或目录状态冲突返回 409。

local 普通管理员可以浏览活跃目录，写入须业务管理员、可信 Origin，以及 ADMIN\_LIBRARY\_WRITE\_ENABLED 和独立的 ADMIN\_LIBRARY\_WRITE\_DATABASE\_URL。目录迁移须先于资料文件迁移。临时 PostgreSQL 已验证目录防环、同名约束和版本冲突，资料文件 HTTP 回归覆盖了活跃文件对目录归档的限制。

##### 图 3-35 资料目录计数

资料库页面从目录列表和目录路径获取直接内容数量，根目录列表另提供整棵活跃子树的文件数。两项读取均要求有效的管理会话 Cookie，使用学习库只读连接。

| 方法和路径 | 请求 | HTTP 200 JSON |
| --- | --- | --- |
| `GET /api/auth/library/folders` | 见 [49](#_ApiHead64) | `FolderPage` 的每个 `items[]` 均为 `FolderListItem`。仅省略 `parent_id` 的根目录列表返回 `subtree_file_count`，统计范围以本页返回的根目录为起点，空页返回 `{"items":[],"next_offset":null}`。 |
| `GET /api/auth/library/folders/{folder_id}/path` | `folder_id` 为必填 UUID，无查询参数或请求体 | 从根到目标的数组。祖先项为 `Folder`，省略计数字段。末项为 `FolderWithCounts`，目标为根目录时唯一一项即含计数。 |

- `child_folder_count` 统计未归档的直接子目录。`file_count` 统计直接挂在当前目录下、未归档且对调用者可见的文件。local 普通管理员只计入当前认证模式下本人上传的文件，业务管理员计入所有上传者的文件。
- 两个直接计数字段保留原口径。`subtree_file_count` 按文件记录计数，包含活跃根目录及沿未归档目录可达的各级活跃后代。归档节点及其分支不纳入子树统计，未归入目录的文件不计入。若业务管理员通过 `include_archived=true` 查到归档根目录，则其子树计数在统计可用时为 `0`。子目录列表、目录路径和目录写入响应省略此字段。
- 来源可查询且无匹配时返回 `0`。文件来源缺表、缺列、无读取权限、锁不可用或查询超时时，目录读取仍返回 200，保留子目录数，受影响的文件计数字段返回 `null`。
- 新建和修改目录仍返回 `Folder`，省略计数字段。需要最新计数时重新读取目录列表或路径。

例如 `GET /api/auth/library/folders?limit=1` 返回 HTTP 200。

```json
{"items":[{"folder_id":"a2a3ac29-f85b-4890-933b-9f5defdadfb6","parent_id":null,"kind":"general","name":"课程资料","archived_at":null,"version":1,"child_folder_count":2,"file_count":0,"subtree_file_count":8}],"next_offset":null}
```

路径目标不存在、已归档或目录链无效时返回 404（`{"detail":"目录不存在"}`），页面可回到根目录并刷新。无有效会话返回 401，local 普通管理员请求归档目录列表返回 403，无效参数返回 422，目录读取依赖整体不可用返回 503。

内部来源为 `zg.admin_library_folder.parent_id` 和 `zg.admin_library_file.folder_id`。直接计数针对响应中的目录 ID 分组。子树统计批量遍历本页根目录，以根 ID 和目录 ID 的组合去重，再按根目录聚合文件数。文件可见性沿用资料列表的所有者与角色规则。见[目录路由](app/library/folder_router.py#L59)、[子目录聚合](app/library/folder_repository.py#L33)和[文件聚合](app/library/repository.py#L88)。OpenAPI 的路径项联合类型描述两种结构，末项位置约束以本节为准。

[隔离 PostgreSQL 和 ASGI 回归](tests/test_library_files.py#L103)覆盖分页范围、直接与子树计数、归档过滤、管理员和认证模式范围、路径末项、文件表缺失或无权限时的降级，以及空页。目标环境和页面仍待验收。

##### 图 3-35 路线归档资料

`GET /api/auth/library/route-archives` 使用管理会话 Cookie，仅业务管理员可读，通过学习库只读连接查询。请求无需正文。查询参数 `offset` 默认 0，范围 0–1,000,000。 `limit` 默认 20，范围 1–100。

HTTP 200 JSON 示例。

```json
{"items":[{"route_id":"archived-route","route_name":"归档路线","file_id":"a2a3ac29-f85b-4890-933b-9f5defdadfb6","title":"课程讲义","filename":"讲义初版.txt","content_version":1}],"next_offset":null,"partial":false}
```

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `items[].route_id` | string | 归档路线业务编号 |
| `items[].route_name` | string | 保留发布快照中的路线名称。名称缺失时使用当前路线名并标记为部分结果 |
| `items[].file_id` | UUID | 当前可见且未归档的资料 ID |
| `items[].title` | string | 资料当前标题 |
| `items[].filename` | string | 固定内容版本的文件名 |
| `items[].content_version` | integer ≥ 1 | 发布课程或章节固定的资料内容版本 |
| `next_offset` | integer 或 null | 有下一页且下一偏移值在允许范围内时为 `offset + limit`，否则为 `null` |
| `partial` | boolean | 本次查询涉及的归档路线中是否存在已知覆盖缺口，每页及空页均返回 |

路线需处于已归档状态并有归档审计。查询要求路线的保留发布早于或等于归档时间，并用课程 ID 与课程版本 ID 共同匹配该路线发布时已有的不可变课程发布快照。资料库版本依据 `library_file_id` 与 `library_content_version` 匹配。同一路线内按资料 ID 和内容版本去重。排序为归档时间降序，再按路线 ID、资料 ID 和内容版本升序。空页返回 `items: []` 和 `next_offset: null`。

归档审计或保留发布缺失、快照结构异常、课程版本固定关系无法验证，或固定的资料版本不可读取时，`partial` 为 `true`。普通链接和资料库手工登记在此查询口径之外。现有发布表每条路线只保留最近发布。因此 `partial: false` 表示本次读取的保留快照没有已知缺口。完整归档历史仍需独立历史来源。

接口使用现有资料可见性和文件版本读取规则。预览或下载须调用 `GET /api/auth/library/files/{file_id}/content` 并传入该项的 `content_version`。未登录返回 401，local 普通管理员返回 403，参数无效返回 422，所需来源缺表、缺列、缺读取权限或查询不可用返回 503。

在临时 PostgreSQL 与 ASGI 中验证了旧版本文件名及字节、可见性、跨页去重、缺口和缺权限降级。见[隔离用例](tests/test_library_files.py)及[查询实现](app/library/route_archives.py)。

#### 3.3.10 资料文件（52–57，对应 A41–A46）

local 普通管理员查看和维护自己上传的资料，业务管理员可查看和维护全部资料。下载与预览同样验证当前会话和文件访问权限。

每次 multipart 请求限一份文件，文件上限 10 MiB，整个请求上限 10 MiB + 32 KiB。通过省略表单字段表示未填写。替换时同时提交 replace\_file\_id、expected\_version，且省略 title。内容版本与元数据版本分别记录。

写入需可信 Origin、资料写开关和专用写库连接。存在引用的资料不能直接归档。资料归档同时检查课程草稿与已发布课程快照中的固定版本绑定。认证与通知等源对象的联动待接入。HTTP 集成测试覆盖权限、换版、并发冲突和归档。

#### 3.3.11 独立课程版本（58–61，对应 A24–A27）

从现有课程详情取得 draft\_revision，保存草稿及发布时使用 expected\_revision。保存与逐任务编辑共用课程级事务锁，版本冲突返回 409，刷新草稿后再次确认。

发布为指定课程保存不可变快照和递增的版本号，列表按版本号倒序。发布记录和路线发布快照分别存储。

课程详情、草稿保存和复制的章节正文均返回 `reference_links`，发布时将其写入版本详情的 `snapshot.chapters[].reference_links`。后续草稿修改不影响既有快照和课程副本。没有链接、旧库缺列或旧快照缺字段时返回 `[]`。空链接不改变未经其他编辑的旧草稿 `draft_revision`。创建课程接口的初始章节仍只接收名称，返回的外链为空数组。

迁移提案见 [admin_chapter_reference_links.sql](migrations/shared/admin_chapter_reference_links.sql)。目标库缺列时仍可读取、在保存请求中省略链接或提交空数组，保存非空链接返回 503 并回滚整个草稿事务。若目标库使用列级授权，课程读角色和草稿写角色需获得新列的 SELECT 权限，草稿写角色还需 UPDATE 权限。

章节资料回读带 `name`，取固定内容版本的原始文件名。课程副本复制绑定，发布快照冻结 ID、版本和文件名，旧快照回读为空数组。归档接口检查章内草稿及发布快照，仍有引用返回 409。新表见 [迁移提案](migrations/shared/admin_chapter_library_material.sql)。

已在隔离 PostgreSQL 验证旧库和旧快照回读、旧草稿版本兼容、非法链接拒绝、保存与清空、复制和发布后独立回读。共享库迁移和目标环境联调待验收。

草稿写入和发布须业务管理员、可信 Origin、LEARNING\_COURSE\_VERSION\_WRITE\_ENABLED 和 LEARNING\_COURSE\_VERSION\_WRITE\_DATABASE\_URL。草稿 materials 可成对提供 library_file_id（UUID）和 library_content_version（正整数），与 oss_key 和 url 互斥。绑定要求通用资料活跃且指定版本存在，否则返回 404。字段迁移未配置时不能保存绑定。发布快照保存文件 UUID 和版本号。旧草稿与快照可缺少这两个字段。培养端按版本下载仍待接入。

#### 3.3.12 助教目录（62，对应 A17）

默认列出现任助教，state=ended 查已结束任期，state=all 查全部。分类计数应用搜索、成员、任期及当前课程筛选，独立于 state。

assistant\_id 取正式助教任期 ID，active\_course\_ids 仅含当前有效教学分工。已结束的任期可回读，当前分工为空。任命、撤任及分工修改见 §3.3.24–§3.3.26。

#### 3.3.13 协会概览（63，对应 A02）

管理会话下读取，响应为 no-store。school 精确匹配院校名，camp\_year 采用四位参营年度，所有指标共用统计人群。成员和助教按账号去重，当前在训学生同时满足有效学员任期与训练状态。认证获证人数按级别与账号去重。

参营人数来自 zg.account.camp\_periods。旧库缺少期次字段时，参营人数返回 null。若请求指定期次，全部期次指标返回 null，unavailable 指明缺少数据来源。课程列表最多 100 门，发布资格取独立课程版本，学习人数读取实时任务进度，仅计完成比例严格介于 0% 与 100% 的当前在训学员。课程版本表缺失时课程列表返回 null。原型中的 Agent Token 和训练营助教分项尚无接入数据源。

认证统计查询遭数据库权限拒绝时，接口仍返回 HTTP 200 和其余可用指标。`certifications` 返回 `null`，`unavailable` 包含 `certifications`。查询成功但某等级没有获证成员时，该等级返回 `0`。基础统计查询失败时继续返回 HTTP 503。

隔离 PostgreSQL 已验证院校和期次组合、任期与获证去重、学习进度边界及旧库缺项响应。

#### 3.3.14 本人资料（64，对应 A01）

使用当前管理会话与可信 Origin 提交局部更新。省略字段保留原值，contact 和 avatar\_file\_id 允许传 null 清除，name 传 null 或空白返回 422。只接受这三个字段。头像须是当前账号有权读取的头像用途资料。GET /me 回读同一资料，保留 id、name、role，并追加 contact 和 avatar\_file\_id。两接口均返回 no-store。

GET 和 PATCH 均返回 `Profile.write_capabilities`，只读。字段缺失按不可用处理。

资料记录存入本端认证库 admin\_auth.admin\_profile，按认证模式和账号 ID 隔离。保存需要本端认证迁移 0003\_admin\_profile。旧库可正常读取会话身份，未迁移时保存返回 503。头像在保存时核验可用性，资料库后续归档状态以文件读取接口为准。

#### 3.3.15 成员档案编辑与培训状态（65–66，对应 A05–A06）

两接口要求业务管理员会话、可信 Origin、ADMIN\_MEMBER\_WRITE\_ENABLED=true 和独立 ADMIN\_MEMBER\_WRITE\_DATABASE\_URL。写连接应指向读取接口使用的同一业务库，按部署角色授予成员表所需读权限和 personal 列写权限。

档案读取返回 revision。更新时将该值原样传入 expected\_revision。版本变化返回 409，客户端重新读取后再提交。字段省略保持原值，学号允许用 null 清除。返回新档案和新版本。

培训状态批量提交 1–100 个不重复账号。目标 active 或 withdrawn。服务按账号锁定成员行并校验当前学员任期，结果顺序与输入一致，逐项返回 updated、unchanged、not\_found 或 not\_student。已有等价旧标签归入 unchanged。写入范围为培训状态，成员身份、账号认证和原有学习记录由各自模块管理。

隔离 PostgreSQL 已通过档案变更与版本冲突、来源校验、开关、逐项结果与培训状态回读验证。

#### 3.3.16 认证申请与证书目录（67–68，对应 A30、A35）

两个 GET 接受管理员和超管会话，通过共享学习库连接执行只读查询。筛选条件取交集，limit 默认 20、上限 100，next\_offset 为 null 时结束。姓名和学校读取当前成员档案。

申请列表保留原始 status。stage 为界面分组，submitted 对应 department\_review，minister\_approved 和 processing 对应 admin\_review，passed 和 rejected 对应 completed。当前分组没有独立的汇报审核阶段。total 为同一事务快照中满足全部筛选条件的申请数，包含页外记录。按提交时间倒序，时间为空的排末尾，同时间按申请 ID 升序。submitted\_at\_ms 为 Unix 毫秒。

证书目录读取通过且有证书引用的记录。status 固定为 passed，certificate\_id 使用认证记录 ID。按审批时间倒序，时间为空的排末尾，同时间按证书 ID 升序。approved\_at\_ms 为 Unix 毫秒或 null。接口仅返回元数据。

隔离 PostgreSQL 已验证会话、组合筛选、总数、分页和证书元数据。材料关联读取见 §3.3.17，人工授级由接口 88 单独登记。实际学员提交与补交、部长初审、汇报审核和正式签发接入仍待验收。

#### 3.3.17 认证申请详情（69，对应 A31 的状态及审核摘要）

管理员或超管凭申请 ID 查询，响应禁止缓存，申请不存在返回 404。申请字段及阶段口径沿用列表。department\_review 和 admin\_review 返回留存的审核人标识、当时姓名及 Unix 毫秒时间，缺人员快照时对应对象为 null。rejection 仅对驳回记录返回原因、操作者标识和时间。

final\_review\_audit 回读已保存的后台终审决定、操作人快照、状态转换、Unix 毫秒时间、原因和结构化补充项。未部署审计表、读角色未获该表的 SELECT 权限或申请无流水时返回 null，原有终审摘要和驳回信息仍可读取。部署终审迁移后需为读取认证详情的角色配置审计表 SELECT 权限。

material\_status=linked 时，material\_refs 返回本次申请明确登记的 {course\_id, submission\_id}，按课程编号、提交编号排序。旧库、无关联或读取连接无权限时返回 association\_unavailable 和 null。迁移增加复合外键校验申请学员和提交所属学员、课程。目标环境需对读取连接授予关联表 SELECT，培养端需在创建申请时登记引用。隔离 PostgreSQL 已覆盖引用回读、同学员其他申请隔离、跨学员及错误课程拒绝。 已用真实共享会话模式在隔离库验证，授予关联表读取权限即可回读引用，数据库连接无需读取作业原件。材料权限与终审流水相互独立。

previous\_application\_id 返回提交端显式登记的前序申请编号。新旧编号必须不同，申请人和等级必须一致。登记时前序申请须为 rejected，新申请须为 submitted。 登记事务锁定新旧申请，等待并发审核后按最新状态校验。隔离库已验证新申请在审核提交后会拒绝补交登记。当前字段规范尚未定义同一份驳回申请可关联的补交数量。未登记、未迁移或无读取权限时返回 null。隔离回归用 SQL 模拟补交，并通过管理 HTTP 接口回读。培养端实际提交待接入。

course_evidence 返回本次申请留存的课程证据快照，按快照登记顺序排列。每项包含 course_name（课程名称）、learning_status（学习状态）、report_result（报告结果）、report_reviewer（报告审核人）、teaching_assistant（助教）和 qualification（资格结论）。除课程名称外，缺失字段返回 null。申请未登记证据、快照表未部署或读角色未获权限时，整个字段返回 null。

#### 3.3.18 路线归档与错配反馈（70–71，对应 A21、A23）

两个接口沿用业务管理员、可信 Origin、LEARNING\_ROUTE\_WRITE\_ENABLED 和创建人映射的路线写入条件。需在隔离实例执行迁移 admin\_route\_workflow.sql，并为目标连接配置路线状态和更新时间更新权限、任期读取权限及新增表的写入权限。

归档使用详情的 updated\_at 作为 expected\_updated\_at，必须带时区。当前状态须为 draft、active 或 published，过期版本或重复归档返回 409。归档与原因入库共享事务。已有学员继续通过原名单访问发布快照。归档后的路线不能作为草稿编辑、重新发布或更新分发名单。

错配反馈要求路线存在、目标账号有学员任期记录。返回反馈编号和创建时间。反馈本身仅登记，实际名单由管理员通过既有流程调整。归档原因与错配原因去除首尾空白后接受 1–1000 字符。隔离数据库已验证迁移前回滚、来源检查、版本冲突、快照保留和反馈编号落库。

#### 3.3.19 路线匹配预览（72，对应 A22）

管理员或超管可以提交 1–500 个不重复学员账号和 1–30 个候选。候选含请求内标识 key、优先级 priority、学校 schools、可选排除账号 excluded\_student\_ids 和默认标识 is\_default。route\_id 可选，提供时核验该路线存在且未归档。规则由每次请求明确提供。已有路线没有持久化规则可按 ID 自动加载。

服务按当前学员任期校验样本，使用档案中的学校精确匹配。排除名单先过滤候选，再按优先级从高到低排列剩余的学校命中项。最高优先级并列时返回 manual\_review，selected\_key 为 null。同优先级候选在 matching\_keys 中按 key 排序。只有没有学校候选时才考虑唯一显式默认路线，且仍应用默认路线排除名单。

结果按输入学员顺序返回，result 在 matched、manual\_review、defaulted、no\_match、excluded、not\_student 和 not\_found 中取值。已归档候选返回 409，不存在的候选返回 404。试算只读，现有路线和名单保持原状。隔离 PostgreSQL 验证了权限、重叠、回退、排除、样本校验与名单保留。

#### 3.3.20 组织索引与名单（73–74，对应 A09–A10）

两项读取均要求管理员会话。索引支持 kind=department|camp 和 camp\_year=1900…9999。指定期次时索引只查训练营。organization\_id 由索引返回，详情调用方原样传入，并按路径参数编码。

部门由档案的职务部门派生，成员名单按账号 ID 排序。部门职务只取在该部门仍有效的部长与干事任期。school 精确筛选名单，摘要中的 member\_count 维持组织总人数。

训练营按 camp\_periods 中的年份与账号去重。缺少 integer\[\] 期次列时，索引标记 camp\_source\_available=false，访问对应年份详情返回 503。来源可用但没有成员记录的组织返回 404。训练营详情 titles\_available=false，小组及组长见 groups。

名单年级与成员档案（#27–28）同源，读取 `zg.account.personal` 的 `grade` 属性，与训练营期次独立。

隔离 PostgreSQL 验证了匿名访问、名单分页、学校筛选、历史职务排除、旧库期次缺失、年份去重及未知年份，并以仅有 SELECT 授权的角色验证了年级原值、旧库缺少年级属性、空字符串和 NULL。共享开发库旧目录中期次列缺失，目标环境需复核。

#### 3.3.21 课程完成情况汇总（75，对应 A28）

需要管理员会话。按课程与报名绑定版本分组，分母为同一筛选范围内的现存报名数，分子为其中 completed=true 的记录数。完成率为四舍五入的整数百分比，零完成为 0，无报名的分组不返回。集体预览可与既有学员查询组合。

school 匹配成员档案学校，route\_id 匹配学员当前路线，camp\_year 匹配成员参营年份。version\_id 按报名的显式版本绑定筛选。旧报名的版本可为 null，单独分组。绑定版本显示发布时的课程名。

缺少期次或版本列时，unavailable 标出相应来源。如果请求使用了缺少来源的筛选条件，返回空列表和该提示。当前已验证隔离库中的历史和版本化报名。培养服务的报名版本写入与迁移验收仍待接续。

#### 3.3.22 部门成员调整（76，对应 A11）

业务管理员从可信 Origin 提交。复用默认关闭的成员写开关 ADMIN\_MEMBER\_WRITE\_ENABLED 和专用连接 ADMIN\_MEMBER\_WRITE\_DATABASE\_URL。

department\_id 和 expected\_revision 取自组织详情的 organization\_id 和 revision。版本覆盖完整名单和有效职务，与分页无关。版本过期返回 409。

changes 支持 1–100 个不同账号。add、set\_role 需指定 role，可选值为 member、department\_officer 或 department\_head。干事与部长还需提供 title。remove 省略职务和职称。跨部门转入及其他部门有效职务返回 409。

整批事务更新成员归属与有效任期，旧任期通过结束时间保留。响应给出新版本、更新与未变化的账号。隔离库已验证角色、Origin、批次回滚、更新后回读、过期版本与职务历史。共享库既有同步触发器及专用角色权限待在目标环境验收。

#### 3.3.23 训练营组长调整（77，对应 A12）

从训练营详情 groups 获取 group\_id 和 revision。小组迁移未执行时 groups=null，已有来源但尚无小组时返回 \[\]。

业务管理员从可信 Origin 提交 1–100 个不同小组的 group\_id、expected\_revision 与 leader\_account\_id。账号必须同时属于该期次和该小组。leader\_account\_id=null 撤销组长。整批在同一事务提交。

小组不属于指定期次返回 404，版本或候选资格冲突返回 409，期次或小组表缺失返回 503。写入复用成员写开关和专用连接。部署时先完成期次迁移，再执行小组迁移并导入正式分组名单。

#### 3.3.24 助教撤任（78，对应 A19）

业务管理员从可信 Origin 提交 1–100 个去重的助教任期 ID 和原因，复用成员写连接及默认关闭的写开关。任期 ID 取自助教目录的 assistant\_id。

返回 revoked、already\_ended 或 not\_found。结束时间、现行课程分工及撤任流水在同一事务内保存。重复提交已结束任期不会追加流水。

隔离 PostgreSQL 验证了鉴权、缺迁移、混合批次、重试、历史保留及其他任期隔离。共享环境需先执行 admin\_assistant\_revocations.sql，再核验库内同步触发器及写入权限。

#### 3.3.25 助教任命（79，对应 A18）

业务管理员从可信 Origin 提交成员 ID 和 assistant\_type。association 以非空的当前部门归属判定资格。camp 要求整数 camp\_year，并以账号的 camp\_periods 名单判定资格。

接口以单人在任为口径。同类别同期次的重复任命返回 unchanged 和原任期 ID。不同范围、旧任期范围未知或资格不符时返回 409。成员不存在返回 404。缺任命表或训练营期次来源时返回 503。

#### 3.3.26 助教分工维护（80，对应 A20）

从助教目录读取当前任期的 assignments.revision，以 expected\_revision 及四类完整数组提交。每类最多 100 项，数组必填，空数组清除该类分工。接口要求业务管理员、可信 Origin 及成员专用写连接。

课程与路线必须存在且有效，教室按教室 ID 核对，年级按成员档案的原值匹配。找不到任期返回 404。版本过期、任期结束或目标无效时返回 409。缺分工迁移时返回 503。

已移除的课程分工结束有效期，其他范围以版本历史保存。内容未变时保持版本。旧环境和已结束任期的 assignments 为 null，撤任后历史仍保留。

隔离 HTTP 测试已覆盖回读、版本冲突、历史保留及撤任。课程分工写入既有表。培养端按学员查询助教仍依赖 teaching\_member 的人员关联，路线、年级和教室范围目前由管理端保存和回读。目标环境需验证 admin\_assistant\_scopes.sql、共享库触发器及写权限。

#### 3.3.27 教师确认课程完成（81，对应 A29）

教师从可信 Origin 使用自己的后台账号调用。LEARNING\_COURSE\_CONFIRMATION\_TEACHER\_MAP 按认证模式映射后台账号到教师档案，必须与该课程当前的 teacher\_id 一致。写入另需 LEARNING\_COURSE\_CONFIRMATION\_WRITE\_ENABLED 和专用写 DSN。

每批提交一个发布版本、1–100 个不同的报名学员 ID、确认依据和幂等键。返回批次流水 ID 及逐项结果 confirmed、already\_completed、not\_enrolled、version\_mismatch。历史无版本报名按版本不符处理。

同账号同键同参返回原结果，同键异参返回 409。仅将符合条件的报名标记为完成，补齐结束时间并在同一事务保存流水。管理端课程汇总可回读新完成数。

管理端隔离 HTTP 已验证教师确认及课程汇总回读。培养端另在临时 PostgreSQL 用夹具预设报名状态，执行 4 次 PUT 和 6 次 GET，验证勾选、撤销及独立回读。任务进度按 0 → 1 → 0 变化，报名的 completed 和 finished\_at 保留原值，两个字段目前未纳入培养端响应。

双端 ASGI 回归使用同一个隔离 PostgreSQL 实例。通过 pg\_stat\_activity 观察到教师确认和学员勾选同时等待同一报名行的锁。释放后，两端请求均成功，报名完成和任务勾选分别落库。随后学员撤销勾选，报名完成与结束时间仍保留。迁移应在报名版本迁移后执行，目标环境需核验版本绑定和教师映射。

#### 3.3.28 正式证书导出（82，对应 A36）

管理员会话及可信 Origin，提交 1–20 个不同的证书 ID。接口只读查询已通过且具有证书引用的记录。配置 CERTIFICATION\_PDF\_DIRECTORY 后，从该绝对目录读取受管引用 certificate-pdf:\<文件名\>.pdf。历史链接无法定位文件时返回 409。

单件上限 5 MiB，批次上限 25 MiB。单份和批量均按提交顺序返回 ZIP 附件，任一文件不可用时整批返回 JSON 错误。隔离测试覆盖单份、批次、会话、Origin、旧引用、缺文件、格式和限额。目标环境的证书存储接入和模板套版待接续。

#### 3.3.29 后台管理员任免（83–84，对应 A15–A16）

AUTH\_MODE=local 下由超级管理员从可信 Origin 操作。先配置写角色 admin\_appointment\_writer，执行本端迁移 0004\_admin\_appointments，再启用 ADMIN\_APPOINTMENT\_WRITE\_ENABLED 并配置 ADMIN\_APPOINTMENT\_WRITE\_DATABASE\_URL。共享认证任免待接入。

任命批量接收 1–20 组 member\_account\_id 和 initial\_password，成员从学习库只读校验。整批开通普通管理员，已有绑定或重名返回 409。撤任停用并清空会话，保留账号记录，重复撤任返回 unchanged。保护最后一位有效超管。

#### 3.3.30 认证终审（85–86，对应 A32–A33）

共享认证管理员会话及可信 Origin。启用 CERTIFICATION\_WRITE\_ENABLED，配置专用 CERTIFICATION\_DATABASE\_URL 并部署终审审计迁移。仅受理 admin\_review 阶段、状态为 minister\_approved 的申请。确认后进入 processing，退回或驳回后进入 rejected 并保留原申请。

批量终审接收 1–50 个不同的申请 ID。HTTP 200 的结果按提交顺序逐项记录成功回执、404 或 409。数据库错误使本批回滚并返回 HTTP 503。同一审核人以相同规范化参数重试时返回原回执。退回补充项随终审审计保存，培养端本人列表已能回读退回补充项及已登记的新申请关联。学员实际补交入口和初审规则待接续。

#### 3.3.31 成员开户预览与确认（87、89，对应 A07–A08）

预览请求体除 `rows` 外可传 `affiliation` 和 `camp_year`。每批统一归属，默认 `association`，此时年份必须省略或传 `null`。选 `camp` 时提交 1000–9999 的整数年份，且须已存在于共享库。错误组合或未知年份返回 422。年级与参营年份相互独立。确认时再次校验期次并写入 `camp_periods`。不同年份分批预览和确认。

共享认证业务管理员会话及可信 Origin。预览接收 1–100 行 JSON，在只读事务中逐行校验必填字段、名单重复和共享库中的登录名或学号冲突。valid=true 表示全部行通过。启用开户且至少一行通过时，服务端将通过行存为有效期 20 分钟的草稿，并返回 can\_confirm=true。

发起预览的业务管理员使用 UUID 格式的 preview\_id 和 idempotency\_key 确认。部分通过时须传 skip\_invalid=true，否则返回 409。回执保留原始行号。确认时重新检查冲突，在同一事务内写入培养账号、成员档案、学员任期和身份绑定。首次成功交付初始口令。幂等重放只回读开户结果，响应省略 initial\_password。

写入开关 ADMIN\_MEMBER\_ACCOUNT\_IMPORT\_ENABLED 默认关闭。部署时先应用 member\_account\_username\_unique.sql，预建 member\_account\_import\_writer 并应用 member\_account\_imports.sql，再配置独立的 ADMIN\_MEMBER\_ACCOUNT\_IMPORT\_DATABASE\_URL。启用前需核对目标库的角色授权、档案初始值及其他写入入口的学号唯一性。隔离库已验证实际任期触发器、末步失败回滚及培养 API 登录和会话回读。

训练营开户还需核对[营期写入授权](migrations/shared/member_import_camp.sql)和目标写角色。

#### 3.3.32 人工授级（88，对应 A34）

共享认证管理员会话及可信 Origin。仅为有有效学员任期的成员授予「卓越」。执行独立人工授级迁移后，通过 CERTIFICATION\_MANUAL\_AWARD\_WRITE\_ENABLED 和 CERTIFICATION\_MANUAL\_AWARD\_DATABASE\_URL 启用写入。

证书出具方须在 CERTIFICATION\_PDF\_DIRECTORY 提供同一 UUID 命名的 PDF 和 JSON 清单。登记时核对清单中的学员、等级及 PDF 的 SHA-256。正式证书、档案和独立流水在同一事务提交。相同操作者用同一幂等键和相同参数重试可回读原回执，冲突返回 409。

人工授级证书可在证书目录查询并导出 ZIP。普通认证工作台按独立授级流水排除这些记录，筛选后的总数也排除人工授级证书。使用人工授级证书 ID 查询普通申请详情会返回 404。部署授级迁移时，需为普通认证查询角色授予授级表 certificate\_id 列的 SELECT 权限，否则普通申请查询返回 503。旧库尚无授级表时保留原查询行为。隔离库已验证以上查询与导出。目标环境待验证出具方目录及档案触发器。

#### 3.3.33 健康、会话与能力（01–05）

GET /health 用于应用进程存活检查。POST /api/auth/login 普通登录返回 Identity 并签发 admin\_session。临时密码登录进入§3.3.34的首次改密流程。

`GET /api/auth/me` 根据当前会话恢复本人资料和模块能力。`POST /api/auth/logout` 校验可信 Origin，成功返回 204。`GET /api/auth/learning/capabilities` 提供学习管理入口。写入请求仍由对应接口校验权限。

<a id="write-capabilities"></a>

##### 5175 的管理员写入能力

登录后通过 `GET /api/auth/me` 读取角色与 `write_capabilities`，修改本人资料成功后的 `PATCH /api/auth/me` 也返回这份能力表。不要在登录请求或资料修改请求中提交能力字段。学习写入入口另取 `GET /api/auth/learning/capabilities`。切换账号后重新读取，能力未返回或获取失败时禁用相应操作。服务端仍逐次检查来源、会话、资源归属和业务状态。配置有效不保证数据库授权、目标文件或当前业务版本符合要求。

下表的两类管理员为 `admin` 和 `super_admin`，超管指 `super_admin`。写操作同时要求对应开关和专用连接。证书导出只读，另查文件条件。

| `write_capabilities` 键 | 控制范围 | 角色和额外条件 |
|---|---|---|
| `business_admin` | 业务访问资格，缺失按不可用处理，不能替代写入开关 | shared 两类管理员，local 维持原超管范围 |
| `member_write` | 成员资料、协会及培训状态、部门、训练营组长、助教任免与分工 | 业务管理员 |
| `member_account_import` | 单人和批量开户确认 | shared 业务管理员，另需有效预览及 `can_confirm` |
| `admin_appointment` | 后台管理员任免 | local 超管 |
| `password_reset_member` | 重置成员登录密码 | shared 两类管理员，目标须已绑定 |
| `password_reset_admin` | 重置后台管理员密码 | shared 超管，目标为普通管理员 |
| `seating_write` | 座位布局、导入确认及分配 | 业务管理员 |
| `library_file_write` | 资料文件上传、替换与维护 | 两类管理员，local 普通管理员受本人上传范围限制 |
| `library_folder_write` | 资料目录维护 | 业务管理员 |
| `notification_write` | 通知写入 | 两类管理员，local 另需有效的操作人映射 |
| `badge_write` | 徽章及颁发写入 | 两类管理员，local 另需有效的操作人映射 |
| `certification_write` | 工程师认证终审 | shared 两类管理员，另查申请阶段与状态 |
| `certificate_export` | 证书导出 | 两类管理员，要求学习读连接及可打开的证书目录，导出时逐份核对签发状态和文件 |
| `manual_award_write` | 单人及批量人工授级 | shared 两类管理员，另查资格和证书 |
| `course_confirmation_write` | 教师确认课程完成 | 两类管理员，要求教师映射，提交时核对任课关系 |
| `assignment_write` | 大作业维护 | 业务管理员，须在作业写库核实业务创建人，另查列表的 `can_write` |

| `LearningCapabilities` 键 | 额外条件及适用范围 |
|---|---|
| `can_write_tasks` | 业务管理员，具备逐条维护章节任务的写入配置 |
| `can_write_course_versions` | 业务管理员，课程版本开关与专用连接已配置，适用于复制、保存完整草稿和发布课程版本 |
| `can_create_course` | 业务管理员，同时具备基础建课和课程版本写入配置，适用于独立课程编辑器 |
| `can_write_routes` | 业务管理员，路线写入已配置且管理员映射的成员账号存在于对应写库。候选搜索、名单保存、发布等要求此项 |
| `can_manage_course_availability` | 课程版本写入可用且课程读写连接的迁移和列权限满足要求。仅在可用时返回 `true` |

独立课和路线内建课每次创建生成一个 `client_request_id`。在相同认证模式和管理员身份下，使用相同标识及相同初始内容重试，若原课程仍在初始状态，返回 201 和原课程与章节 ID。已进入后续编辑或初始内容不一致时返回 409，应回读现有课程。不同管理员和不同创建动作分开处理。省略或传 null 时不去重。该机制只覆盖首次创建，正文和发布按修订号及当前版本回读确认。

独立建课在 `POST /api/auth/learning/courses` 传 `require_course_version: true`。服务端在首次插入前核对课程版本开关和写连接，缺少版本配置返回 503。省略时默认 `false`，兼容只创建基础课程与初始章节的调用。创建、完整草稿保存和版本发布分别提交，后续步骤失败后应先按课程 ID 回读。课程新建和复制根据登录管理员登记 `zg.admin_actor`，保留历史成员字段，无需将管理员映射为学员。路线和作业仍独立核验业务创建人。

#### 3.3.34 P01 密码重置与首次改密（02、91–93）

92 必填 expected_role_version，91 无请求体，须携带有效管理 Cookie 和可信 Origin。92 使用独立管理员重置配置，91 使用 shared 认证，须应用共享密码重置迁移，启用默认关闭的 PASSWORD\_RESET\_ENABLED，并配置专用 PASSWORD\_RESET\_DATABASE\_URL。签发配置未就绪返回 503。

91 通过成员业务 ID 查找明确绑定的培养登录账号，含混合角色。普通管理员和超管均可操作。92 只允许超管对普通后台管理员重置。重置只作用于目标登录端，目标端旧会话随即失效。

签发响应返回 temporary\_password 和 expires\_at，禁止缓存。临时密码为六位数字字符串，保留前导零。有效期 24 小时，累计输错 5 次后失效。操作者私下交付，遗失或到期需重新签发。再次签发会使旧临时密码和相关改密令牌失效。签发响应丢失时由操作者确认是否重新签发。

管理端临时登录使用 account、password，培养端使用 username、password。成功返回 password\_change\_required=true 和 change\_token，不签发业务会话。令牌最长 10 分钟，且不晚于临时密码到期。前端使用签发该令牌的一端完成改密。

两端改密均为本端 POST /api/auth/password-change，提交 change\_token 和 new\_password。管理端 token 长度 1–4096，培养端为 1–2048。新密码均为 12–128 字符。令牌无效、过期或已消费时返回 401。培养端功能未启用返回 404，使用临时密码作为新密码返回 422。改密成功返回 204，前端用新密码重新登录。

历史隔离验证覆盖两套真实 ASGI 应用与私有 PostgreSQL 18。目标环境仍需验证迁移、角色授权、正式账号与浏览器链路。

#### 3.3.35 批量人工授级（94–95，对应 A34 批量）

共享认证管理员会话及可信 Origin。与 88 单笔授级共用写入开关 CERTIFICATION\_MANUAL\_AWARD\_WRITE\_ENABLED 和专用库 CERTIFICATION\_MANUAL\_AWARD\_DATABASE\_URL，未启用返回 503。

单批接收 1–50 人，等级和依据按批统一，受管证书按人绑定。94 在只读事务中逐人判定：学员存在、training\_status 属于「训练中」「培训中」「正在培训」之一、存在未结束的 student 任期、未持有该等级、证书 UUID 未被占用；不可授级时 eligible=false 并给出原因，不写入任何数据。批次内学员重复或证书重复返回 422。

95 在同一事务内按固定顺序锁住学员行和证书主键，重新校验后写入正式证书、更新账号档案并登记授级批次流水。任一人失败即整批回滚，外层状态码取该人错误码，响应体为 {detail: {account\_id, message}}；证书 UUID 格式无效同样定位到具体学员。档案的 engineer\_level 取该人已授等级的最高值，achievements.certifications 追加本次证书引用。

幂等按操作者与幂等键整体生效：相同 level、evidence 和逐人证书顺序重试回放原回执，参数不同返回 409。隔离库已验证整批提交、回放与逐人失败回滚；目标环境待验证正式证书目录与档案触发器。

#### 3.3.36 助教任命类别选项（96）

普通管理员或超管会话及可信 Origin。96 为助教分配弹窗提供三类只读选项：档案中非空的负责年级去重列表、未归档且存在已发布版本的课程编号到名称映射、教室表按训练营年度聚合的 classroom\_id 到名称映射。

选项通过共享学习库读取，角色缺权限或库不可读时返回 503，管理 Web 在接口不可用时回退到演示数据。该接口不写入任何表，也不校验调用者是否为课程创建白名单成员。

<a id="appendix-models"></a>
## 附录 A　请求与响应模型

按 OpenAPI 模型名检索。下列 230 个模型与[同版契约](./tests/openapi_baseline.json)核对字段和必填性。必填表示对象出现时该键必须存在。可空表示允许其值为 null。特定业务条件仍以接口说明为准。

### 模型 A

#### Add

在指定坐标新增座位。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| col\_no | 必填 | 整数，最小 1，最大 40 | — |
| operation | 必填 | 字符串，固定 "add\_seat" | — |
| row\_no | 必填 | 整数，最小 1，最大 40 | — |
| is\_active | 可省略 | 布尔，默认 true | — |

#### AdminAccountDetail

后台账号详情，未绑定业务成员的账号返回空值。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串 | — |
| admin\_account\_id | 必填 | 字符串 | — |
| member\_account\_id | 可省略 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| role | 必填 | 字符串，枚举 \["admin","super\_admin"\] | — |
| status | 可省略 | 字符串，默认 "active"，枚举 \["active","disabled"\] | — |

#### AdminAccountSummary

已登记的后台账号摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串 | — |
| admin\_account\_id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| role | 必填 | 字符串，枚举 \["admin","super\_admin"\] | — |
| status | 可省略 | 字符串，默认 "active"，枚举 \["active","disabled"\] | — |

#### Application

一项认证申请的状态、阶段及申请人摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| application\_id | 必填 | 字符串 | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶","卓越"\] | — |
| name | 必填 | 字符串 或 null | — |
| school | 必填 | 字符串 或 null | — |
| stage | 必填 | 字符串，枚举 \["department\_review","admin\_review","completed"\] | — |
| status | 必填 | 字符串，枚举 \["submitted","minister\_approved","processing","rejected","passed"\] | — |
| submitted\_at\_ms | 必填 | 整数 或 null | — |
| reviewer\_name | 可省略 | 字符串 或 null | — |
| username | 可省略 | 字符串 或 null | — |

#### ApplicationDetail

认证申请详情及现有记录能够确认的审核摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| admin\_review | 必填 | ReviewSnapshot 或 null | — |
| application\_id | 必填 | 字符串 | — |
| course\_evidence | 可省略 | 数组〈CourseEvidence〉 或 null | 申请级课程证据快照 |
| department\_review | 必填 | ReviewSnapshot 或 null | — |
| final\_review\_audit | 必填 | FinalReviewAudit 或 null | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶","卓越"\] | — |
| material\_refs | 必填 | 数组〈ApplicationMaterialRef〉 或 null | — |
| material\_status | 必填 | 字符串，枚举 \["association\_unavailable","linked"\] | — |
| name | 必填 | 字符串 或 null | — |
| previous\_application\_id | 必填 | 字符串 或 null | — |
| rejection | 必填 | RejectionSnapshot 或 null | — |
| school | 必填 | 字符串 或 null | — |
| stage | 必填 | 字符串，枚举 \["department\_review","admin\_review","completed"\] | — |
| status | 必填 | 字符串，枚举 \["submitted","minister\_approved","processing","rejected","passed"\] | — |
| submitted\_at\_ms | 必填 | 整数 或 null | — |
| reviewer\_name | 可省略 | 字符串 或 null | — |
| username | 可省略 | 字符串 或 null | — |

#### ApplicationMaterialRef

培养端为本次申请登记的课程作业引用。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| submission\_id | 必填 | 字符串 | — |

#### ApplicationPage

申请页与采用相同筛选条件的申请总数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈Application〉 | — |
| next\_offset | 必填 | 整数 或 null | — |
| total | 必填 | 整数 | — |
| pending\_total | 必填 | 整数 | — |

#### Appointment

指定成员、助教类别和训练营期次。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| assistant\_type | 必填 | 字符串，枚举 \["association","camp"\] | — |
| camp\_year | 可省略 | 整数 或 null | — |

#### AppointmentItem

用真实成员 ID 和独立的初始口令创建后台账号。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| initial\_password | 必填 | 字符串，最短 12，最长 1024，格式 "password" | — |
| member\_account\_id | 必填 | 字符串，最短 1，最长 256 | — |

#### AppointmentRequest

描述一次原子任命的成员批次。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈AppointmentItem〉，至少项数 1，最多项数 20 | — |

#### ArchiveRequest

路线版本及归档原因。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |
| reason | 必填 | 字符串，最短 1，最长 1000 | — |

#### ArchiveResult

归档后的状态与版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| archived\_at | 必填 | 字符串，格式 "date-time" | — |
| route\_id | 必填 | 字符串 | — |
| status | 必填 | 字符串，固定 "archived" | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### ArchivedFile

归档后的资料标识、时间和并发版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| archived\_at | 必填 | 字符串，格式 "date-time" | — |
| file\_id | 必填 | 字符串，格式 "uuid" | — |
| version | 必填 | 整数 | — |

#### Assign

带两个预期状态的分配或换座请求。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_current\_seat\_id | 必填 | 字符串 或 null | — |
| expected\_target\_account\_id | 必填 | 字符串 或 null | — |
| seat\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |

#### Assignment

返回大作业定义、附件引用和并发编辑使用的版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assignment\_id | 必填 | 字符串 | — |
| attachments | 必填 | 数组〈FileRef〉 | — |
| course\_id | 必填 | 字符串 | — |
| description | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| requirement\_pdf | 可省略 | FileRef 或 null | — |
| revision | 必填 | 字符串 | — |

#### AssignmentList

返回课程的大作业列表及当前会话的写入能力。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| can\_write | 必填 | 布尔 | — |
| items | 必填 | 数组〈Assignment〉 | — |

#### Assistant

单条助教任期及其当前课程。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| active\_course\_ids | 必填 | 数组〈字符串〉 | — |
| assignments | 可省略 | ScopeResult 或 null | — |
| assistant\_id | 必填 | 字符串 | — |
| ended\_at | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| school | 必填 | 字符串 或 null | — |
| started\_at | 必填 | 字符串 或 null | — |
| title | 必填 | 字符串 | — |
| assistant\_type | 必填 | 字符串，枚举 association、camp 或 null | — |
| camp\_year | 必填 | 整数 或 null | — |
| department | 必填 | 字符串 或 null | — |
| grade | 必填 | 字符串 或 null | — |
| username | 必填 | 字符串 或 null | — |

#### AssociationStatusChange

提交成员协会关系状态和预期档案版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 `^[0-9]{1,10}$` | — |
| status | 必填 | 字符串，枚举 in_association、withdrawn、graduated、non_association | — |

#### Audience

指定成员账号或按当前任职角色和院系组合圈选。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 可省略 | 数组〈字符串〉，最多项数 500 | — |
| department | 可省略 | 字符串 或 null | — |
| roles | 可省略 | 数组〈字符串〉，最多项数 20 | — |

#### Award

共享徽章颁发事实以及可用的颁发依据。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| awarded\_at | 必填 | 整数 | — |
| badge\_award\_id | 必填 | 字符串 | — |
| badge\_id | 必填 | 字符串 | — |
| operator\_id | 必填 | 字符串 | — |
| owner\_id | 必填 | 字符串 | — |
| reason | 必填 | 字符串 或 null | — |

#### AwardBody

向成员批量颁发徽章。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 500 | — |
| idempotency\_key | 必填 | 字符串，最短 1，最长 128 | — |
| reason | 必填 | 字符串，最短 1，最长 2000 | — |

#### AwardHistoryItem

附带当前成员和徽章展示信息的颁发流水。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| awarded\_at | 必填 | 整数 | — |
| badge\_award\_id | 必填 | 字符串 | — |
| badge\_id | 必填 | 字符串 | — |
| badge\_name | 可省略 | 字符串 或 null | — |
| operator\_id | 必填 | 字符串 | — |
| operator\_name | 可省略 | 字符串 或 null | — |
| owner\_id | 必填 | 字符串 | — |
| owner\_name | 可省略 | 字符串 或 null | — |
| reason | 必填 | 字符串 或 null | — |
| username | 可省略 | 字符串 或 null | — |

#### AwardReceipt

已经提交的授级回执，支持按原操作重放。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| awarded\_at\_ms | 必填 | 整数 | — |
| certificate\_id | 必填 | 字符串，格式 "uuid" | — |
| level | 必填 | 字符串，固定 "卓越" | — |
| operator\_id | 必填 | 字符串 | — |
| operator\_name | 必填 | 字符串 | — |
| status | 可省略 | 字符串，默认 "passed"，固定 "passed" | — |

#### AwardResult

分别返回本次新增与事前已颁的流水。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| already\_awarded | 必填 | 数组〈Award〉 | — |
| created | 必填 | 数组〈Award〉 | — |

### 模型 B

#### BadgeListing

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈BadgeListingItem〉 | — |
| next\_offset | 必填 | 整数 或 null | — |
| award\_total | 必填 | 整数 | — |
| badge\_total | 必填 | 整数 | — |

#### BadgeListingItem

定义列表同时返回该徽章的独立获颁人数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| awarded\_count | 必填 | 整数 | — |
| badge\_id | 必填 | 字符串 | — |
| icon\_content\_version | 可省略 | 整数 或 null | — |
| icon\_file\_id | 可省略 | 字符串，格式 "uuid" 或 null | — |
| image\_url | 必填 | 字符串 | — |
| intro | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| status | 必填 | 字符串，枚举 active、disabled | — |
| type | 必填 | 字符串，枚举 activity、project、study | — |
| version | 必填 | 整数 | — |

#### BatchAwardReceipt

一项已登记的人工授级及操作者快照。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| awarded\_at\_ms | 必填 | 整数 | — |
| certificate\_id | 必填 | 字符串，格式 "uuid" | — |
| level | 必填 | 字符串，枚举 初阶、中阶、高阶、卓越 | — |
| operator\_id | 必填 | 字符串 | — |
| operator\_name | 必填 | 字符串 | — |
| status | 可省略 | 字符串，固定 "passed"，默认 "passed" | — |

#### BatchEligibility

学生当前的授级资格及失败原因。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| eligible | 必填 | 布尔 | — |
| message | 必填 | 字符串 或 null | — |

#### BatchItem

一位学员及该学员专用的受管证书编号。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| certificate\_id | 必填 | 字符串，格式 "uuid" 或 null | — |

#### BatchPreview

按输入顺序返回逐学员检查结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈BatchEligibility〉 | — |

#### BatchPreviewRequest

批量授级预览参数，幂等键仅在提交时生效。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| evidence | 必填 | 字符串，最短 1，最长 1000 | — |
| idempotency\_key | 可省略 | 字符串，格式 "uuid" 或 null | — |
| items | 必填 | 数组〈BatchItem〉，最少项数 1，最多项数 50 | — |
| level | 必填 | 字符串，枚举 初阶、中阶、高阶、卓越 | — |

#### BatchReceipt

按输入顺序返回持久化回执，供重试原样重放。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈BatchAwardReceipt〉 | — |

#### BatchReviewRequest

一批互不重复的认证申请终审决定。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈ReviewItem〉，至少项数 1，最多项数 50 | — |

#### BatchReviewResult

与请求顺序一致的逐项审核回执或业务错误。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈ReviewReceipt 或 ReviewFailure〉 | — |

#### BatchSubmitRequest

正式批次必须携带幂等键。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| evidence | 必填 | 字符串，最短 1，最长 1000 | — |
| idempotency\_key | 必填 | 字符串，格式 "uuid" | — |
| items | 必填 | 数组〈BatchItem〉，最少项数 1，最多项数 50 | — |
| level | 必填 | 字符串，枚举 初阶、中阶、高阶、卓越 | — |

#### Body\_list\_import\_sheets\_api\_auth\_seating\_layout\_imports\_sheets\_post

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| file | 必填 | 字符串 | — |

#### Body\_preview\_import\_api\_auth\_seating\_layout\_imports\_preview\_post

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| file | 必填 | 二进制 / File | — |
| new\_classroom\_name | 可省略 | 字符串 或 null | — |
| sheet\_name | 必填 | 字符串，最短 1，最长 31 | — |
| target\_classroom\_id | 可省略 | 字符串 或 null | — |

### 模型 C

#### CampGroup

设置组长所用的小组标识、当前组长和版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| group\_id | 必填 | 字符串，格式 "uuid" | — |
| leader\_account\_id | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| revision | 必填 | 整数 | — |
| leader\_name | 可省略 | 字符串 或 null | — |
| leader\_username | 可省略 | 字符串 或 null | — |

#### CampSchools

所选年度的院校，空值表示未填写。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| schools | 必填 | 数组〈字符串 或 null〉 | — |

#### CampYears

实际参营年度，从新到旧。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| years | 必填 | 数组〈整数〉 | — |

#### Candidate

候选成员及当前座位。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| school | 必填 | 字符串 或 null | — |
| seat\_assignment | 必填 | Seat 或 null | — |
| username | 必填 | 字符串 | — |

#### Candidates

按固定顺序返回的候选成员分页。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈Candidate〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Cell

已保存的布局格及稳定标识。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cell\_id | 必填 | 字符串 | — |
| cell\_type | 必填 | 字符串，枚举 \["seat","podium","door","window","front\_door","back\_door","blocked"\] | — |
| col\_no | 必填 | 整数 | — |
| is\_active | 必填 | 布尔 或 null | — |
| row\_no | 必填 | 整数 | — |
| seat\_no | 必填 | 字符串 或 null | — |

#### CellDraft

预览中的布局格。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cell\_type | 必填 | 字符串，枚举 \["seat","podium","door","window","front\_door","back\_door","blocked"\] | — |
| col\_no | 必填 | 整数 | — |
| is\_active | 必填 | 布尔 或 null | — |
| row\_no | 必填 | 整数 | — |
| seat\_no | 必填 | 字符串 或 null | — |

#### Certificate

已颁证书的元数据，编号沿用正式认证记录。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| approved\_at\_ms | 必填 | 整数 或 null | — |
| certificate\_id | 必填 | 字符串 | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶","卓越"\] | — |
| name | 必填 | 字符串 或 null | — |
| school | 必填 | 字符串 或 null | — |
| status | 必填 | 字符串，固定 "passed" | — |

#### Change

一次操作影响的成员及新座位。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| seat\_assignment | 必填 | Seat 或 null | — |

#### ChangeBody

提交限改密凭据及新的长期密码。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| change\_token | 必填 | 字符串，最短 1，最长 4096，格式 "password" | — |
| new\_password | 必填 | 字符串，最短 12，最长 128，格式 "password" | — |

#### ChangeRequired

临时密码换取的限改密凭据。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| change\_token | 必填 | 字符串 | — |
| password\_change\_required | 可省略 | 布尔，默认 true，固定 true | — |

#### Changes

本次提交影响的全体成员。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈Change〉 | — |

#### Chapter

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_id | 必填 | 字符串 | — |
| description | 可省略 | 字符串或 null | 本章要点。旧记录或旧快照可为空。 |
| name | 必填 | 字符串 | — |
| no | 必填 | 字符串 | — |
| reference\_links | 可省略 | 数组〈ChapterReferenceLink〉，最多 100 项 | 读取时始终返回。保持保存顺序，无链接时返回 []。 |
| tasks | 必填 | 数组〈Task〉 | — |
| library\_materials | 可省略 | 数组〈ChapterLibraryMaterial〉，最多项数 100 | 按保存顺序返回；旧库或旧快照无绑定时返回空数组。 |

#### ChapterCreate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| name | 必填 | 字符串，最短 1，最长 120 | — |

#### ChapterLibraryMaterial

为章节返回绑定时的版本文件名。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| library\_content\_version | 必填 | 整数，最小 1，小于 9223372036854775808 | — |
| library\_file\_id | 必填 | 字符串，格式 "uuid" | — |
| name | 必填 | 字符串 | — |

#### ChapterLibrarySelection

指定章节资料的固定内容版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| library\_content\_version | 必填 | 整数，最小 1，小于 9223372036854775808 | — |
| library\_file\_id | 必填 | 字符串，格式 "uuid" | — |

#### ChapterReferenceLink

章节内的外部网页链接。服务端保存并回传 URL，不抓取链接内容。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| name | 必填 | 字符串，去除首尾空白后须 1–180 字符 | 链接标题。 |
| url | 必填 | 字符串，最长 2048 字符 | 完整 HTTP(S) URL，必须含主机。不能含用户信息、空白、控制字符或反斜杠。保留提交原文。 |
| description | 可省略 | 字符串，最多 1000 字符 | 链接简介。省略或传空字符串时响应省略，不能传 null。 |

示例：`{"name":"实验指南","url":"https://example.test/guide","description":"阅读第一节"}`。

#### Classroom

单个教室及布局配置状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| classroom\_id | 必填 | 字符串 | — |
| has\_layout | 必填 | 布尔 | — |
| name | 必填 | 字符串 | — |

#### Classrooms

教室列表。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈Classroom〉 | — |

#### Confirm

确认由当前管理员创建的导入预览。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| preview\_id | 必填 | 字符串，格式 "uuid" | — |

#### ConfirmRequest

绑定已预览的名单和本次确认的幂等键。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| idempotency\_key | 必填 | 字符串，格式 "uuid" | — |
| preview\_id | 必填 | 字符串，格式 "uuid" | — |
| skip\_invalid | 可省略 | 布尔，默认 false | — |

#### ConfirmResult

返回批次回执和仅首次响应包含的初始凭据。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| batch\_id | 必填 | 字符串，格式 "uuid" | — |
| items | 必填 | 数组〈ProvisionedAccount〉 | — |
| result | 必填 | 字符串，枚举 \["created","replayed"\] | — |

#### Confirmation

指定课程、发布版本、报名学员和确认依据。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 100 | — |
| course\_id | 必填 | 字符串，最短 1，最长 200 | — |
| evidence | 必填 | 字符串，最短 1，最长 2000 | — |
| idempotency\_key | 必填 | 字符串，格式约束 "^\[a-zA-Z0-9.\_:-\]{1,128}$" | — |
| version\_id | 必填 | 字符串，格式 "uuid" | — |

#### ConfirmationItem

返回单个学员的确认结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| result | 必填 | 字符串，枚举 \["confirmed","already\_completed","not\_enrolled","version\_mismatch"\] | — |

#### ConfirmationResult

保存整批流水标识与按请求顺序排列的逐项结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| confirmation\_id | 必填 | 字符串，格式 "uuid" | — |
| items | 必填 | 数组〈ConfirmationItem〉 | — |

#### CourseActivity

一门已发布课程中学习进度严格介于零和百分之百的学员人数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| learners | 必填 | 整数 | — |
| name | 必填 | 字符串 | — |

#### CourseAuditGroups

六组名单。数据不可用时返回 null。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| completed | 必填 | 数组〈CourseAuditPerson〉 或 null | — |
| expected | 必填 | 数组〈CourseAuditPerson〉 | — |
| history | 必填 | 数组〈CourseAuditPerson〉 或 null | — |
| learning | 必填 | 数组〈CourseAuditPerson〉 或 null | — |
| not\_started | 必填 | 数组〈CourseAuditPerson〉 或 null | — |
| unknown | 必填 | 数组〈CourseAuditPerson〉 | — |

#### CourseAuditPerson

一位学员在发布课程版本中的核对信息。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| name | 必填 | 字符串 或 null | — |
| percent | 必填 | 整数 或 null | — |
| username | 必填 | 字符串 或 null | — |

#### CourseAvailabilityResult

返回课程有效状态及新的并发时间。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### CourseAvailabilityUpdate

指定停用状态和从课程接口读到的并发时间。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| disabled | 必填 | 布尔 | — |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### CourseCatalogEntry

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_count | 必填 | 整数 | — |
| course\_id | 必填 | 字符串 | — |
| description | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |
| latest\_version\_number | 可省略 | 整数 或 null | — |

#### CourseCreate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapters | 可省略 | 数组〈ChapterCreate〉，最多项数 100 | — |
| description | 可省略 | 字符串 或 null | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶"\] | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| period | 必填 | 字符串，固定 "2026-2027" | — |
| require_course_version | 可省略 | 布尔，默认 false | 独立建课传 true，首次插入前复核课程版本写入配置 |
| client_request_id | 可省略 | UUID v4 或 null | 同一次创建动作固定使用同一随机标识，首次响应不确定时按原内容重试 |

#### CourseCreated

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_count | 必填 | 整数 | — |
| chapters | 必填 | 数组〈Chapter〉 | — |
| course\_id | 必填 | 字符串 | — |
| description | 必填 | 字符串 或 null | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶"\] | — |
| materials | 必填 | 数组〈Material〉 | — |
| material_notes | 可省略 | 字符串或 null | 草稿提交时最多 2000 字，省略保留，空白或 null 清空 |
| name | 必填 | 字符串 | — |
| period | 必填 | 字符串，固定 "2026-2027" | — |
| periods | 必填 | 数组〈字符串〉 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### CourseDetail

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_count | 必填 | 整数 | — |
| chapters | 必填 | 数组〈Chapter〉 | — |
| course\_id | 必填 | 字符串 | — |
| description | 必填 | 字符串 或 null | — |
| level | 必填 | 字符串 或 null | — |
| materials | 必填 | 数组〈Material〉 | — |
| material_notes | 可省略 | 字符串或 null | 草稿提交时最多 2000 字，省略保留，空白或 null 清空 |
| name | 必填 | 字符串 | — |
| periods | 必填 | 数组〈字符串〉 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### CourseDraftDetail

提供课程详情及保存、发布使用的草稿版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_count | 必填 | 整数 | — |
| chapters | 必填 | 数组〈Chapter〉 | — |
| course\_id | 必填 | 字符串 | — |
| description | 必填 | 字符串 或 null | — |
| draft\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| level | 必填 | 字符串 或 null | — |
| materials | 必填 | 数组〈Material〉 | — |
| material_notes | 可省略 | 字符串或 null | 草稿提交时最多 2000 字，省略保留，空白或 null 清空 |
| name | 必填 | 字符串 | — |
| periods | 必填 | 数组〈字符串〉 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### CourseDraftUpdate

以课程草稿版本检查并发，并按完整有序正文保存。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapters | 必填 | 数组〈DraftChapter〉，最多项数 100 | — |
| description | 必填 | 字符串 或 null | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| level | 必填 | 字符串 或 null | — |
| materials | 必填 | 数组〈DraftMaterial〉，最多项数 200 | — |
| material_notes | 可省略 | 字符串或 null | 草稿提交时最多 2000 字，省略保留，空白或 null 清空 |
| name | 必填 | 字符串，最短 1，最长 120 | — |

#### CourseEvidence

随指定申请留存的课程证据。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_name | 必填 | 字符串 | — |
| learning\_status | 必填 | 字符串 或 null | — |
| qualification | 必填 | 字符串 或 null | — |
| report\_result | 必填 | 字符串 或 null | — |
| report\_reviewer | 必填 | 字符串 或 null | — |
| teaching\_assistant | 必填 | 字符串 或 null | — |

#### CourseMaterialAppend

向指定修订的课程草稿追加一个资料版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 `^[0-9a-f]{64}$` | — |
| library\_content\_version | 必填 | 整数，最小 1，小于 9223372036854775808 | — |
| library\_file\_id | 必填 | 字符串，格式 "uuid" | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |

#### CourseSummaryItem

一门课程在同一报名版本上的完成计数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| completed | 必填 | 整数 | — |
| completion\_percent | 必填 | 整数 或 null | — |
| course\_id | 必填 | 字符串 | — |
| enrolled | 必填 | 整数 | — |
| name | 必填 | 字符串 | — |
| version\_id | 必填 | 字符串 或 null | — |
| version\_number | 必填 | 整数 或 null | — |

#### CourseSummaryPage

一页课程汇总和统计数据源缺失提示。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈CourseSummaryItem〉 | — |
| next\_offset | 必填 | 整数 或 null | — |
| unavailable | 必填 | 数组〈字符串〉 | — |

#### CourseUsage

固定引用所在的课程、可选章节及版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_id | 必填 | 字符串 或 null | — |
| chapter\_name | 必填 | 字符串 或 null | — |
| content\_version | 必填 | 整数，大于 0 | — |
| course\_id | 必填 | 字符串 | — |
| course\_name | 必填 | 字符串 | — |
| course\_version\_id | 必填 | 字符串，格式 "uuid" 或 null | — |
| course\_version\_number | 必填 | 整数 或 null | — |
| source | 必填 | 字符串，枚举 draft、published | — |

#### CourseVersionCreate

指定要发布的草稿版本及选填说明。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| release\_notes | 可省略 | 字符串 或 null | — |

#### CourseVersionDetail

返回发布时固化的课程完整正文。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| draft\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| name | 必填 | 字符串 | — |
| published\_at | 必填 | 字符串，格式 "date-time" | — |
| release\_notes | 必填 | 字符串 或 null | — |
| snapshot | 必填 | CourseDetail | — |
| status | 必填 | 字符串，固定 "published" | — |
| version\_id | 必填 | 字符串，格式 "uuid" | — |
| version\_number | 必填 | 整数 | — |

#### CourseVersionSummary

显示供路线选择的课程版本摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| draft\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| name | 必填 | 字符串 | — |
| published\_at | 必填 | 字符串，格式 "date-time" | — |
| release\_notes | 必填 | 字符串 或 null | — |
| status | 必填 | 字符串，固定 "published" | — |
| version\_id | 必填 | 字符串，格式 "uuid" | — |
| version\_number | 必填 | 整数 | — |

#### CreateBadge

使用 HTTPS 地址或资料图标创建徽章。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| icon\_file\_id | 可省略 | 字符串 或 null | — |
| image\_url | 可省略 | 字符串 或 null | — |
| intro | 必填 | 字符串，最长 2000 | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| type | 必填 | 字符串，枚举 \["activity","project","study"\] | — |

#### CreateFolder

新建根目录或同分类的子目录。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| kind | 必填 | 字符串，格式约束 "^\[a-z\]\[a-z0-9\_-\]{0,31}$" | — |
| name | 必填 | 字符串，最短 1，最长 128，格式约束 "^\[^/\\\\\\\\\\\\x00-\\\\x1f\\\\x7f\]+$" | — |
| parent\_id | 可省略 | 字符串 或 null | — |

### 模型 D

#### DepartmentBatch

一批需要原子提交的部门变更。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈DepartmentChange〉，至少项数 1，最多项数 100 | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |

#### DepartmentBatchResult

更新后的部门版本和按请求顺序排列的操作结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| revision | 必填 | 字符串 | — |
| unchanged\_account\_ids | 必填 | 数组〈字符串〉 | — |
| updated\_account\_ids | 必填 | 数组〈字符串〉 | — |

#### DepartmentChange

指定成员在目标部门的最终归属与职务。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| action | 必填 | 字符串，枚举 \["add","remove","set\_role"\] | — |
| role | 可省略 | 字符串 或 null | — |
| title | 可省略 | 字符串 或 null | — |

#### Directory

助教任期分页和同范围的分类计数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts | 必填 | app\_\_teaching\_assistants\_\_schemas\_\_Counts | — |
| items | 必填 | 数组〈Assistant〉 | — |
| next\_offset | 必填 | 整数 或 null | — |
| statistics | 必填 | Statistics | — |

#### Distribution

返回当前路线名单、名单版本及最近一次发布的时间信息。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| next_offset | 可省略 | 整数或 null | 返回完整名单时为 null |
| published\_at | 必填 | 字符串 或 null | — |
| published\_updated\_at | 必填 | 字符串 或 null | — |
| revision | 必填 | 字符串 | — |
| students | 必填 | 数组〈Student〉 | — |

#### DraftChapter

表示章节及按提交顺序排列的任务。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapter\_id | 可省略 | 字符串 或 null | — |
| description | 可省略 | 字符串（最长 2000 字符）或 null | 本章要点。省略保留原值，显式 null 清空原值。 |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| reference\_links | 可省略 | 数组〈ChapterReferenceLink〉，最多 100 项 | 省略保留原值，[] 清空，不接受 null。 |
| library_materials | 可省略 | 固定版本资料数组 | 省略保留，传 [] 清空 |
| tasks | 必填 | 数组〈DraftTask〉，最多项数 200 | — |

#### DraftMaterial

表示现有课程资料引用字段。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| oss\_key | 可省略 | 字符串 或 null | — |
| url | 可省略 | 字符串 或 null | — |
| library\_content\_version | 可省略 | 整数，最小 1，小于 9223372036854775808 或 null | — |
| library\_file\_id | 可省略 | 字符串，格式 "uuid" 或 null | — |

#### DraftTask

表示草稿任务，新增时省略任务 ID。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts\_toward\_progress | 必填 | 布尔 | — |
| description | 可省略 | 字符串 或 null | — |
| estimated_minutes | 必填 | 1–1440 的整数或 null | 不接受小数和数值字符串 |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| requirement | 可省略 | 字符串 或 null，默认 "required" | — |
| task\_id | 可省略 | 字符串 或 null | — |

### 模型 E

#### EditFile

修改说明、标题、分类、目录和资料库引用。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| add\_references | 可省略 | 数组〈Reference〉，最多项数 100 | — |
| category | 可省略 | 字符串 或 null | — |
| description | 可省略 | 字符串 或 null | — |
| expected\_version | 必填 | 整数，最小 1，小于 9223372036854776000 | — |
| folder\_id | 可省略 | 字符串 或 null | — |
| remove\_references | 可省略 | 数组〈Reference〉，最多项数 100 | — |
| title | 可省略 | 字符串 或 null | — |

#### EditLayout

按预期版本应用一批布局修改。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈Add 或 Move 或 SetActive〉，至少项数 1，最多项数 1600 | — |
| expected\_layout\_revision | 必填 | 整数，最小 1，最大 9223372036854776000 | — |

#### EditedLayout

修改后的布局及版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cells | 必填 | 数组〈Cell〉 | — |
| classroom\_id | 必填 | 字符串 | — |
| layout\_revision | 必填 | 整数 | — |

#### Event

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| actor | 可省略 | 字符串 或 null | — |
| at | 必填 | 字符串，格式 "date-time" | — |
| id | 必填 | 字符串 | — |
| label | 必填 | 字符串 | — |

#### ExportRequest

一批不同的已签发证书 ID。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| certificate\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 20 | — |

### 模型 F

#### FeedbackRequest

错配路线、学员和人工说明。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| reason | 必填 | 字符串，最短 1，最长 1000 | — |
| route\_id | 必填 | 字符串，最短 1，最长 256 | — |
| student\_id | 必填 | 字符串，最短 1，最长 256 | — |

#### FeedbackResult

反馈的记录编号和创建时间。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| created\_at | 必填 | 字符串，格式 "date-time" | — |
| feedback\_id | 必填 | 字符串 | — |

#### FileDetail

当前资料元数据及调用者可见引用。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| category | 必填 | 字符串 或 null | — |
| content\_version | 必填 | 整数 | — |
| created\_at | 必填 | 字符串，格式 "date-time" | — |
| description | 必填 | 字符串 或 null | — |
| file\_id | 必填 | 字符串，格式 "uuid" | — |
| filename | 必填 | 字符串 | — |
| folder\_id | 必填 | 字符串 或 null | — |
| media\_type | 必填 | 字符串 | — |
| purpose | 必填 | 字符串，枚举 \["general","avatar","template"\] | — |
| reference\_count | 可省略 | 整数 或 null | — |
| references | 必填 | 数组〈Reference〉 | — |
| size\_bytes | 必填 | 整数 | — |
| title | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |
| version | 必填 | 整数 | — |

#### FileReadDetail

仅供 GET 的资料详情，附当前可见的课程固定引用。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| category | 必填 | 字符串 或 null | — |
| content\_version | 必填 | 整数 | — |
| course\_usages | 必填 | 数组〈CourseUsage〉 或 null | 业务管理员可见的课程草稿及历史发布版本的固定引用。null 表示不可见或来源不可用，[] 表示无匹配引用。 |
| created\_at | 必填 | 字符串，格式 "date-time" | — |
| description | 必填 | 字符串 或 null | — |
| file\_id | 必填 | 字符串，格式 "uuid" | — |
| filename | 必填 | 字符串 | — |
| folder\_id | 必填 | 字符串，格式 "uuid" 或 null | — |
| media\_type | 必填 | 字符串 | — |
| purpose | 必填 | 字符串，枚举 general、avatar、template | — |
| reference\_count | 可省略 | 整数 或 null | — |
| references | 必填 | 数组〈Reference〉 | — |
| size\_bytes | 必填 | 整数 | — |
| title | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |
| version | 必填 | 整数 | — |

#### FileRef

记录附件的文件标识、原名、字节数及下载路径。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| download\_url | 必填 | 字符串 | — |
| file\_id | 必填 | 字符串，格式 "uuid" | — |
| original\_name | 必填 | 字符串 | — |
| size\_bytes | 必填 | 整数 | — |

#### FileSummary

资料当前元数据，不含正文和内部存储地址。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| category | 必填 | 字符串 或 null | — |
| content\_version | 必填 | 整数 | — |
| created\_at | 必填 | 字符串，格式 "date-time" | — |
| description | 必填 | 字符串 或 null | — |
| file\_id | 必填 | 字符串，格式 "uuid" | — |
| filename | 必填 | 字符串 | — |
| folder\_id | 必填 | 字符串 或 null | — |
| media\_type | 必填 | 字符串 | — |
| purpose | 必填 | 字符串，枚举 \["general","avatar","template"\] | — |
| reference\_count | 可省略 | 整数 或 null | — |
| size\_bytes | 必填 | 整数 | — |
| title | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |
| version | 必填 | 整数 | — |

#### FinalReviewAudit

后台终审已提交的决定及补充要求。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| action | 必填 | 字符串，枚举 \["return","approve","reject"\] | — |
| from\_status | 必填 | 字符串，固定 "minister\_approved" | — |
| reason | 必填 | 字符串 或 null | — |
| reviewed\_at\_ms | 必填 | 整数 | — |
| reviewer\_id | 必填 | 字符串 | — |
| reviewer\_name | 必填 | 字符串 | — |
| supplement\_items | 必填 | 数组〈SupplementItem〉 | — |
| to\_status | 必填 | 字符串，枚举 \["processing","rejected"\] | — |

#### Folder

目录的父节点、分类、归档状态及当前版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| archived\_at | 必填 | 字符串 或 null | — |
| folder\_id | 必填 | 字符串，格式 "uuid" | — |
| kind | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| parent\_id | 必填 | 字符串 或 null | — |
| version | 必填 | 整数 | — |

#### FolderListItem

包含 FolderWithCounts 的全部字段。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| subtree\_file\_count | 可省略 | 整数，最小 0，或 null | 仅根目录列表必填。活跃根目录及活跃后代中的活跃可见文件总数，统计不可用时为 null |
| archived\_at | 必填 | 字符串，格式 "date-time" 或 null | — |
| child\_folder\_count | 必填 | 整数，最小 0 | 直接活跃子目录数 |
| file\_count | 必填 | 整数，最小 0 或 null | 直接活跃且可见的文件数；文件来源不可读时为 null |
| folder\_id | 必填 | 字符串，格式 "uuid" | — |
| kind | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| parent\_id | 必填 | 字符串，格式 "uuid" 或 null | — |
| version | 必填 | 整数 | — |

#### FolderPage

指定父目录下的一页直接子节点。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈FolderListItem〉 | 本页目录及直接计数，根目录列表另附子树文件数 |
| next\_offset | 必填 | 整数 或 null | 下一页偏移量，结束时为 null |

#### FolderWithCounts

包含 Folder 的全部字段，并增加两个必填字段。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| child\_folder\_count | 必填 | 整数，最小 0 | 直接活跃子目录数 |
| file\_count | 必填 | 整数，最小 0，或 null | 直接活跃且可见的文件数，来源不可读时为 null |
| archived\_at | 必填 | 字符串，格式 "date-time" 或 null | — |
| folder\_id | 必填 | 字符串，格式 "uuid" | — |
| kind | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| parent\_id | 必填 | 字符串，格式 "uuid" 或 null | — |
| version | 必填 | 整数 | — |

### 模型 G

#### GradeStudents

同一在训范围内一个年级的学员数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| grade | 必填 | 字符串 | — |
| students | 必填 | 整数 | — |

### 模型 I

#### Identity

返回页面需要的最小账号信息。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| role | 必填 | 字符串 | — |

#### ImportIssue

工作表或指定单元格的错误。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cell | 必填 | 字符串 或 null | — |
| message | 必填 | 字符串 | — |

#### ImportedLayout

已导入的教室和座位数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| classroom\_id | 必填 | 字符串 | — |
| seat\_count | 必填 | 整数 | — |

### 模型 L

#### Layout

教室座位图及所查年度占用统计。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assigned\_count | 必填 | 整数 | — |
| cells | 必填 | 数组〈OccupiedCell〉 | — |
| classroom\_id | 必填 | 字符串 | — |
| layout\_revision | 必填 | 整数 或 null | — |
| name | 必填 | 字符串 | — |
| seat\_count | 必填 | 整数 | — |

#### LeaderBatch

一期训练营内需要原子提交的组长调整。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| changes | 必填 | 数组〈LeaderChange〉，至少项数 1，最多项数 100 | — |

#### LeaderBatchResult

按请求顺序返回变更后的小组及新版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| camp\_year | 必填 | 整数 | — |
| groups | 必填 | 数组〈CampGroup〉 | — |

#### LeaderCandidate

已编组且当前在训的参营成员。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| group\_id | 必填 | 字符串，格式 "uuid" | — |
| name | 必填 | 字符串 | — |
| username | 必填 | 字符串 或 null | — |

#### LeaderChange

指定一个小组的目标组长，空值表示撤销。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 整数，最小 1，最大 9223372036854776000 | — |
| group\_id | 必填 | 字符串，格式 "uuid" | — |
| leader\_account\_id | 必填 | 字符串 或 null | — |

#### LearningCapabilities

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| can_create_course | 必填 | 布尔 | 基础建课及版本写入同时可用 |
| can_write_course_versions | 必填 | 布尔 | 复制、保存完整草稿及发布课程版本 |
| can_manage_course_availability | 可省略 | 布尔 | 缺省时不开放停用或恢复 |
| can_write_routes | 必填 | 布尔 | 含对应业务创建人存在性检查 |
| can\_write\_tasks | 必填 | 布尔 | — |

#### LoginBody

接受登录名和原始密码。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串，最长 128 | — |
| password | 必填 | 字符串，最长 1024，格式 "password" | — |

### 模型 M

#### ManualAwardRequest

人工授级申请参数及受管证书 UUID。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| certificate\_id | 必填 | 字符串，格式 "uuid" | — |
| evidence | 必填 | 字符串，最短 1，最长 1000 | — |
| idempotency\_key | 必填 | 字符串，格式 "uuid" | — |
| level | 必填 | 字符串，固定 "卓越" | — |

#### MatchCandidate

待试算的路线条件。key 为请求内标识，route\_id 可指向已有路线。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| excluded\_student\_ids | 可省略 | 数组〈字符串〉，最多项数 500 | — |
| is\_default | 可省略 | 布尔，默认 false | — |
| key | 必填 | 字符串，最短 1，最长 256 | — |
| priority | 必填 | 整数，最小 0，最大 10000 | — |
| route\_id | 可省略 | 字符串 或 null | — |
| schools | 可省略 | 数组〈字符串〉，最多项数 100 | — |

#### MatchResult

单个样本的匹配结果、命中候选及所选候选。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| matching\_keys | 可省略 | 数组〈字符串〉 | — |
| result | 必填 | 字符串，枚举 \["matched","manual\_review","defaulted","no\_match","excluded","not\_student","not\_found"\] | — |
| selected\_key | 可省略 | 字符串 或 null | — |
| student\_id | 必填 | 字符串 | — |

#### Material

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| name | 必填 | 字符串 | — |
| oss\_key | 必填 | 字符串 或 null | — |
| url | 必填 | 字符串 或 null | — |
| library\_content\_version | 可省略 | 整数 或 null | — |
| library\_file\_id | 可省略 | 字符串，格式 "uuid" 或 null | — |

#### Member

参营成员摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| school | 必填 | 字符串 或 null | — |
| username | 必填 | 字符串 | — |

#### MemberCampGroup

来自正式小组名单的参营小组。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| is\_leader | 必填 | 布尔 | — |
| name | 必填 | 字符串 | — |
| year | 必填 | 整数 | — |

#### MemberDetail

成员档案详情及当前可用的参营信息。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| association_status | 必填 | 字符串 | `in_association`、`withdrawn`、`graduated` 或 `non_association` |
| camp_departments | 可省略 | 字符串数组 | 全部参营年份对应的部门 |
| avatar\_url | 必填 | 字符串 或 null | — |
| camp\_years | 必填 | 数组〈整数〉 或 null | 参营年度。来源不可用时为 null，已知无记录时为空数组。 |
| camp_groups | 可省略 | 数组或 null | 每项含 `year`、`name`、`is_leader` |
| current_course | 可省略 | 字符串或 null | 当前课程 |
| department_duties | 可省略 | 字符串数组 | 成员当前部门职责 |
| department | 必填 | 字符串 或 null | — |
| engineer\_level | 必填 | 字符串 或 null | — |
| grade | 必填 | 字符串 或 null | — |
| major | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| revision | 可省略 | 字符串 或 null | — |
| roles | 必填 | 数组〈字符串〉 | — |
| school | 必填 | 字符串 或 null | — |
| student\_number | 必填 | 字符串 或 null | — |
| training\_status | 必填 | 字符串 或 null | — |
| username | 必填 | 字符串 | — |

#### MemberPage

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈MemberSummary〉 | — |
| matched_count | 必填 | 整数 | 分页前命中人数 |
| next\_offset | 必填 | 整数 或 null | — |

#### MemberPatch

部分更新成员的基础个人资料。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9\]{1,10}$" | — |
| grade | 可省略 | 字符串 或 null | — |
| major | 可省略 | 字符串 或 null | — |
| name | 可省略 | 字符串 或 null | — |
| school | 可省略 | 字符串 或 null | — |
| student\_number | 可省略 | 字符串 或 null | — |

#### MemberSummary

供成员列表和选人使用的档案摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| association_status | 必填 | 字符串 | `in_association`、`withdrawn`、`graduated` 或 `non_association` |
| camp_departments | 可省略 | 字符串数组 | 全部参营年份对应的部门 |
| department | 必填 | 字符串 或 null | — |
| grade | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| roles | 必填 | 数组〈字符串〉 | — |
| school | 必填 | 字符串 或 null | — |
| training\_status | 必填 | 字符串 或 null | — |
| username | 必填 | 字符串 | — |

#### Move

移动座位但保留其标识和座号。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cell\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |
| col\_no | 必填 | 整数，最小 1，最大 40 | — |
| operation | 必填 | 字符串，固定 "move\_seat" | — |
| row\_no | 必填 | 整数，最小 1，最大 40 | — |

### 模型 N

#### NotReadyStatus

依赖未就绪时的公开标记，不包含诊断详情。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| status | 必填 | 字符串，固定 "not_ready" | — |

#### Notification

后台历史中的消息快照和当前回执计数，时间为 Unix 毫秒。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| content | 必填 | 字符串 | — |
| deadline\_at | 必填 | 整数 或 null | — |
| deleted\_count | 必填 | 整数 | — |
| id | 必填 | 字符串 | — |
| kind | 必填 | 字符串，枚举 \["notification","ta\_message","ta\_task","legacy"\] | — |
| read\_count | 必填 | 整数 | — |
| recipient\_count | 必填 | 整数 | — |
| sender\_id | 必填 | 字符串 | — |
| sent\_at | 必填 | 整数 | — |
| status | 必填 | 字符串，枚举 \["sent","partially\_sent","no\_recipients"\] | — |
| title | 必填 | 字符串 | — |
| unreachable\_count | 必填 | 整数 | — |

#### NotificationHistoryItem

历史条目可附共享管理员的当前显示名。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| content | 必填 | 字符串 | — |
| deadline\_at | 必填 | 整数 或 null | — |
| deleted\_count | 必填 | 整数 | — |
| id | 必填 | 字符串 | — |
| kind | 必填 | 字符串，枚举 notification、ta_message、ta_task、legacy | — |
| read\_count | 必填 | 整数 | — |
| recipient\_count | 必填 | 整数 | — |
| sender\_id | 必填 | 字符串 | — |
| sender\_name | 可省略 | 字符串 或 null | — |
| sent\_at | 必填 | 整数 | — |
| status | 必填 | 字符串，枚举 sent、partially_sent、no_recipients | — |
| title | 必填 | 字符串 | — |
| unreachable\_count | 必填 | 整数 | — |

### 模型 O

#### OccupiedCell

附带所查年度分配的布局格。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assignment | 必填 | Member 或 null | — |
| cell\_id | 必填 | 字符串 | — |
| cell\_type | 必填 | 字符串，枚举 \["seat","podium","door","window","front\_door","back\_door","blocked"\] | — |
| col\_no | 必填 | 整数 | — |
| is\_active | 必填 | 布尔 或 null | — |
| row\_no | 必填 | 整数 | — |
| seat\_no | 必填 | 字符串 或 null | — |

#### Organization

由成员档案推导的组织摘要。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| camp\_year | 必填 | 整数 或 null | — |
| kind | 必填 | 字符串，枚举 \["department","camp"\] | — |
| member\_count | 必填 | 整数 | — |
| name | 必填 | 字符串 | — |
| organization\_id | 必填 | 字符串 | — |

#### OrganizationDetail

组织属性与筛选后的名单页。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| camp\_year | 必填 | 整数 或 null | — |
| groups | 必填 | 数组〈CampGroup〉 或 null | — |
| kind | 必填 | 字符串，枚举 \["department","camp"\] | — |
| member\_count | 必填 | 整数 | — |
| members | 必填 | Page\_OrganizationMember\_ | — |
| name | 必填 | 字符串 | — |
| organization\_id | 必填 | 字符串 | — |
| revision | 必填 | 字符串 或 null | — |
| titles\_available | 必填 | 布尔 | — |
| active\_count | 必填 | 整数 | — |
| matched\_count | 必填 | 整数 | — |
| school\_count | 必填 | 整数 | — |

#### OrganizationDirectory

组织索引及训练营数据来源状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| camp\_source\_available | 必填 | 布尔 | — |
| items | 必填 | 数组〈Organization〉 | — |

#### OrganizationMember

当前成员与其在目标部门的有效职务。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| name | 必填 | 字符串 或 null | — |
| school | 必填 | 字符串 或 null | — |
| grade | 必填 | 字符串 或 null | 成员档案年级。未填写、空字符串或旧库缺少属性时为 null。 |
| titles | 必填 | 数组〈字符串〉 | — |
| camp\_role | 必填 | 字符串，枚举 leader、student 或 null | — |
| duties | 必填 | 数组〈字符串〉 | — |
| training\_status | 必填 | 字符串，枚举 active、withdrawn 或 null | — |
| username | 必填 | 字符串 或 null | — |

#### Overview

记录筛选范围、指标及缺少可靠数据来源的项目。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| active\_assistants | 可省略 | 整数 或 null | — |
| active\_students | 可省略 | 整数 或 null | — |
| camp\_participants | 可省略 | 整数 或 null | — |
| camp\_year | 必填 | 整数 或 null | — |
| certifications | 可省略 | 字典〈字符串, 整数〉 或 null | — |
| courses | 可省略 | 数组〈CourseActivity〉 或 null | — |
| members | 可省略 | 整数 或 null | — |
| school | 必填 | 字符串 或 null | — |
| schools | 可省略 | 整数 或 null | — |
| unavailable | 必填 | 数组〈字符串〉 | — |
| active\_association\_assistants | 可省略 | 整数 或 null | — |
| active\_camp\_assistants | 可省略 | 整数 或 null | — |
| camp\_active\_students | 可省略 | 整数 或 null | — |
| certification\_pending | 可省略 | 整数 或 null | — |
| grade\_students | 可省略 | 数组〈GradeStudents〉 或 null | — |
| school\_students | 可省略 | 数组〈SchoolStudents〉 或 null | — |

### 模型 P

#### Page\_AdminAccountSummary\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈AdminAccountSummary〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_AwardHistoryItem\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈AwardHistoryItem〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_Certificate\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈Certificate〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page_CourseCatalogEntry_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈CourseCatalogEntry〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_CourseVersionSummary\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈CourseVersionSummary〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_FileSummary\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈FileSummary〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_LeaderCandidate\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈LeaderCandidate〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_NotificationHistoryItem\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈NotificationHistoryItem〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_OrganizationMember\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈OrganizationMember〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_RecipientReceipt\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈RecipientReceipt〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Page\_Route\_

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈Route〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### PatchBadge

保留省略字段，显式 null 不属于可写值。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_version | 必填 | 整数，最小 0 | — |
| icon\_file\_id | 可省略 | 字符串 或 null | — |
| image\_url | 可省略 | 字符串 或 null | — |
| intro | 可省略 | 字符串 或 null | — |
| name | 可省略 | 字符串 或 null | — |
| status | 可省略 | 字符串 或 null | — |
| type | 可省略 | 字符串 或 null | — |

#### PreviewItem

按输入顺序返回行号、登录名和问题。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| issues | 必填 | 数组〈RowIssue〉 | — |
| row\_number | 必填 | 整数 | — |
| username | 可省略 | 字符串 或 null | — |

#### PreviewResult

返回预览标识、行校验结果及可确认状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| can\_confirm | 可省略 | 布尔，默认 false | — |
| items | 必填 | 数组〈PreviewItem〉 | — |
| preview\_id | 必填 | 字符串，格式 "uuid" | — |
| valid | 必填 | 布尔 | — |

#### Profile

保留会话身份字段并返回本人资料。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| avatar\_file\_id | 可省略 | 字符串 或 null | — |
| contact | 可省略 | 字符串 或 null | — |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| role | 必填 | 字符串 | — |
| write_capabilities | 必填 | 字符串键到布尔值的对象 | 仅 GET/PATCH 本人资料响应，见[能力表](#write-capabilities) |

#### ProfilePatch

仅接受姓名、联系方式与头像引用的局部更新。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| avatar\_file\_id | 可省略 | 字符串 或 null | — |
| contact | 可省略 | 字符串 或 null | — |
| name | 可省略 | 字符串 或 null | — |

#### ProgressChapter

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| accessible | 必填 | 布尔 或 null | — |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| percent | 可省略 | 整数 或 null | — |
| tasks | 可省略 | 数组〈ProgressTask〉 | — |

#### ProgressCourse

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| chapters | 可省略 | 数组〈ProgressChapter〉 | — |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| percent | 必填 | 整数 或 null | — |
| required | 必填 | app\_\_learning\_\_progress\_\_Counts | — |
| requiredPercent | 必填 | 整数 或 null | — |
| state | 必填 | 字符串，枚举 \["completed","learning","not-started"\] | — |
| total | 必填 | app\_\_learning\_\_progress\_\_Counts | — |
| tutor | 必填 | 字符串 或 null | — |
| version | 可省略 | 整数或 null | 报名绑定的课程版本号 |
| versionId | 可省略 | UUID 字符串或 null | 报名绑定的课程版本 ID |

#### ProgressTask

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts | 必填 | 布尔 | — |
| done | 必填 | 布尔 或 null | — |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| requirement | 必填 | 字符串 或 null | — |

#### ProvisionedAccount

描述按原名单顺序开通的培养及业务账号。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| initial\_password | 可省略 | 字符串 或 null | — |
| member\_account\_id | 必填 | 字符串 | — |
| row\_number | 必填 | 整数 | — |
| service\_account\_id | 必填 | 字符串，格式 "uuid" | — |
| username | 必填 | 字符串 | — |

#### PublishRequest

通过预期草稿修改时间和名单版本检测并发变更。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，格式约束 "^\[a-f0-9\]{64}$" | — |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |

### 模型 R

#### ReadError

只读接口返回的简短错误说明。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| detail | 必填 | 字符串 | — |

#### ReadyStatus

依赖就绪时的公开标记。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| status | 必填 | 字符串，固定 "ready" | — |

#### Recipient

表示能从成员目录定位的一个接收者。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |

#### RecipientReceipt

按当前回执保存的接收人及阅读状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| is\_deleted | 必填 | 布尔 | — |
| is\_read | 必填 | 布尔 | — |
| name | 必填 | 字符串 | — |

#### RecipientsUpdate

提交目标名单、涉及学员的预期归属和预期名单版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_assignments | 必填 | 字典〈字符串, 字符串 或 null〉 | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[a-f0-9\]{64}$" | — |
| student\_ids | 必填 | 数组〈字符串〉，最多项数 500 | — |

#### Reference

由资料库维护的业务引用标识。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| kind | 必填 | 字符串，枚举 \["course","certification","notification","badge","avatar"\] | — |
| target\_id | 必填 | 字符串，格式约束 "^\[A-Za-z0-9\_.:-\]{1,128}$" | — |

#### RejectionSnapshot

已记录的驳回原因、操作者和时间。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| at\_ms | 必填 | 整数 | — |
| operator\_id | 必填 | 字符串 | — |
| reason | 必填 | 字符串 | — |

#### ReleasedCourseAudit

同一事务计算人数、完成比例及可核对名单。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| completed | 必填 | 整数 或 null | — |
| completion\_percent | 必填 | 整数 或 null | — |
| expected | 必填 | 整数 | — |
| groups | 必填 | CourseAuditGroups | — |
| learning | 必填 | 整数 或 null | — |

#### ReleasedCourseCount

路线发布版本中的课程统计。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| completed | 必填 | 整数 或 null | — |
| completion\_percent | 必填 | 整数 或 null | — |
| course\_id | 必填 | 字符串 | — |
| expected | 必填 | 整数 | — |
| learning | 必填 | 整数 或 null | — |
| name | 必填 | 字符串 | — |
| route\_id | 必填 | 字符串 | — |
| route\_name | 必填 | 字符串 | — |
| stage | 必填 | 字符串 | — |
| version\_id | 必填 | 字符串，格式 "uuid" 或 null | — |

#### ReleasedCourseStats

院校只影响课程明细，成员总数按路线范围去重。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| courses | 必填 | 数组〈ReleasedCourseCount〉 | — |
| learning | 必填 | 整数 或 null | — |

#### ReleasedRouteCourse

路线快照中的课程名称和发布时绑定的课程版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| course\_version\_id | 可省略 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |

#### ReleasedRouteStage

返回发布快照中的阶段名称和有序课程列表。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| courses | 必填 | 数组〈ReleasedRouteCourse〉 | — |
| name | 必填 | 字符串 | — |

#### ResetResult

一次性返回临时密码和失效时间。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expires\_at | 必填 | 字符串，格式 "date-time" | — |
| temporary\_password | 必填 | 字符串，格式约束 "^\[0-9\]{6}$" | — |

#### ReturnRequest

终审退回的预期阶段、状态及补充要求。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_status | 必填 | 字符串，枚举 \["submitted","minister\_approved","processing","rejected","passed"\] | — |
| reason | 必填 | 字符串，最短 1，最长 1000 | — |
| stage | 必填 | 字符串，固定 "admin\_review" | — |
| supplement\_items | 可省略 | 数组〈SupplementItem〉，最多项数 20 | — |

#### ReviewFailure

未写入的审核项及对应业务错误。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| application\_id | 必填 | 字符串 | — |
| detail | 必填 | 字符串 | — |
| status\_code | 必填 | 整数，枚举 \[404,409\] | — |

#### ReviewItem

一项后台终审决定及读取时的申请状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| application\_id | 必填 | 字符串，最短 1，最长 256 | — |
| decision | 必填 | 字符串，枚举 \["approve","reject"\] | — |
| expected\_status | 必填 | 字符串，枚举 \["submitted","minister\_approved","processing","rejected","passed"\] | — |
| reason | 可省略 | 字符串 或 null | — |
| stage | 必填 | 字符串，固定 "admin\_review" | — |

#### ReviewReceipt

已提交操作的状态及审核人历史快照。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| action | 必填 | 字符串，枚举 \["return","approve","reject"\] | — |
| application\_id | 必填 | 字符串 | — |
| reviewed\_at\_ms | 必填 | 整数 | — |
| reviewer\_id | 必填 | 字符串 | — |
| reviewer\_name | 必填 | 字符串 | — |
| status | 必填 | 字符串，枚举 \["processing","rejected"\] | — |

#### ReviewSnapshot

审核记录所保存的人员和时间快照。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| at\_ms | 必填 | 整数 或 null | — |
| reviewer\_id | 必填 | 字符串 | — |
| reviewer\_name | 必填 | 字符串 | — |

#### RevocationBatch

指定唯一的助教任期和撤任原因。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assistant\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 100 | — |
| reason | 必填 | 字符串，最短 1，最长 2000 | — |

#### RevocationItem

一条任期的撤任结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assistant\_id | 必填 | 字符串 | — |
| result | 必填 | 字符串，枚举 \["revoked","already\_ended","not\_found"\] | — |

#### RosterPage

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈StudentRow〉 | — |
| next\_offset | 必填 | 整数 或 null | — |

#### Route

返回路线摘要、状态、修改时间和课程数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_count | 必填 | 整数 | — |
| description | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| period | 必填 | 字符串 | — |
| route\_id | 必填 | 字符串 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### RouteArchiveFile

归档路线保留的发布中可验证的资料固定版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| content\_version | 必填 | 整数，最小 1 | — |
| file\_id | 必填 | 字符串，格式 "uuid" | — |
| filename | 必填 | 字符串 | — |
| route\_id | 必填 | 字符串 | — |
| route\_name | 必填 | 字符串 | — |
| title | 必填 | 字符串 | — |

#### RouteArchivePage

按可见资料固定版本分页，并报告保留快照的已知缺口。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈RouteArchiveFile〉 | — |
| next\_offset | 必填 | 整数 或 null | — |
| partial | 必填 | 布尔 | — |

#### RouteCourse

返回路线当前配置中的课程及其在阶段内的位置。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串 | — |
| course_version_id | 可省略 | UUID 字符串或 null | 固定版本 ID |
| course_version_number | 可省略 | 整数或 null | 版本号 |
| name | 必填 | 字符串 | — |
| pos | 必填 | 整数 | — |

#### RouteCourseWrite

指定草稿阶段中的课程，先修课程字段仅接受空值。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_id | 必填 | 字符串，最短 1，最长 128 | — |
| course_version_id | 可省略 | UUID 字符串或 null | 只接受该课程已发布的可用版本，未指定时由业务规则决定 |
| prerequisite\_id | 可省略 | null | — |

#### RouteDetail

在路线摘要基础上返回当前配置的阶段与课程。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| course\_count | 必填 | 整数 | — |
| description | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |
| period | 必填 | 字符串 | — |
| route\_id | 必填 | 字符串 | — |
| stages | 必填 | 数组〈RouteStage〉 | — |
| status | 必填 | 字符串 | — |
| updated\_at | 必填 | 字符串，格式 "date-time" | — |

#### RouteDraft

提交路线基础信息及不重复的阶段与课程配置。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 可省略 | 字符串 或 null | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| period | 必填 | 字符串，最短 1，最长 64 | — |
| stages | 可省略 | 数组〈RouteStageWrite〉，最多项数 3 | — |

#### RouteDraftUpdate

提交路线草稿及预期修改时间，用于检测并发更新。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 可省略 | 字符串 或 null | — |
| expected\_updated\_at | 必填 | 字符串，格式 "date-time" | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| period | 必填 | 字符串，最短 1，最长 64 | — |
| stages | 可省略 | 数组〈RouteStageWrite〉，最多项数 3 | — |

#### RouteRelease

返回指定路线的发布快照、发布时间及对应草稿时间。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| published\_at | 必填 | 字符串，格式 "date-time" | — |
| published\_updated\_at | 必填 | 字符串，格式 "date-time" | — |
| route\_id | 必填 | 字符串 | — |
| snapshot | 必填 | RouteSnapshot | — |

#### RouteSnapshot

返回发布时保存的路线名称、说明和阶段配置。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| stages | 必填 | 数组〈ReleasedRouteStage〉 | — |

#### RouteStage

返回路线当前配置中的阶段等级及课程列表。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| courses | 必填 | 数组〈RouteCourse〉 | — |
| level | 必填 | 字符串 | — |
| stage\_id | 必填 | 字符串 | — |

#### RouteStageWrite

提交草稿的阶段标识、等级及有序课程列表。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| courses | 可省略 | 数组〈RouteCourseWrite〉，最多项数 100 | — |
| level | 必填 | 字符串，枚举 \["初阶","中阶","高阶"\] | — |
| stage\_id | 可省略 | 字符串 或 null | — |

#### RowIssue

指出一处问题，字段名由服务端限定。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| code | 必填 | 字符串，枚举 \["invalid\_field","duplicate\_username","duplicate\_student\_number","existing\_username","existing\_student\_number"\] | — |
| field | 必填 | 字符串 | — |

### 模型 S

#### SchoolStudents

一所学校在当前范围内的在训人数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| school | 必填 | 字符串 | — |
| students | 必填 | 整数 | — |

#### ScopeResult

已保存的当前分工及后续写入使用的版本。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| assistant\_id | 必填 | 字符串 | — |
| classroom\_ids | 必填 | 数组〈字符串〉 | — |
| course\_ids | 必填 | 数组〈字符串〉 | — |
| grades | 必填 | 数组〈字符串〉 | — |
| revision | 必填 | 字符串 | — |
| route\_ids | 必填 | 数组〈字符串〉 | — |
| classroom\_names | 可省略 | 映射〈字符串 → 字符串〉 | — |
| course\_names | 可省略 | 映射〈字符串 → 字符串〉 | — |
| course\_routes | 可省略 | 映射〈字符串 → 数组〈字符串〉〉 | — |

#### ScopeUpdate

使用目录上次返回的版本保存完整分工。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| classroom\_ids | 必填 | 数组〈字符串〉，最多项数 100 | — |
| course\_ids | 必填 | 数组〈字符串〉，最多项数 100 | — |
| expected\_revision | 必填 | 字符串，格式约束 "^\[0-9a-f\]{64}$" | — |
| grades | 必填 | 数组〈字符串〉，最多项数 100 | — |
| route\_ids | 必填 | 数组〈字符串〉，最多项数 100 | — |
| camp\_year | 可省略 | 整数，最小 1900，最大 9999 或 null | — |
| kind | 可省略 | 字符串，枚举 association、camp 或 null | — |

#### Seat

已分配座位的教室和座号。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| classroom\_id | 必填 | 字符串 | — |
| classroom\_name | 必填 | 字符串 | — |
| seat\_id | 必填 | 字符串 | — |
| seat\_no | 必填 | 字符串 | — |

#### SeatResult

成员座位或未排座状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| seat\_assignment | 必填 | Seat 或 null | — |

#### Send

发送即时消息，或附带截止时间的助教任务。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| audience | 必填 | Audience | — |
| content | 必填 | 字符串，最短 1，最长 10000 | — |
| deadline\_at | 可省略 | 整数 或 null | — |
| idempotency\_key | 必填 | 字符串，最短 1，最长 128 | — |
| kind | 必填 | 字符串，枚举 \["notification","ta\_message","ta\_task"\] | — |
| title | 必填 | 字符串，最短 1，最长 120 | — |

#### SendResult

返回发送时的消息和受众快照。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| notification | 必填 | Notification | — |
| unreachable\_account\_ids | 必填 | 数组〈字符串〉 | — |

#### SetActive

启用或停用已保存的座位。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cell\_id | 必填 | 字符串，最短 1，最长 256，格式约束 "^\[^\\\\x00\]+$" | — |
| is\_active | 必填 | 布尔 | — |
| operation | 必填 | 字符串，固定 "set\_seat\_active" | — |

#### Statistics

未筛选的在任人员统计。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| association | 必填 | 整数 或 null | — |
| camp | 必填 | 整数 或 null | — |
| schools | 必填 | 数组〈字符串〉 | — |
| total | 必填 | 整数 | — |

#### Student

返回分发候选学员、培养端绑定状态及当前路线归属。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串 | — |
| school | 可省略 | 字符串或 null | 院校 |
| grade | 可省略 | 字符串或 null | 年级 |
| department | 可省略 | 字符串或 null | 正式部门或最近一期训练营 |
| identities | 可省略 | 字符串数组 | 当前身份和训练营组长标识 |
| camp_departments | 可省略 | 字符串数组 | 全部参营年份对应的部门 |
| linked | 必填 | 布尔 | — |
| name | 必填 | 字符串 | — |
| route\_id | 必填 | 字符串 或 null | — |
| route\_name | 必填 | 字符串 或 null | — |
| student\_id | 必填 | 字符串 | — |

#### StudentDetail

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串 | — |
| avatarUrl | 必填 | 字符串 或 null | — |
| badges | 必填 | 数组〈app\_\_learning\_\_progress\_\_Badge〉 | — |
| courses | 必填 | 数组〈ProgressCourse〉 | — |
| currentCourse | 可省略 | 字符串 或 null | — |
| currentCourseId | 可省略 | 字符串 或 null | — |
| department | 必填 | 字符串 或 null | — |
| identities | 可省略 | 字符串数组 | 当前身份和训练营组长标识 |
| camp_departments | 可省略 | 字符串数组 | 全部参营年份对应的部门 |
| engineerLevel | 必填 | 字符串 或 null | — |
| events | 必填 | 数组〈Event〉 | — |
| grade | 必填 | 字符串 或 null | — |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| percent | 可省略 | 整数 或 null | — |
| route | 必填 | 字符串 或 null | — |
| routeId | 必填 | 字符串 或 null | — |
| routePublished | 必填 | 布尔 或 null | — |
| school | 必填 | 字符串 或 null | — |
| stage | 可省略 | 字符串 或 null | — |
| training | 必填 | 字符串 或 null | — |
| tutor | 可省略 | 字符串 或 null | — |

#### StudentRow

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account | 必填 | 字符串 | — |
| avatarUrl | 必填 | 字符串 或 null | — |
| currentCourse | 可省略 | 字符串 或 null | — |
| currentCourseId | 可省略 | 字符串 或 null | — |
| department | 必填 | 字符串 或 null | — |
| identities | 可省略 | 字符串数组 | 当前身份和训练营组长标识 |
| camp_departments | 可省略 | 字符串数组 | 全部参营年份对应的部门 |
| engineerLevel | 必填 | 字符串 或 null | — |
| grade | 必填 | 字符串 或 null | — |
| id | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| percent | 可省略 | 整数 或 null | — |
| route | 必填 | 字符串 或 null | — |
| routeId | 必填 | 字符串 或 null | — |
| routePublished | 必填 | 布尔 或 null | — |
| school | 必填 | 字符串 或 null | — |
| stage | 可省略 | 字符串 或 null | — |
| training | 必填 | 字符串 或 null | — |
| tutor | 可省略 | 字符串 或 null | — |

#### StudentSearch

返回与本次筛选条件匹配的分发候选学员。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| students | 必填 | 数组〈Student〉 | — |
| next_offset | 可省略 | 整数或 null | 下一页偏移量，null 表示结束 |

#### SupplementItem

一项认证材料及其补充要求。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 必填 | 字符串，最短 1，最长 1000 | — |
| field | 必填 | 字符串，最短 1，最长 120 | — |

### 模型 T

#### Task

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts\_toward\_progress | 必填 | 布尔 | — |
| description | 必填 | 字符串 或 null | — |
| estimated\_minutes | 必填 | 整数 | — |
| name | 必填 | 字符串 | — |
| no | 必填 | 字符串 | — |
| requirement | 必填 | 字符串 或 null | — |
| revision | 必填 | 字符串 | — |
| task\_id | 必填 | 字符串 | — |

#### TaskCreate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts\_toward\_progress | 必填 | 布尔 | — |
| description | 可省略 | 字符串，默认 ""，最长 2000 | — |
| estimated_minutes | 必填 | 1–1440 的整数或 null | 不接受小数和数值字符串 |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| requirement | 可省略 | 字符串，默认 "required"，枚举 \["required","optional"\] | — |
| task\_id | 必填 | 字符串，格式 "uuid" | — |

#### TaskDelete

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| expected\_revision | 必填 | 字符串，最短 1，最长 32 | — |

#### TaskUpdate

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| counts\_toward\_progress | 必填 | 布尔 | — |
| description | 可省略 | 字符串，默认 ""，最长 2000 | — |
| estimated_minutes | 必填 | 1–1440 的整数或 null | 不接受小数和数值字符串 |
| expected\_revision | 必填 | 字符串，最短 1，最长 32 | — |
| name | 必填 | 字符串，最短 1，最长 120 | — |
| requirement | 可省略 | 字符串，枚举 \["required","optional"\] | 省略时保留原值，包括旧任务的空值。 |

#### TrainingBatch

按请求顺序返回每个成员的结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈TrainingResult〉 | — |

#### TrainingChange

提交一批成员的目标培训状态。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 100 | — |
| target\_status | 必填 | 字符串，枚举 \["active","withdrawn"\] | — |

#### TrainingResult

单个成员调整结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串 | — |
| result | 必填 | 字符串，枚举 \["updated","unchanged","not\_found","not\_student"\] | — |
| training\_status | 可省略 | 字符串 或 null | — |

#### TutorOptions

新增分配弹窗使用的年级、已发布课程与训练营教室选项。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| courses | 必填 | 映射〈字符串 → 字符串〉 | — |
| grades | 必填 | 数组〈字符串〉 | — |
| rooms | 必填 | 映射〈字符串 → 映射〈字符串 → 字符串〉〉 | — |

### 模型 U

#### UpdateFolder

省略字段保留原值，显式空父节点表示移至根目录。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| archived | 可省略 | 布尔 或 null | — |
| expected\_version | 必填 | 整数，最小 1，最大 9223372036854776000 | — |
| name | 可省略 | 字符串 或 null | — |
| parent\_id | 可省略 | 字符串 或 null | — |

### 模型 W

#### WorkbookSheets

工作簿支持导入的工作表名称。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| sheets | 必填 | 数组〈字符串〉 | — |

### 模型 app（同名类型按模块区分）

#### app\_\_admin\_accounts\_\_appointments\_\_AppointmentResult

按提交顺序返回新建账号及其成员绑定。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈AdminAccountDetail〉 | — |

#### app\_\_admin\_accounts\_\_appointments\_\_RevocationResult

描述后台账号撤任后的状态及本次操作结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| admin\_account\_id | 必填 | 字符串，格式 "uuid" | — |
| result | 必填 | 字符串，枚举 \["revoked","unchanged"\] | — |
| status | 可省略 | 字符串，默认 "disabled"，固定 "disabled" | — |

#### app\_\_badges\_\_schemas\_\_Badge

存量定义默认启用、版本 0，首次修改后递增。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| badge\_id | 必填 | 字符串 | — |
| icon\_content\_version | 可省略 | 整数 或 null | — |
| icon\_file\_id | 可省略 | 字符串 或 null | — |
| image\_url | 必填 | 字符串 | — |
| intro | 必填 | 字符串 | — |
| name | 必填 | 字符串 | — |
| status | 必填 | 字符串，枚举 \["active","disabled"\] | — |
| type | 必填 | 字符串，枚举 \["activity","project","study"\] | — |
| version | 必填 | 整数 | — |

#### app\_\_learning\_\_progress\_\_Badge

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| description | 必填 | 字符串 或 null | — |
| earnedAt | 必填 | 字符串 或 null | — |
| id | 必填 | 字符串 | — |
| imageUrl | 必填 | 字符串 或 null | — |
| name | 必填 | 字符串 | — |

#### app\_\_learning\_\_progress\_\_Counts

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| count | 必填 | 整数 | — |
| done | 必填 | 整数 | — |

#### app\_\_learning\_\_route\_match\_\_Preview

试算结果，顺序与输入样本一致。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈MatchResult〉 | — |

#### app\_\_learning\_\_route\_match\_\_PreviewRequest

指定学员样本与候选规则。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| candidates | 必填 | 数组〈MatchCandidate〉，至少项数 1，最多项数 30 | — |
| student\_ids | 必填 | 数组〈字符串〉，至少项数 1，最多项数 500 | — |

#### app\_\_members\_\_account\_imports\_\_PreviewRequest

接收调用端已解析的名单行。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| rows | 必填 | 数组〈未限定〉，至少项数 1，最多项数 100 | — |
| affiliation | 可省略 | association 或 camp，默认 association | 整批归属 |
| camp_year | 可省略 | 1000–9999 的整数或 null | camp 必填已存在的年份，association 不得传非空值 |

#### app\_\_notifications\_\_schemas\_\_Preview

返回去重受众、不可达成员和受众总数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| recipient\_count | 必填 | 整数 | — |
| recipients | 必填 | 数组〈Recipient〉 | — |
| unreachable\_account\_ids | 必填 | 数组〈字符串〉 | — |

#### app\_\_seating\_\_schemas\_\_Preview

布局导入预览，含有效时生成的确认标识。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| cells | 必填 | 数组〈CellDraft〉 | — |
| errors | 必填 | 数组〈ImportIssue〉 | — |
| preview\_id | 必填 | 字符串 或 null | — |
| seat\_count | 必填 | 整数 | — |

#### app\_\_teaching\_assistants\_\_schemas\_\_AppointmentResult

返回已生效任期及此次提交的处理结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| account\_id | 必填 | 字符串，最短 1，最长 256 | — |
| assistant\_id | 必填 | 字符串 | — |
| assistant\_type | 必填 | 字符串，枚举 \["association","camp"\] | — |
| camp\_year | 可省略 | 整数 或 null | — |
| result | 必填 | 字符串，枚举 \["appointed","unchanged"\] | — |
| started\_at | 必填 | 字符串，格式 "date-time" | — |

#### app\_\_teaching\_assistants\_\_schemas\_\_Counts

应用成员、课程和搜索筛选后的任期数。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| active | 必填 | 整数 | — |
| ended | 必填 | 整数 | — |

#### app\_\_teaching\_assistants\_\_schemas\_\_RevocationResult

按请求顺序返回的撤任结果。

| 字段 | 存在性 | 类型及约束 | 说明 |
| --- | --- | --- | --- |
| items | 必填 | 数组〈RevocationItem〉 | — |

### 发布课程人数与名单核对

点击「核对人数与名单」后，按卡片的路线、课程、发布版本及当前院校查询。完成比例为已学完除以应学，分母为零时返回 null。
响应包含 expected、learning、completed、completion_percent 和 groups。组成员含 account_id、name、username 和 percent。

- expected 包含当前在训且路线匹配的应学账号。learning 和 completed 分别列出在学和已学完的账号。
- not_started 包含无报名或有可核对进度且未开始的账号。unknown 包含只有其他版本报名、缺少有效任务或发布版本资料缺失的账号。
- history 仅列出状态为退出培训或退出训练、仍关联该路线且有匹配发布版本报名的账号。这组人员不计入应学和完成比例。
- 空数组表示没有人员，null 表示该组资料不可用。发布版本资料缺失时仍可读应学名单。

Chromium、FastAPI 和临时 PostgreSQL 联调中，C 语言应学 4 人、在学 1 人、已学完 3 人，完成率为 75%。退出历史 1 人单列。


## 第 48 项第三轮和第四轮
仅 shared 管理端开启。管理员身份变更使用 ADMIN_ROLE_CHANGE_ENABLED 和 ADMIN_ROLE_CHANGE_DATABASE_URL。管理员密码操作使用 ADMIN_PASSWORD_RESET_ENABLED 和 ADMIN_PASSWORD_RESET_DATABASE_URL。均须可信 Origin，默认关闭。原 PASSWORD_RESET_ENABLED 仅控制成员重置。
- PATCH /api/auth/admin-accounts/{id}/role 由超级管理员提交 expected_role_version、expected_role、role。成功返回 role、role_version，版本冲突 409，禁止自改和修改待改密账号。
- POST /api/auth/admin-accounts/{id}/password-reset 提交 expected_role_version。只允许超级管理员为其他在任普通管理员签发。版本来自详情，不复用旧版本。
- 临时密码仅展示一次，有效 24 小时，累计输错 5 次失效。首次登录不签发业务会话，10 分钟内使用 change_token 和 new_password 调用 POST /api/auth/password-change，完成后重新登录。
- POST /api/auth/me/password 仅针对登录者，以 current_password 和 new_password 校验本人改密，新密码长度 12 至 128。成功返回 204，原会话失效。现有个人设置没有改密表单。


## 第 48 项第五轮 · 独立后台账号

仅 shared 模式支持，两种在任管理员均可操作。须管理会话和可信 Origin。使用 ADMIN_ACCOUNT_CREATE_ENABLED、ADMIN_ACCOUNT_CREATE_DATABASE_URL 和 ADMIN_ACCOUNT_STATUS_ENABLED、ADMIN_ACCOUNT_STATUS_DATABASE_URL 两套默认关闭的权限。
- POST /api/auth/admin-accounts 仅接受 name、account，去除首尾空格，1–128 个可打印字符。登录名按现有数据库唯一约束比较，含停用账号。201 返回 admin_account_id、role、role_version、temporary_password 和 expires_at。首次登录凭据只展示一次，不记录响应正文，按原临时密码流程改密。不得提交学员 ID、角色或指定密码。
- PATCH /api/auth/admin-accounts/{id}/status 接受 status（active 或 disabled）和 expected_role_version（取自详情）。200 仅返回 status 和 role_version。禁止本人和超级管理员目标。启用不改变原密码、到期时间和尝试次数。
- 401 登录无效，403 权限或来源受限，404 目标缺失，409 重复账号、状态或版本冲突，422 输入错误，503 写入未开启或事务不可用。旧任免接口仍限 local 模式。

## 第 52 项候选增量 · 后台任务

仅共享认证，默认关闭。沿用会话 Cookie、角色版本和原业务权限；写操作必须携带可信 Origin。仅原操作者且同一有效会话可见。前缀 /api/auth/tasks。TaskView 返回 task_id、kind、status、attempts、successes、failures、reason。提交返回 202 只表示受理，轮询至终态，再读取结果。

| 方法与路径 | 请求 | 成功 |
|---|---|---|
| POST /certificate-export | 原 ExportRequest，另传 Idempotency-Key | 202 TaskView |
| POST /notification | message 为原 Send，confirmed 为预览确认的账号数组 | 202 TaskView |
| GET /{task_id} | UUID | 200 TaskView |
| GET /{task_id}/result | 已完成 | 200 summary 和 receipt |
| GET /{task_id}/download | 成功且未过期的导出 | 200 ZIP |
| POST /{task_id}/retry | 可重试失败且无业务结果 | 202 TaskView |
| POST /{task_id}/cancel | 未领取 | 200 TaskView |

401 会话无效，403 业务权限或来源不符，404 不可见，409 幂等或状态冲突，422 参数无效，503 不可用。导出保留原 413 限制。原同步调用不变。
