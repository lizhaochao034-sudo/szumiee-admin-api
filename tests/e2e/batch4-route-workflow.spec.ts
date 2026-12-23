// 使用正式路线路由与独占 PostgreSQL 验证浏览器提交和回读。
import { test, expect, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';

const fixture = String.raw`
import importlib, os, socket, sys, threading
sys.path.insert(0, 'tests')
from postgres_fixture import run_isolated
import uvicorn
case = importlib.import_module(sys.argv[1] + '_postgres')
original = case.request
apps = []
def capture(app, *args, **kwargs):
    apps[:] = [app]
    return original(app, *args, **kwargs)
case.request = capture
def serve(db):
    case.scenario(db)
    app = apps[0]
    if sys.argv[1] == 'route_workflow':
        db.execute("DELETE FROM zg.admin_route_archive")
        db.execute("UPDATE zg.route SET status='draft', updated_at='2026-12-01T00:00:00Z'")
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    sock.listen(32)
    server = uvicorn.Server(uvicorn.Config(app, log_level='error'))
    def close():
        sys.stdin.buffer.read()
        server.should_exit = True
    threading.Thread(target=close, daemon=True).start()
    print(sock.getsockname()[1], flush=True)
    server.run(sockets=[sock])
run_isolated(serve)
`;

async function useFixture(page: Page, name: string, work: () => Promise<void>) {
    const cwd = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    const child = spawn(resolve(cwd, '.venv/bin/python'), ['-u', '-c', fixture, name], { cwd });
    const ended = once(child, 'exit');
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    const lines = createInterface({ input: child.stdout });
    const port = Number((await once(lines, 'line'))[0]);
    try {
        await page.route('**/api/auth/**', async (route) => {
            const path = new URL(route.request().url());
            if (path.pathname === '/api/auth/me') {
                await route.fulfill({
                    json: {
                        id: 'operator',
                        role: 'super_admin',
                        name: '验收管理员',
                        write_capabilities: { business_admin: true },
                    },
                });
            } else if (route.request().method() === 'GET') {
                const id = name === 'route_match' ? 'existing' : 'camp/r';
                const draft = {
                    route_id: id,
                    name: '测试路线',
                    description: '',
                    period: '2026',
                    status: 'draft',
                    updated_at: '2026-12-01T00:00:00Z',
                    stages: [],
                };
                const body = path.pathname.endsWith('capabilities')
                    ? { can_write_routes: true, can_create_course: true }
                    : path.pathname.endsWith('/routes')
                      ? { items: [draft], next_offset: null }
                      : path.pathname.endsWith('/courses')
                        ? { items: [], next_offset: null }
                        : path.pathname.endsWith('/recipients')
                          ? { students: [], revision: 'roster', published_at: null }
                          : draft;
                await route.fulfill({ json: body });
            } else {
                const target = 'http://127.0.0.1:' + port + path.pathname + path.search;
                const response = await route.fetch({
                    url: target,
                    headers: {
                        ...route.request().headers(),
                        origin: 'http://127.0.0.1:5173',
                    },
                });
                await route.fulfill({ response });
            }
        });
        await work();
    } finally {
        child.stdin.end();
        await ended;
    }
}

async function openOperation(page: Page, name: string) {
    await page.getByRole('button', { name: /更多/ }).click();
    await page.getByRole('menuitem', { name }).click();
}

test('错配记录回执与带版本归档', async ({ page }) => {
    await useFixture(page, 'route_workflow', async () => {
        await page.goto('/learning/routes');
        await openOperation(page, '匹配检查');
        await page.getByRole('button', { name: '记录错配反馈' }).click();
        await page
            .getByRole('dialog', { name: '记录错配反馈' })
            .getByLabel('学员账号', { exact: true })
            .fill('student');
        await page.getByLabel('原因').fill('请核对适用名单');
        await page.getByRole('button', { name: '提交反馈' }).click();
        await expect(page.getByText(/反馈已登记 ·/)).toBeVisible();
        await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
        await page
            .getByRole('dialog', { name: '发布路线匹配检查' })
            .getByRole('button', { name: /关\s*闭/ })
            .last()
            .click();
        await openOperation(page, '删除路线');
        await page.getByLabel('原因').fill('训练期次结束');
        await page.getByRole('button', { name: '确认删除路线' }).click();
        await expect(page.getByText(/已归档 ·/)).toBeVisible();
    });
});

test('只读试算逐人返回院校命中与未找到账号', async ({ page }) => {
    await useFixture(page, 'route_match', async () => {
        await page.goto('/learning/routes');
        await openOperation(page, '匹配检查');
        await page.getByRole('button', { name: /展开试算/ }).click();
        await page.getByLabel('学员账号', { exact: true }).fill('a,missing');
        await page.getByLabel('匹配院校').fill('甲校');
        await page.getByRole('button', { name: '运行试算' }).click();
        await expect(page.getByRole('row', { name: /a.*规则命中/ })).toBeVisible();
        await expect(page.getByRole('row', { name: /missing.*账号不存在/ })).toBeVisible();
    });
});
