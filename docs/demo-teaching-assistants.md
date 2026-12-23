# V1.0.4 隔离助教样例接口

综合样例启动器调用 `mount_demo_teaching_assistants(app, store_path)` 并传入独立 SQLite 路径。父目录需已存在。函数初始化数据并挂载以下路由，路径前缀为 `/api/auth/demo-teaching-assistants`。普通管理员可读，写入要求超级管理员会话和可信 Origin。

| 方法和路径 | 用途 | 成功响应 |
| --- | --- | --- |
| GET /options | 读取样例成员、年级、已发布课程及按营期分组的教室 | 200，包含 members、grades、courses、rooms |
| GET /directory | 读取任期和当前分配 | 200，items 中包含 term_id、ended、assignments 及成员信息 |
| POST /appointments | 提交 member_ids 数组，最多 100 人 | 200，逐人返回 appointed、already_active 或 ineligible |
| POST /assignments | 创建分配，提交 kind、period、target、owner_id | 200，返回分配 id、label 和 revision |
| PUT /assignments/{id} | 修改组合或转派，另提交当前 expected_revision | 200，返回新 revision |
| POST /terms/{id}/revoke | 结束任期并解除当前分配 | 204 |

协会分配以负责年级和正式已发布课程唯一，负责人须有当前部门。训练营分配以营期年份和该期教室唯一，负责人须属于该营期。两类分配均使用正整数 owner_id 指向在任任期。组合已被占用或修订已变化时返回 409，资格和字段校验失败返回 422。界面保存后重新读取目录。未挂载时探测返回 404，界面使用正式目录。

本地回归命令为 `PYTHONPATH=. .venv/bin/python tests/demo_teaching_assistants_check.py`。
