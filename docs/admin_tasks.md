# 第 52 项 · 隔离运维模板

仅供获准的候选独立环境，不注册服务，不改启动项。模板名是操作标签。不得使用原服务目录、端口、原库或真实成员数据。启用前先核对运行用户、目录、网络与数据库连接上限。以下命令均从后端根目录启动，使用候选锁定解释器与 PYTHONPATH=.，敏感配置由运行环境单独注入，命令行不写口令。

| 标签 | 前台命令 | 退出 |
|---|---|---|
| zg-admin-redis-queue | redis-server "$QUEUE_CONF" | 仅通过本次监管器给对应子进程发送 TERM，等待 AOF 落盘 |
| zg-admin-redis-cache | redis-server "$CACHE_CONF" | 缓存停止后回源 |
| zg-admin-worker-notification | python -m scripts.admin_tasks worker --queue notification | 停接单后 TERM，等待本次处理结束 |
| zg-admin-worker-export | python -m scripts.admin_tasks worker --queue export | 同上 |
| zg-admin-worker-maintenance | python -m scripts.admin_tasks worker --queue maintenance | 同上 |
| zg-admin-task-recovery | python -m scripts.admin_tasks loop | 最后停止投递、恢复与清理 |

只在临时网络命名空间使用以下两套参数，分设私有数据目录与 ACL 文件，目录权限 0700，ACL 文件 0600。端口是隔离示例，不可用时重新分配。禁用匿名 default 用户。队列和缓存各有独立凭据，不复用数据库角色。运行时用受控方式生成密钥，严禁写入本仓、报告和日志。ACL 必须经目标实例实测收敛，应用账号不开放配置管理、服务退出、清库、模块加载、密钥管理或全实例读写。

~~~text
# zg-admin-redis-queue
bind 127.0.0.1
protected-mode yes
daemonize no
port 58203
appendonly yes
appendfsync everysec
maxmemory-policy noeviction
save ""
# 单独指定 dir、aclfile 和 maxmemory，预留持久化与复制内存

# zg-admin-redis-cache（单独文件）
bind 127.0.0.1
protected-mode yes
daemonize no
port 58204
appendonly no
maxmemory-policy allkeys-lru
save ""
# 单独指定 dir、aclfile 和 maxmemory
~~~

队列 ACL 账号 admin_queue 限 rq:* 键和频道，需 RQ 数据结构、事务、脚本和心跳等经验证的操作。缓存 admin_cache 仅 admin:schools:* 的 GET、SET、PING。测试实例的临时权限不能直接用于上线。任务专属数据库连接 ADMIN_TASK_DATABASE_URL 使用 psycopg 支持的 DSN。共享会话、学习只读库、通知写库使用已有配置，严禁将任务角色提升为原业务写入角色。API 与 Worker 使用各自最小授权，Worker 还需按职责配置业务访问权限。证书产物目录 ADMIN_TASK_ARTIFACT_DIR 必须是单独私有目录。学校试点另需显式、逐环境唯一的 ADMIN_SCHOOL_CACHE_NAMESPACE。

## 启停和验证

1. 所有新增开关初始关闭，检查原同步入口。仅在获准的独立环境完成迁移与角色核验后，先启动队列、缓存，确认端口、策略和权限隔离。开启队列与任务开关，再启动对应 Worker 及投递进程。检查进程心跳后才允许接单，保持业务原授权。
2. 用以下命令分开查询或执行维护，前台模式按需调用，禁止后台无限重复启动。status 只汇总状态、不列任务正文。dispatch 只投递一批到期任务。recover 仅恢复超时并且未持锁的任务，cleanup 仅处理到期已登记产物。

~~~sh
python -m scripts.admin_tasks status
python -m scripts.admin_tasks dispatch
python -m scripts.admin_tasks recover
python -m scripts.admin_tasks cleanup
~~~

3. 观察每个队列长度、Worker 最后心跳、各状态计数与最老秒数。积压持续增长、无心跳、权限错误或 review 增加，先停止新接单。核对 outbox 的 due、generation、delivered 和 last_error。仅对确认失败且可重试的任务允许重试。不能通过清空 Redis、删表或重复发消息消除积压。
4. 通知结果未知时以共享业务请求、摘要、消息、元数据及逐人回执核对；导出只认已登记且摘要相同的文件。review 留给人工核验，不重发。业务效果已发生不允许取消。保留历史与原资料。
5. 先关接单，核对完成、失败、积压、在途和待复核数，再停异步业务与缓存。确认在途已收尾后关闭恢复、清理，依次停止投递进程、Worker、队列和缓存。仅向持有的本轮子进程句柄发信号。全关后复验同步流程；如有未结任务保留原任务库，不执行删表回退。

## 容量边界

按每个进程内不同 DSN 计算池数。池预算为 API 进程数 × 独立连接池数 ×（池大小 + 溢出），另加任务直连、Worker 业务池与任务库、恢复和运维预留。任务直连不是共享池，必须计入峰值，同时通过独立角色连接限额或入口并发上限控制。在目标环境重新核定所有角色，不能直接照搬隔离环境进程数。Redis 按实例分别计算每进程连接池，加上消费者阻塞连接、发布订阅及监控。
