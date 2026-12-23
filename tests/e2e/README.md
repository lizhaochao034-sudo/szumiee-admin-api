# 学习工作区回归测试

使用 Node.js 24。在仓库根目录运行：

```sh
npm ci
npx playwright install chromium
npm run test:e2e
```

Playwright 会在 `127.0.0.1:4178` 启停独立的 Vite 服务。端口占用时可通过 `PLAYWRIGHT_PORT` 环境变量指定其他端口。测试拦截所有浏览器 API 请求，无需登录、后端或数据库。

Linux 缺少浏览器系统依赖时，运行 `npx playwright install --with-deps chromium`。测试结果可用 `npx playwright show-report` 查看，失败用例的 trace 包含请求与操作记录。
