# 部门、训练营与助教任期验收 · 2026-12-08

[组件导出](../../src/features/organizations/index.ts) · [Chromium 实联场景](../../tests/e2e/batch4-organizations.spec.ts)

## 交付与证据

管理 Web 在 /people/departments、/people/tutors 使用仓内会话身份。普通管理员阅读，超级管理员显示写入控件。训练营用 camp_year，下钻组织使用 API 返回的 organization_id。前端请求遵循同源 Cookie、禁止缓存及失败回读。

复验在 WSL Ubuntu 运行。五个 API 场景各自通过 run_isolated 启动独占 Unix socket 的临时 PostgreSQL 18，执行真实路由、事务和数据库断言。浏览器用 Vite 4205、Chromium、随机回环 Uvicorn 端口，将业务请求转发到上述正式路由。身份和成员选择候选由夹具提供，写请求转发时使用测试 Origin。首次部门测试选择已有外部职务的成员，实际返回 409。修正成功场景候选后复跑三条，全部通过（47.6 秒）。本轮无共享业务库读写、提交或部署。

| 操作 | 验证证据和结果 | 现场依赖或未验范围 |
|---|---|---|
| #73 组织与营年度目录 | 浏览器读取 2026 年训练营与部门目录。organizations_postgres 验证缺期次来源与年份去重 | 成员档案须有部门归属和 camp_periods 整数数组 |
| #74 组织名单 | 浏览器打开含斜杠部门标识与年度营详情，读取真实职务、小组及总人数。API 场景验证院校过滤、分页及 404 | 教室归属与完整组员清单未在该响应提供，教室座位或所在学校不能代替归属 |
| #76 批量调部门 | 浏览器确认职务变更并回读成员行。API 场景覆盖加入、删除、晋职、过期版本、整批回滚和历史任期 | 目标组织版本、超管、ADMIN_MEMBER_WRITE_ENABLED、专用写 DSN、授权及同步触发器 |
| #77 调整营组长 | 浏览器设置 a 后读回，撤销后读回尚未任命。API 场景验证错误候选、过期版本、缺迁移 | admin_camp_groups.sql、同年度小组名单和版本，真实组员资格由服务端校验 |
| #62 助教目录及任期 | 浏览器切换在任和历任，撤任后读取历史成员。teaching_assistants_postgres 验证正式目录 | title、起止时间和 active_course_ids 可读。assistant_type 和 camp_year 不在列表，分类人数和年度筛选待扩展 |
| #79 任命 | 浏览器提交协会任命并读取 unchanged。assistant_appointments_postgres 验证两类新任命、重复、资格冲突及再次任命 | admin_assistant_appointments.sql，协会需实际部门归属，训练营需同年度参营资格 |
| #80 整组保存分工 | 浏览器修改路线范围，刷新展开任期，核对清空的路线与仍在的教室。assistant_scopes_postgres 验证四数组、无效目标、冲突及历史 | admin_assistant_scopes.sql、真实资源 ID 与 revision。培养端助教可见范围另依赖正式关联 |
| #78 撤任 | 浏览器勾选在任、填写原因、读取 revoked 并进入历任页。assistant_revocations_postgres 验证混合批次、重复撤任和历史 | admin_assistant_revocations.sql、成员写连接。培养端学习记录回读待跨端验收 |
| #27、28 选人和档案辅助入口 | 已接入成员搜索和档案详情。上述浏览器回归控制候选，未验证目标库这两项 | 真实授权成员目录和档案读取，现场核对登录身份及资料 |

## 复验入口

在 Web 仓使用 Linux Node 24、已安装的 Playwright Chromium，在相邻 API 仓保留 .venv 和 PostgreSQL 18 工具链。

~~~sh
PLAYWRIGHT_PORT=4205 npm run test:e2e -- tests/e2e/batch4-organizations.spec.ts --workers=1 --timeout=60000 --reporter=list --output=/tmp/batch4-organizations-rerun
~~~

独立 API 入口为相邻仓 tests/ 下的 organizations_postgres.py、teaching_assistants_postgres.py、assistant_appointments_postgres.py、assistant_scopes_postgres.py、assistant_revocations_postgres.py，逐个由该仓 .venv/bin/python 执行，五组均以状态 0 退出。模块和专有测试 oxlint 已通过。目标部署 Cookie、反代 Origin、真实账号及整站视觉验收留待现场。
