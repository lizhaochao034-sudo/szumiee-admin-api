// 验证会话内资料草稿、头像提交、提醒、退出确认和记住账号的边界。
import { expect, test } from '@playwright/test';

const original = { id: 'admin', role: 'super_admin', name: '隔离管理员', contact: null };

test('个人设置在切页中保留草稿和提醒，上传头像后更新姓名', async ({ page }) => {
    const avatarId = '26c61696-0ee2-44ec-b835-13a514f9efc7';
    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR7sAAAAASUVORK5CYII=',
        'base64',
    );
    let profile = { ...original };
    let uploaded = 0;
    let logout = 0;
    await page.route('**/api/auth/me', async (route) => {
        if (route.request().method() === 'PATCH') {
            const patch = route.request().postDataJSON();
            expect(patch).toEqual({ name: '新姓名', avatar_file_id: avatarId });
            profile = { ...profile, ...patch };
        }
        await route.fulfill({ json: profile });
    });
    await page.route('**/api/auth/library/files', async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postData()).toContain('name="purpose"');
        expect(route.request().postData()).toContain('avatar.png');
        uploaded += 1;
        await route.fulfill({ status: 201, json: { file_id: avatarId } });
    });
    await page.route('**/api/auth/library/files/*/content?*', (route) =>
        route.fulfill({ contentType: 'image/png', body: png }),
    );
    await page.route('**/api/auth/overview', (route) => route.fulfill({ json: { certification_pending: 0 } }));
    await page.route('**/api/auth/organizations?*', (route) => route.fulfill({ json: { items: [] } }));
    await page.route('**/api/auth/logout', async (route) => {
        logout += 1;
        await route.fulfill({ status: 204 });
    });
    await page.goto('/settings');
    const name = page.getByLabel('姓名', { exact: false });
    await name.fill('未保存草稿');
    await page.getByRole('switch', { name: '待办提醒' }).click();
    await page.locator('a[href="/dashboard"]').first().click();
    await expect(page.getByText('优先处理重要事项')).toHaveCount(0);
    await page.getByRole('menuitem', { name: /个人设置/ }).click();
    await expect(name).toHaveValue('未保存草稿');
    await expect(page.getByRole('switch', { name: '待办提醒' })).not.toBeChecked();
    await page.getByRole('button', { name: '取消修改' }).click();
    await expect(name).toHaveValue(original.name);
    await name.fill('新姓名');
    await page.getByLabel('头像图片').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png });
    expect(uploaded).toBe(0);
    await page.getByRole('button', { name: '保存资料' }).click();
    await expect(page.getByText('资料已保存')).toBeVisible();
    expect(uploaded).toBe(1);
    await page.screenshot({ path: test.info().outputPath('3-38.png'), fullPage: true });
    await page.getByRole('button', { name: '退出账号' }).click();
    await page
        .getByRole('dialog')
        .getByRole('button', { name: /^取\s*消$/ })
        .click();
    expect(logout).toBe(0);
    await page.reload();
    await expect(name).toHaveValue('新姓名');
    await expect(page.getByRole('switch', { name: '待办提醒' })).toBeChecked();
    const showLogin = page.getByRole('button', { name: '查看登录页' });

    await name.fill('退出前未保存');
    await showLogin.click();
    const dialog = page.getByRole('dialog', { name: '退出后台' });

    await expect(dialog).toContainText('未保存的资料将丢失');
    await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
    expect(logout).toBe(0);
    await expect(name).toHaveValue('退出前未保存');
    await page.getByRole('button', { name: '取消修改' }).click();
    await showLogin.click();
    await expect(page).toHaveURL(/\/login$/);
    expect(logout).toBe(1);
});

test('仅在成功登录后记住明确勾选的账号，取消立即清除', async ({ page }) => {
    let fail = true;
    let submissions = 0;
    await page.route('**/api/auth/login', (route) => {
        submissions += 1;
        expect(route.request().postDataJSON()).toEqual({ account: 'isolated', password: 'fixture-input' });
        return route.fulfill(fail ? { status: 401 } : { json: original });
    });
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: original }));
    await page.route('**/api/auth/overview', (route) => route.fulfill({ json: {} }));
    await page.route('**/api/auth/organizations?*', (route) => route.fulfill({ json: { items: [] } }));
    await page.goto('/login');
    await expect(page.getByLabel('管理员账号')).toHaveValue('');
    await page.screenshot({ path: test.info().outputPath('3-39.png') });
    await page.getByRole('button', { name: /登录$/ }).click();
    await expect(page.getByText('请填写账号和密码')).toBeVisible();
    expect(submissions).toBe(0);
    await page.getByRole('checkbox', { name: '记住账号' }).check();
    await page.getByLabel('管理员账号').fill('isolated');
    await page.getByPlaceholder('请输入密码').fill('fixture-input');
    await page.getByRole('button', { name: /登录$/ }).click();
    await expect(page.getByText('后台账号或密码不正确，或账号已注销')).toBeVisible();
    await page.reload();
    const account = page.getByLabel('管理员账号');
    const password = page.getByPlaceholder('请输入密码');
    const remember = page.getByRole('checkbox', { name: '记住账号' });
    const login = page.getByRole('button', { name: /登录$/ });

    await expect(account).toHaveValue('');
    await expect(remember).not.toBeChecked();
    fail = false;
    await account.fill('isolated');
    await password.fill('fixture-input');
    await remember.check();
    await login.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await page.evaluate(() => localStorage.getItem('szumiee.admin.remembered-account'))).toBe('isolated');
    await page.goto('/login');
    await expect(account).toHaveValue('isolated');
    await expect(password).toHaveValue('');
    await expect(remember).toBeChecked();
    expect(await page.evaluate(() => Object.values(localStorage))).toEqual(['isolated']);

    await account.fill('different');
    await expect(remember).not.toBeChecked();
    await account.fill('isolated');
    await remember.uncheck();
    await page.reload();
    await expect(account).toHaveValue('');
    await expect(remember).not.toBeChecked();
    await account.fill('isolated');
    await password.fill('fixture-input');
    await login.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/login');
    await expect(account).toHaveValue('');
    await expect(password).toHaveValue('');
    expect(submissions).toBe(3);
});
