// 复核共享助教任命中的期次加载、失败、有效空集和恢复，不触发真实写入。
import { expect, test, type Page, type Route } from '@playwright/test';

async function openAppointment(page: Page, options: (route: Route) => Promise<void>, multiple = false) {
    const member = { account_id: 'm1', name: '样例学员', username: 'sample', department: null };
    const errors: string[] = [];
    const writes: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.route('**/api/auth/**', async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;

        if (request.method() !== 'GET') {
            writes.push(path);
            return route.abort();
        }

        if (path.endsWith('/me')) {
            return route.fulfill({
                json: {
                    id: 'operator',
                    role: 'super_admin',
                    name: '样例管理员',
                    write_capabilities: { member_write: true },
                },
            });
        }

        if (path.endsWith('/teaching-assistants/options')) return options(route);
        if (path.endsWith('/teaching-assistants')) {
            return route.fulfill({ json: { items: [], next_offset: null, counts: { active: 0, ended: 0 } } });
        }

        if (path.endsWith('/members')) {
            const items = [member];

            if (multiple) {
                items.push({ ...member, account_id: 'm2', name: '拒绝样例', username: 'second' });
                items.push({ ...member, account_id: 'm3', name: '断网样例', username: 'third' });
            }

            return route.fulfill({ json: { items, next_offset: null } });
        }
        if (path.endsWith('/overview')) return route.fulfill({ json: { active_assistants: 0, unavailable: [] } });
        return route.fulfill({ status: 404, json: { detail: '测试未启用该入口' } });
    });
    await page.goto('/people/tutors');
    await page.getByRole('button', { name: /任命助教/ }).click();
    const dialog = page.getByRole('dialog', { name: '任命助教' });
    const confirm = dialog.getByRole('button', { name: '确认任命' });
    const kind = dialog.getByLabel('任命类别');

    await dialog.getByRole('checkbox', { name: /样例学员/ }).check();
    await expect(confirm).toBeEnabled();
    await kind.click();
    await page
        .locator('.ant-select-item-option-content')
        .filter({ hasText: /^训练营助教$/ })
        .click();
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('训练营期次').click();
    return { dialog, confirm, kind, writes, errors };
}

test('期次读取失败不能显示为空，协会任命仍可选', async ({ page }, info) => {
    const { confirm, kind, writes, errors } = await openAppointment(page, (route) =>
        route.fulfill({ status: 503, json: { detail: '服务暂不可用' } }),
    );

    await page.screenshot({ path: info.outputPath('期次异常.png'), animations: 'disabled' });
    await expect(page.getByText('服务暂不可用', { exact: true })).toBeVisible();
    await expect(page.getByText('暂无参营期次')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await kind.click();
    await page
        .locator('.ant-select-item-option-content')
        .filter({ hasText: /^协会助教$/ })
        .click();
    await expect(confirm).toBeEnabled();
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
});

test('正常读取到空期次时保留原空态', async ({ page }, info) => {
    const { confirm, writes, errors } = await openAppointment(page, (route) =>
        route.fulfill({ json: { rooms: {}, grades: [], courses: {} } }),
    );

    await expect(page.getByText('暂无参营期次')).toBeVisible();
    await expect(confirm).toBeDisabled();
    await page.screenshot({ path: info.outputPath('期次为空.png'), animations: 'disabled' });
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
});

test('读取中不提示空期次，加载后可选择年度', async ({ page }, info) => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
        release = resolve;
    });
    const { confirm, writes, errors } = await openAppointment(page, async (route) => {
        await ready;
        await route.fulfill({ json: { rooms: { '2026': { room: '教室' } }, grades: [], courses: {} } });
    });

    try {
        await expect(page.getByText('正在读取…', { exact: true })).toBeVisible();
        await expect(page.getByText('暂无参营期次')).toHaveCount(0);
    } finally {
        release();
    }

    await page.locator('.ant-select-item-option-content').filter({ hasText: '2026年' }).click();
    await expect(confirm).toBeEnabled();
    await page.screenshot({ path: info.outputPath('期次已选.png'), animations: 'disabled' });
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
});

test('任命响应中断时仅回读，不能当成明确失败预选重试', async ({ page }) => {
    const { dialog, confirm, writes, errors } = await openAppointment(page, (route) =>
        route.fulfill({ json: { rooms: { '2026': { room: '教室' } }, grades: [], courses: {} } }),
    );

    await page.locator('.ant-select-item-option-content').filter({ hasText: '2026年' }).click();
    const readback = page.waitForRequest((request) => {
        const url = new URL(request.url());

        return request.method() === 'GET' && url.pathname === '/api/auth/teaching-assistants';
    });

    await confirm.click();
    await readback;
    const receipt = dialog.getByRole('list', { name: '任命回执' });

    await expect(receipt).toContainText(/结果.*核对/);
    await expect(receipt).not.toContainText(/任命失败|已任命/);
    await expect(dialog.getByRole('button', { name: '重试所选' })).toBeDisabled();
    expect(writes).toEqual(['/api/auth/teaching-assistant-appointments']);
    expect(errors).toEqual([]);
});

test('任命回执账号不符时不报告成功，核对前不能重提', async ({ page }) => {
    const { dialog, confirm, errors } = await openAppointment(page, (route) =>
        route.fulfill({ json: { rooms: { '2026': { room: '教室' } }, grades: [], courses: {} } }),
    );

    await page.route('**/api/auth/teaching-assistant-appointments', (route) =>
        route.fulfill({
            json: {
                account_id: 'other',
                assistant_id: 'term2',
                assistant_type: 'camp',
                camp_year: 2026,
                started_at: '2026-01-01T00:00:00Z',
                result: 'appointed',
            },
        }),
    );
    await page.locator('.ant-select-item-option-content').filter({ hasText: '2026年' }).click();
    await confirm.click();
    await expect(dialog.getByRole('list', { name: '任命回执' })).toContainText(/结果.*核对/);
    await expect(dialog.getByRole('checkbox', { name: /样例学员/ })).toBeDisabled();
    expect(errors).toEqual([]);
});

test('混合回执只重试明确拒绝的成员，保留已成功与待核对结果', async ({ page }) => {
    const { dialog, confirm, errors } = await openAppointment(
        page,
        (route) => route.fulfill({ json: { rooms: { '2026': { room: '教室' } }, grades: [], courses: {} } }),
        true,
    );
    const ids: string[] = [];

    await page.route('**/api/auth/teaching-assistant-appointments', (route) => {
        const body = route.request().postDataJSON();
        const id = body['account_id'];
        const isFirst = !ids.includes(id);

        ids.push(id);
        if (id === 'm3') return route.abort();
        if (id === 'm2' && isFirst) return route.fulfill({ status: 409, json: { detail: '期次冲突' } });

        return route.fulfill({
            json: { ...body, assistant_id: 'term-' + id, result: 'appointed', started_at: '2026-01-01T00:00:00Z' },
        });
    });
    await page.locator('.ant-select-item-option-content').filter({ hasText: '2026年' }).click();
    await dialog.getByRole('checkbox', { name: /拒绝样例/ }).check();
    await dialog.getByRole('checkbox', { name: /断网样例/ }).check();
    await confirm.click();
    const receipts = dialog.getByRole('list', { name: '任命回执' });
    const retry = dialog.getByRole('button', { name: '重试所选' });

    await expect(receipts).toContainText('期次冲突');
    expect(ids).toEqual(['m1', 'm2', 'm3']);
    await retry.click();
    await expect(receipts).toContainText('拒绝样例：已任命');
    await expect(receipts).toContainText('样例学员：已任命');
    await expect(receipts).toContainText(/断网样例：.*核对/);
    await expect(retry).toBeDisabled();
    expect(ids).toEqual(['m1', 'm2', 'm3', 'm2']);
    expect(errors).toEqual([]);
});
