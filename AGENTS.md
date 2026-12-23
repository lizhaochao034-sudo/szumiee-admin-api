# 综合管理后台前端编码规范

## 字段与接口

完善管理后台前端、替换模拟请求或修改接口联调时，必须先查阅[综合管理后台 API 接口文档 0.6](../admin-backend/API_REFERENCE.md)，逐项对齐文档的 HTTP 方法、路径、认证和角色、请求字段及空值语义、响应结构、错误处理、业务状态和写入后的回读规则。页面请求封装、TypeScript 类型、模拟响应和测试使用同一契约。

发现文档与后端实际行为不一致，或需求超出现有接口范围时，先记录接口编号、差异与证据，明确契约后同步更新文档、后端实现和相关测试，再按确认后的契约接入。

调整学习管理的数据结构时，查阅[学习模块字段映射与接口约定](./docs/learning/字段映射与接口约定.md)，并同步更新接口约定。

会话写入入口依据 [管理员写入能力](../admin-backend/API_REFERENCE.md#write-capabilities) 和 `GET /api/auth/learning/capabilities`。字段缺失按不可用处理。方法、字段和必填性以[同版 OpenAPI 快照](../admin-backend/tests/openapi_baseline.json)核对。

## 目录分级与模块依赖

- `src/app/` 负责路由和菜单装配。`src/admin-pages/` 协调路由级状态和多个业务模块，`src/layouts/` 负责公共壳层与导航。业务模块不反向依赖页面和壳层。
- `src/features/<业务>/` 归置同域展示、状态、类型及请求。跨模块复用通过明确的公开函数、类型或组件。`learning-data/` 提供共享学习数据读写接口。`shared/` 放置跨域无业务语义的共用项，不依赖 `features/`。
- 现有跨模块依赖先沿用。例如 `learning-routes/RouteArrangement.tsx` 使用 `course-library/SharedCourseAssignments.tsx`。变更该流程时先用页面测试覆盖复用行为，再确认接口归属。新增、移动或重命名主要模块时更新 [README 目录树](README.md#代码组织与验收)。

## JavaScript 与 TypeScript 样式

- 新文件用中文 `//` 文件头说明职责。导出业务函数、主要页面入口和自定义 Hook 用逐行 `//` 说明职责与约束，按需写 `// @param`、`// @returns`、`// @throws`。维护既有文件时同步更新相关中文注释。
- 新文件使用 4 空格缩进、单引号、语句末尾分号、每行最多 120 字符。文件末尾恰有一个换行（prettier 统一）。函数和处理步骤之间用空行区分。修改模板字符串时确认其运行时内容。
- 新业务函数默认小驼峰，按动词加对象命名。布尔量用 `is` 或 `has` 前缀。优先用 `const`，重新赋值时用 `let`。具名数据字段使用 `record['userId']`，框架回调、协议字段与对象方法沿用各自接口。
- 执行 [源码规范审计](README.md#源码规范审计)。脚本检查物理行宽和末尾换行。缩进、分号、属性语义和注释由评审确认。`tests/live/` 下的 Python 脚本使用 4 空格缩进、中文文件头和公开函数中文 docstring。
