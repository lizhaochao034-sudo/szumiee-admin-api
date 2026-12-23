// 根据环境变量切换到已有正式构建，测试代理保持隔离。
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const port = process.env['PLAYWRIGHT_PORT'] ?? '14880';
const url = 'http://127.0.0.1:' + port;

if (!/^\d{1,5}$/u.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('测试端口无效');

export default defineConfig({
    ...base,
    webServer: {
        command: 'node scripts/check-preview.mjs && npm run preview -- --port ' + port,
        url,
        reuseExistingServer: false,
        env: { ADMIN_API_PROXY_TARGET: 'http://127.0.0.1:1' },
    },
    use: { ...base.use, baseURL: url },
});
