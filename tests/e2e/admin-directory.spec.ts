// 验证管理员首页的正式权限、确认操作和一次性回执。
import { expect, test } from './isolatedTest';

const actor = {
    id: 'owner',
    name: '管理超管',
    role: 'super_admin',
    avatar_file_id: 'avatar-owner',
    write_capabilities: { admin_appointment: true, password_reset_admin: true },
};
const owner = {
    admin_account_id: actor.id,
    account: 'ADMIN-OWNER',
    name: actor.name,
    role: actor.role,
    status: 'active',
};
const staff = {
    admin_account_id: '2e64b722-2f63-4c33-8849-decc67392d0d',
    account: 'ADMIN-0001',
    name: '陈老师',
    role: 'admin',
    role_version: 3,
    status: 'active',
};
const inactive = { ...staff, account: 'ADMIN-0002', name: '已停用人员', status: 'disabled' };

test('显示图二列顺序，只在重置确认后签发一次密码', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: actor }));
    await page.route('**/api/auth/library/files/avatar-owner/content', (route) => route.fulfill({ status: 404 }));
    await page.route('**/api/auth/admin-accounts?*', (route) => {
        const { searchParams } = new URL(route.request().url());
        expect(searchParams.get('status')).toBe('active');
        const items = [
            owner,
            staff,
            ...['刘老师', '赵同学', '王同学'].map((name, index) => ({
                ...staff,
                admin_account_id: 'staff-' + index,
                account: 'ADMIN-000' + (index + 2),
                name,
            })),
        ];

        return route.fulfill({ json: { items, next_offset: null } });
    });
    await page.route('**/api/auth/admin-accounts/' + staff.admin_account_id, (route) => route.fulfill({ json: staff }));
    let resets = 0;

    await page.route('**/api/auth/admin-accounts/*/password-reset', (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({ expected_role_version: 3 });
        resets++;
        return route.fulfill({ json: { temporary_password: '012345', expires_at: '2099-01-01T01:00:00Z' } });
    });
    await page.setViewportSize({ width: 1681, height: 917 });
    await page.goto('/people/admins');
    await expect
        .poll(() =>
            page
                .locator('.admin-directory-table th')
                .first()
                .evaluate((element) => getComputedStyle(element).textAlign),
        )
        .toBe('center');
    await expect
        .poll(() => page.locator('.admin-directory-table').evaluate((el) => parseFloat(getComputedStyle(el).minWidth)))
        .toBeGreaterThan(900);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect
        .poll(() =>
            page
                .locator('.admin-directory-table-scroll')
                .evaluate((element) => element.scrollWidth > element.clientWidth),
        )
        .toBe(true);
    await page.setViewportSize({ width: 1681, height: 917 });
    await expect(page.getByRole('columnheader')).toHaveText([
        '头像',
        '姓名',
        '后台账号',
        '身份',
        '状态',
        '后台密码',
        '操作',
    ]);
    await expect(page.getByText('5 位管理员')).toBeVisible();
    await expect(page.getByText('查看密码', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '前往个人设置修改本人头像' })).toHaveAttribute('href', '/settings');
    const ownerRow = page.getByRole('row').filter({ hasText: owner.account });
    const staffRow = page.getByRole('row').filter({ hasText: staff.account });
    await expect
        .poll(() =>
            staffRow
                .locator('td')
                .evaluateAll((cells) => cells.every((cell) => getComputedStyle(cell).textAlign === 'center')),
        )
        .toBe(true);
    const detailAction = staffRow.getByRole('button', { name: '账号详情' });
    await detailAction.hover();
    await expect(detailAction).toHaveCSS('color', 'rgb(104, 66, 161)');
    await expect(detailAction).toHaveCSS('text-decoration-line', 'underline');
    const revokeAction = staffRow.getByRole('button', { name: '取消任命' });
    await revokeAction.hover();
    await expect(revokeAction).toHaveCSS('color', 'rgb(180, 36, 45)');
    await expect(revokeAction).toHaveCSS('text-decoration-line', 'underline');

    await expect(ownerRow.getByRole('button', { name: '重置密码' })).toHaveCount(0);
    await expect(ownerRow.getByRole('button', { name: '取消任命' })).toHaveCount(0);
    await expect(staffRow.getByRole('link')).toHaveCount(0);
    await expect(ownerRow.locator('.admin-directory-avatar')).toHaveText(actor.name.slice(-2));
    const screenshot = process.env.ADMIN_DIRECTORY_SCREENSHOT;

    if (screenshot) await page.screenshot({ path: screenshot });
    await staffRow.getByRole('button', { name: '重置密码' }).click();
    const dialog = page.getByRole('dialog');

    await expect(dialog).toHaveAccessibleName('确认重置密码');
    await expect(dialog).toContainText('原密码将失效');
    expect(resets).toBe(0);
    await dialog.getByRole('button', { name: '确认重置' }).click();
    await expect(dialog.getByText('012345', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: /^完\s*成$/ }).click();
    await staffRow.getByRole('button', { name: '账号详情' }).click();
    await expect(dialog).toHaveAccessibleName('管理员账号详情');
    await expect(page.getByText('012345', { exact: true })).toHaveCount(0);
    expect(resets).toBe(1);
    expect(errors).toEqual([]);
});

test('任命和撤任按正式接口提交并回读，停用账号不能再次撤任或重置', async ({ page }) => {
    const member = { account_id: 'member-id', username: staff.account, name: staff.name };
    const initialPassword = 'testing-only-appointment';
    let appointments = 0;
    let revocations = 0;

    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ...actor, avatar_file_id: null } }));
    await page.route('**/api/auth/members?*', (route) =>
        route.fulfill({ json: { items: [member], next_offset: null } }),
    );
    await page.route('**/api/auth/admin-accounts?*', (route) => {
        const status = new URL(route.request().url()).searchParams.get('status');
        const items = status === 'disabled' ? [inactive] : [owner, ...(appointments && !revocations ? [staff] : [])];

        return route.fulfill({ json: { items, next_offset: null } });
    });
    await page.route('**/api/auth/admin-appointments', (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({
            items: [{ member_account_id: member.account_id, initial_password: initialPassword }],
        });
        appointments++;
        return route.fulfill({ status: 201, json: { items: [{ ...staff, member_account_id: member.account_id }] } });
    });
    await page.route('**/api/auth/admin-appointments/' + staff.admin_account_id, (route) => {
        expect(route.request().method()).toBe('DELETE');
        expect(route.request().postData()).toBeNull();
        revocations++;
        return route.fulfill({
            json: { admin_account_id: staff.admin_account_id, status: 'disabled', result: 'revoked' },
        });
    });
    await page.goto('/people/admins');
    await page.getByRole('button', { name: '任命管理员' }).click();
    await page.getByRole('button', { name: '选择 ' + member.name + ' ' + member.username }).click();
    await page.getByLabel('初始口令').fill(initialPassword);
    expect(appointments).toBe(0);
    await page.getByRole('button', { name: '确认提交' }).click();
    await expect(page.getByText('已开通普通后台管理员账号。')).toBeVisible();
    await expect(page.getByLabel('初始口令')).toHaveCount(0);
    const dialog = page.getByRole('dialog');

    await expect(dialog.getByRole('button', { name: '确认提交' })).toHaveCount(0);
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    const staffRow = page.getByRole('row').filter({ hasText: staff.account });

    await staffRow.getByRole('button', { name: '取消任命' }).click();
    await expect(dialog).toContainText('保留培养端身份和学习记录');
    expect(revocations).toBe(0);
    await dialog.getByRole('button', { name: '确认提交' }).click();
    await expect(page.getByText('后台身份已撤任。')).toBeVisible();
    await expect(staffRow).toHaveCount(0);
    expect(appointments).toBe(1);
    expect(revocations).toBe(1);
    await page.goto('/people/admins?status=disabled');
    const disabledRow = page.getByRole('row').filter({ hasText: inactive.account });

    await expect(disabledRow.getByRole('button', { name: '重置密码' })).toHaveCount(0);
    await expect(disabledRow.getByRole('button', { name: '取消任命' })).toHaveCount(0);
});

test('站内切换到成员管理时取消未完成的管理员名单读取', async ({ page }) => {
    const release = Promise.withResolvers<void>();

    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ...actor, avatar_file_id: null } }));
    await page.route('**/api/auth/overview', (route) =>
        route.fulfill({ json: { school: null, camp_year: null, members: 0, schools: 0, unavailable: [] } }),
    );
    await page.route('**/api/auth/members?*', (route) =>
        route.fulfill({ json: { items: [], matched_count: 0, next_offset: null } }),
    );
    await page.route('**/api/auth/admin-accounts?*', async (route) => {
        await release.promise;
        await route.fulfill({ json: { items: [staff], next_offset: null } });
    });
    try {
        const pending = page.waitForRequest('**/api/auth/admin-accounts?*');
        await page.goto('/people/admins');
        const request = await pending;
        const origin = await page.evaluate(() => performance.timeOrigin);

        await expect(page.getByLabel('正在读取管理员账号')).toBeVisible();
        expect(request.failure()).toBeNull();
        await page.getByRole('menuitem', { name: '成员管理', exact: true }).click();
        await expect.poll(() => new URL(page.url()).pathname).toBe('/people/members');
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
        await expect.poll(() => request.failure()?.errorText).toContain('ERR_ABORTED');
    } finally {
        release.resolve();
    }
});

test('清空筛选后等待新名单，旧记录和撤任操作都不可用', async ({ page }) => {
    const searched = Promise.withResolvers<void>();
    const refreshed = Promise.withResolvers<void>();
    const releaseSearch = Promise.withResolvers<void>();
    const releaseList = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let reads = 0;

    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ...actor, avatar_file_id: null } }));
    await page.route('**/api/auth/admin-accounts?*', async (route) => {
        const query = new URL(route.request().url()).searchParams.get('q');

        if (query) {
            searched.resolve();
            await releaseSearch.promise;
            try {
                await route.fulfill({ json: { items: [{ ...staff, name: '迟到名单' }], next_offset: null } });
            } finally {
                finished.resolve();
            }

            return;
        }

        if (++reads > 1) {
            refreshed.resolve();
            await releaseList.promise;
        }

        await route.fulfill({ json: { items: reads === 1 ? [staff] : [owner], next_offset: null } });
    });
    try {
        await page.goto('/people/admins');
        const revoke = page.getByRole('button', { name: '取消任命' });
        const search = page.getByRole('searchbox', { name: '搜索姓名或账号' });

        await expect(revoke).toBeEnabled();
        await search.fill('迟到');
        await search.press('Enter');
        await searched.promise;
        await page.getByRole('button', { name: '清空筛选' }).click();
        await refreshed.promise;
        await expect(page.getByText(staff.name, { exact: true })).toHaveCount(0);
        await expect(revoke).toHaveCount(0);
        await expect(page.getByLabel('正在读取管理员账号')).toBeVisible();
        releaseList.resolve();
        await expect(page.getByRole('cell', { name: owner.name })).toBeVisible();
        releaseSearch.resolve();
        await finished.promise;
        await expect(revoke).toHaveCount(0);
        await expect(page.getByText('迟到名单')).toHaveCount(0);
        expect(reads).toBe(2);
    } finally {
        releaseList.resolve();
        releaseSearch.resolve();
    }
});

test('非法筛选回到默认范围，搜索和清空后人数随返回结果更新', async ({ page }) => {
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ...actor, avatar_file_id: null } }));
    await page.route('**/api/auth/admin-accounts?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        expect(params.get('status')).toBe('active');
        expect(params.get('role')).toBeNull();
        expect(params.get('offset')).toBe('0');

        return route.fulfill({ json: { items: params.get('q') ? [] : [owner, staff], next_offset: null } });
    });
    await page.goto('/people/admins?role=invalid&status=invalid');
    await expect(page.getByText(/2 位管理员/)).toBeVisible();
    const search = page.getByRole('searchbox', { name: '搜索姓名或账号' });

    await search.fill('未命中');
    await search.press('Enter');
    await expect(
        page
            .locator('.admin-directory-toolbar')
            .getByText(/筛选结果/)
            .filter({ hasText: /筛选结果\s*0\s*人/ }),
    ).toBeVisible();
    await expect(page.getByText('没有匹配的管理员账号')).toBeVisible();
    await page.getByRole('button', { name: '清空筛选' }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByText(/2 位管理员/)).toBeVisible();
});

test('普通管理员可查看目录和详情，操作入口隐藏', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({ json: { ...actor, role: 'admin', write_capabilities: {} } }),
    );
    await page.route('**/api/auth/admin-accounts?*', (route) =>
        route.fulfill({ json: { items: [staff], next_offset: null } }),
    );
    await page.route('**/api/auth/admin-accounts/' + staff.admin_account_id, (route) => route.fulfill({ json: staff }));
    await page.goto('/people/admins');
    await expect(page.getByRole('button', { name: '任命管理员' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '取消任命' })).toHaveCount(0);
    await page.getByRole('button', { name: '账号详情' }).click();
    await expect(page.getByRole('dialog').locator('#admin-login')).toHaveValue(staff.account);
    await expect(page.getByRole('button', { name: '重置密码' })).toHaveCount(0);
});

for (const [path, endpoint, label, isPicker] of [
    ['/people/members', 'members', '成员分页', false],
    ['/people/admins', 'admin-accounts', '管理员分页', false],
    ['/people/admins', 'members', '候选成员分页', true],
] as const) {
    test(label + '使用已知游标逐页读取并回跳', async ({ page }) => {
        const offsets: number[] = [];
        const errors: string[] = [];

        page.on('pageerror', (error) => errors.push(error.message));
        await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ...actor, avatar_file_id: null } }));
        if (path === '/people/members') {
            await page.route('**/api/auth/overview', (route) => {
                expect(route.request().method()).toBe('GET');
                return route.fulfill({
                    json: { school: null, camp_year: null, members: 57, schools: 3, unavailable: [] },
                });
            });
        }
        if (isPicker) {
            await page.route('**/api/auth/admin-accounts?*', (route) =>
                route.fulfill({ json: { items: [owner], next_offset: null } }),
            );
        }

        await page.route('**/api/auth/' + endpoint + '?*', (route) => {
            const params = new URL(route.request().url()).searchParams;
            const offset = Number(params.get('offset'));
            const nextOffset =
                new Map([
                    [0, 27],
                    [27, 56],
                ]).get(offset) ?? null;
            const name = '分页样本 ' + offset;
            const row =
                endpoint === 'members'
                    ? { account_id: 'test-' + offset, name, username: 'member-' + offset }
                    : { ...staff, name };

            expect(route.request().method()).toBe('GET');
            expect(params.get('limit')).toBe('20');
            if (endpoint === 'admin-accounts') expect(params.get('status')).toBe('active');
            offsets.push(offset);
            return route.fulfill({ json: { items: [row], next_offset: nextOffset } });
        });
        await page.goto(path);
        if (path === '/people/members') await expect(page.getByText('57', { exact: true })).toBeVisible();
        if (isPicker) await page.getByRole('button', { name: '任命管理员' }).click();

        const pager = page.getByRole('navigation', { name: label, exact: true });
        const pageButton = (number: number) => pager.getByRole('button', { name: '第 ' + number + ' 页' });
        const next = pager.getByRole('button', { name: '下一页' });

        await expect(page.getByText('分页样本 0')).toBeVisible();
        await expect(pager.getByRole('button', { name: '上一页' })).toBeDisabled();
        await expect(pageButton(3)).toHaveCount(0);
        await pageButton(2).click();
        await expect(page.getByText('分页样本 27')).toBeVisible();
        await expect(pageButton(2)).toHaveAttribute('aria-current', 'page');
        await next.click();
        await expect(page.getByText('分页样本 56')).toBeVisible();
        await expect(pageButton(3)).toHaveAttribute('aria-current', 'page');
        await expect(next).toBeDisabled();
        await pager.getByRole('button', { name: '上一页' }).click();
        await expect(page.getByText('分页样本 27')).toBeVisible();
        await next.click();
        await expect(page.getByText('分页样本 56')).toBeVisible();
        await pageButton(1).click();
        await expect(page.getByText('分页样本 0')).toBeVisible();
        await expect(pageButton(1)).toHaveAttribute('aria-current', 'page');
        // 开发模式可因 StrictMode 重放首屏请求；只校验分页动作发出的偏移量。
        expect(offsets.slice(-5)).toEqual([27, 56, 27, 56, 0]);
        expect(errors).toEqual([]);
    });
}
