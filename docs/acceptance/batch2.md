# 第二批 · 个人设置、成员及管理员验收

2026-12-08。管理 Web 的三个入口为 /settings、/people/members 和 /people/admins。个人设置命名导出 PersonalSettingsPage。成员目录接受 member_id 打开档案。未提交或部署，未读写共享业务数据。

## 执行结果

Chromium 使用 4202 端口。batch2-live.spec.ts 自建临时 PostgreSQL 18 集群、随机回环端口的 Uvicorn 服务，转发实际请求与响应。测试通过真实登录取得会话。密码浏览器回归使用原有模拟接口。

| 操作 | 实际证据 | 目标环境依赖和待验范围 |
|---|---|---|
| #03／64 本人资料 | 真实浏览器改名，保存，手动刷新后再次读取新姓名。admin_profile_postgres.py 验证局部保存、清空联系方式和账号隔离。 | 需要认证迁移 0003、可信来源。头像需本人可读的头像用途文件 ID。真实 PNG 头像已在下文补验，资料保存失败留稿待验。提醒偏好无正式接口。 |
| #27／28 成员名单与档案 | 浏览器在真实库读取成员行，通过同一业务 ID 打开编辑档案。现有详情重置弹窗另有浏览器回归。 | 共享库读授权。院校跨页已用 21 个命中样本验收。多条件叠加另行核对。协会范围／年级组合缺精确过滤，页面提示范围。 |
| #65 档案保存 | 浏览器将成员院校从甲校改为乙校，回读档案和列表确认。member_mutations_postgres.py 额外覆盖版本冲突。 | 超管身份、成员写开关、专用连接及可信来源。并发时需重新读取 revision。 |
| #66 批量培训状态 | 真实浏览器选择成员并提交，逐项核对服务端 updated 或 unchanged。隔离 API 场景验证 not_student、not_found、重复提交。 | 依赖有效学员任期。补测已直接断言重试 HTTP 请求只包含失败账号。 |
| #29／30 后台账号目录 | 真实浏览器读取新任命账号、撤任后读取 disabled。隔离任免脚本读取后台账号详情。 | 超管会话和相应认证源。列表缺头像字段，不能填写样例头像。 |
| #83／84 任命及撤任 | 浏览器从成员行任命，管理员列表撤任，刷新显示 disabled。admin_appointments_postgres.py 验证身份限制、冲突、旧会话撤销和最后一位超管保护。 | 目标需 local 认证、迁移 0004、任免写角色和专用连接。shared 模式任免待后端。 |
| #87 开户预览 | UI 支持粘贴表格和 TSV，按字符串保留前导零，改表即废弃旧预览。member_account_imports_postgres.py 验证逐行错误、重复、无开关时只预览。 | 需 shared 模式超管、成员与登录库只读权限。共享认证浏览器预览和确认已通过。 |
| #89 开户确认 | member_account_term_postgres.py 本轮通过，验证开户事务、幂等重放、初始密码、末步回滚及培养端真实登录。 | 需要共享开户迁移、任期触发器、唯一约束、写授权和有效预览。管理端浏览器已真实开户 22 行，培养端登录在上述独占 API 场景验证。 |
| #91／92／93 重置与首次改密 | password-reset.spec.ts 原有 3 个浏览器模拟场景通过。password_reset_postgres.py 本轮通过真实隔离库 P01 回归。 | 依赖明确成员登录绑定及对应端凭据表。现场需验证普通管理员、超管、本人、未绑定账号及临时凭据过期。 |

## 复验

在 Web 仓使用 WSL Node 24 执行：

    PLAYWRIGHT_PORT=4202 ./node_modules/.bin/playwright test batch2-live password-reset --workers=1 --reporter=list --output=/tmp/batch2-final-results

本轮 4 passed (28.9s)，其中真实 HTTP 与隔离数据库的浏览器流程 1 个（18.6s）。API 仓使用自身 .venv/bin/python 执行上表六份 PostgreSQL 场景脚本，均以退出码 0 完成。临时端口、测试身份和数据全部由 fixture 建立。批次验收不涵盖生产部署、反代及目标授权。

## 补充真实浏览器验收（2026-12-08）

- 共享认证场景 tests/e2e/batch2-shared.spec.ts 通过（21.6 秒）。两行重复名单使确认按钮禁用。修正为 22 行后预览通过、开户成功。按院校过滤取得 21 人，第一页 20 人，第二页 1 人，页面保持相同院校。
- P01 使用已开户成员的详情重置培养端密码，浏览器确认六位口令仅展示一次。普通后台管理员的密码另经 #92 重置，然后经登录页首次改密 #93，使用新密码登录并核对菜单显示本人身份。
- 头像通过真实资料上传接口创建 PNG，个人设置使用上传结果的文件 ID 保存。刷新后核对 ID 和图像 naturalWidth > 0，确认浏览器成功解码。
- 本地认证场景 tests/e2e/batch2-live.spec.ts 通过（22.6 秒）。有有效学员任期和无有效任期的两人产生混合回执。点击“仅重试失败项”后，HTTP 请求中的 account_ids 仅有无任期成员。
- 两个场景各自创建独占 PostgreSQL、真实 Uvicorn 服务。使用 PLAYWRIGHT_PORT=4202，分别执行 playwright test batch2-live 或 playwright test batch2-shared --reporter=list。共享业务库及目标部署未参与。

## 成员表逐列核对

原型后置脚本第 2427 行确定表头顺序。成员／账号取 #27 的 name 与 username，院校、年级、部门、身份、培训状态分别取 school、grade、department、roles、training_status。协会状态在 MemberSummary 中缺少对应字段，原位显示“待接入”。字段已提供但当前记录为空时显示“暂无记录”。

batch2-live.spec.ts 在真实 Chromium、管理 API 与独占 PostgreSQL 下逐列验证表头、测试成员的姓名和账号、院校、年级、部门、学员身份、协会状态提示及培训状态。本次结果为 1 passed（15.6 秒）。
