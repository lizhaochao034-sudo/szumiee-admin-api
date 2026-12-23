// 验证会话保护和业务模块在依赖不可用时仍能通过后台菜单进入。
import { expect, test } from '@playwright/test';

const paths = [
    '/dashboard',
    '/people/members',
    '/people/admins',
    '/people/tutors',
    '/people/departments',
    '/people/seating',
    '/notices',
    '/certifications',
    '/badges',
    '/documents',
    '/agents',
    '/settings',
];

test('直接打开受保护页面，过期会话回到登录表单', async ({ page }) => {
    await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, json: { detail: '会话失效' } }));
    const sessionResponse = page.waitForResponse((response) => {
        return new URL(response.url()).pathname === '/api/auth/me' && response.status() === 401;
    });

    await page.goto('/documents');
    await sessionResponse;
    // 并行回归中的浏览器调度可能延迟登录页跳转。
    await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
    await expect(page.getByLabel('管理员账号')).toBeVisible();
});

for (const path of paths) {
    test('服务暂不可用时仍加载已登录的栏目 ' + path, async ({ page }) => {
        let errors: string[] = [];

        page.on('pageerror', (error) => errors.push(error['message']));
        await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: { detail: '服务暂不可用' } }));
        await page.route('**/api/auth/me', (route) =>
            route.fulfill({
                json: { id: 'navigation-test', name: '栏目测试', role: 'super_admin' },
            }),
        );
        await page.goto(path);
        await expect(page.getByRole('button', { name: '管理员账号菜单' }).first()).toBeVisible();
        await expect(page.locator('main').last()).toContainText(/\S/);
        await expect(page.getByText('页面不存在', { exact: true })).toHaveCount(0);
        expect(errors).toEqual([]);
    });
}
