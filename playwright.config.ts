/** 启动独立的本地开发服务器，在 Chromium 中运行端到端测试，并在失败时保留追踪。 */

import { defineConfig, devices } from '@playwright/test';

const port = process.env.PLAYWRIGHT_PORT ?? '4178';
const baseURL = 'http://127.0.0.1:' + port;

if (!/^\d{1,5}$/u.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('测试端口无效');

export default defineConfig({
    testDir: './tests/e2e',
    forbidOnly: Boolean(process.env.CI),
    reporter: [['list'], ['html', { open: 'never' }]],
    use: {
        baseURL,
        serviceWorkers: 'block',
        trace: 'retain-on-failure',
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
    // 独立启动测试服务，避免测试受现有开发服务的代理设置影响。
    webServer: {
        command: 'npm run dev -- --port ' + port,
        url: baseURL,
        reuseExistingServer: false,
        // 即使请求未被测试拦截，开发服务器也不会连接日常使用的 API。
        env: { ADMIN_API_PROXY_TARGET: 'http://127.0.0.1:1' },
    },
});
