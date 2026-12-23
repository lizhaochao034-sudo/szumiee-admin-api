// 验证临时密码签发、改密和重新登录。
import { expect, test } from './isolatedTest';

const identity = {
    id: 'manager',
    name: '测试管理员',
    role: 'super_admin',
    write_capabilities: { password_reset_member: true, password_reset_admin: true },
};

test('临时密码仅允许改密，204 后必须重新登录', async ({ page }) => {
    const newPassword = 'Changed-Password-123';
    await page.route('**/api/auth/login', async (route) => {
        const payload = route.request().postDataJSON();
        const json =
            payload['password'] === newPassword
                ? identity
                : { password_change_required: true, change_token: 'test-change-token' };

        await route.fulfill({ json });
    });
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: identity }));
    await page.route('**/api/auth/overview', (route) => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ json: { school: null, camp_year: null, certification_pending: 0, unavailable: [] } });
    });
    await page.route('**/api/auth/organizations?kind=camp', (route) => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ json: { items: [], camp_source_available: true } });
    });
    await page.route('**/api/auth/password-change', async (route) => {
        expect(route.request().postDataJSON()).toEqual({
            change_token: 'test-change-token',
            new_password: newPassword,
        });
        await route.fulfill({ status: 204 });
    });
    await page.goto('/login');
    await page.getByLabel('管理员账号').fill('manager');
    await page.getByLabel('密码', { exact: true }).fill('012345');
    await page.getByRole('checkbox', { name: '记住账号' }).check();
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '设置新密码' })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('新密码', { exact: true }).fill(newPassword);
    await page.getByLabel('确认新密码').fill('wrong-confirmation');
    await page.getByRole('button', { name: '修改密码' }).click();
    await expect(page.getByText('两次输入的密码不一致')).toBeVisible();
    await page.getByLabel('确认新密码').fill(newPassword);
    await page.getByRole('button', { name: '修改密码' }).click();
    await expect(page.getByText('密码已修改，请使用新密码登录。')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel('管理员账号')).toHaveValue('');
    await expect(page.getByRole('checkbox', { name: '记住账号' })).not.toBeChecked();
    await expect(page.getByLabel('密码', { exact: true })).toHaveValue('');
    await page.getByLabel('管理员账号').fill('manager');
    await page.getByLabel('密码', { exact: true }).fill(newPassword);
    const [overview, camps] = await Promise.all([
        page.waitForResponse('**/api/auth/overview'),
        page.waitForResponse('**/api/auth/organizations?kind=camp'),
        page.getByRole('button', { name: '登录', exact: true }).click(),
    ]);

    expect([overview.status(), camps.status()]).toEqual([200, 200]);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText('当前营年度暂无记录')).toBeVisible();
});

for (const kind of ['members', 'admin-accounts'] as const) {
    test('从账号详情重置并仅展示一次临时密码 ' + kind, async ({ page }) => {
        const endpoint = '/api/auth/' + kind;
        const target =
            kind === 'members'
                ? { account_id: 'target', username: 'member-user', name: '测试成员' }
                : {
                      admin_account_id: 'target',
                      role_version: 7,
                      account: 'admin-user',
                      name: '测试账号',
                      role: 'admin',
                      status: 'active',
                  };
        await page.route('**/api/auth/me', (route) => route.fulfill({ json: identity }));
        await page.route('**' + endpoint + '?*', (route) => {
            return route.fulfill({ json: { items: [target], next_offset: null } });
        });
        await page.route('**' + endpoint + '/target', (route) => route.fulfill({ json: target }));
        let campReads = 0;

        if (kind === 'members') {
            await page.route('**/api/auth/overview', (route) => {
                expect(route.request().method()).toBe('GET');
                const json = { school: null, camp_year: null, members: 1, schools: 1, unavailable: [] };

                return route.fulfill({ json });
            });
            await page.route('**/api/auth/seating/members/target/camps', (route) => {
                expect(route.request().method()).toBe('GET');
                campReads++;
                return route.fulfill({ json: { years: [] } });
            });
        }

        let resets = 0;
        await page.route('**' + endpoint + '/target/password-reset', (route) => {
            expect(route.request().method()).toBe('POST');
            if (kind === 'admin-accounts') expect(route.request().postDataJSON()).toEqual({ expected_role_version: 7 });
            else expect(route.request().postData()).toBeNull();
            resets++;
            return route.fulfill({ json: { temporary_password: '012345', expires_at: '2099-01-01T01:00:00Z' } });
        });
        await page.goto(kind === 'members' ? '/people/members' : '/people/admins');
        await page.getByRole('button', { name: kind === 'members' ? '查看详情' : '账号详情' }).click();
        await page.getByRole('dialog').getByRole('button', { name: '重置密码', exact: true }).click();
        await page.getByRole('button', { name: '确认重置', exact: true }).click();
        await expect(page.getByText('012345', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: /^完\s*成$/ }).click();
        await expect(page.getByText('012345', { exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: kind === 'members' ? '查看详情' : '账号详情' }).click();
        await expect(page.getByText('012345', { exact: true })).toHaveCount(0);
        if (kind === 'members') await expect.poll(() => campReads).toBe(2);
        expect(resets).toBe(1);
    });
}
