import { expect, test } from '@playwright/test';

test('学校、年级、部门从完整名单选择并组合查询', async ({ page }) => {
    const member = {
        account_id: 'a',
        name: '甲',
        username: 'demo',
        school: '广东医科大学',
        grade: '2025',
        department: '2026 年训练营',
        roles: ['student'],
    };
    let query = new URLSearchParams();
    await page.route('**/api/auth/**', (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/me')) return route.fulfill({ json: { id: '1', name: '管理员', role: 'admin' } });
        if (url.pathname.endsWith('/overview')) return route.fulfill({ json: { members: 1, schools: 1 } });
        if (url.searchParams.get('limit') === '100' && url.searchParams.get('offset') === '0') {
            return route.fulfill({ json: { items: [], next_offset: 100 } });
        }
        if (url.searchParams.get('limit') === '20') query = url.searchParams;
        return route.fulfill({ json: { items: [member], next_offset: null, matched_count: 1 } });
    });
    await page.goto('/people/members');
    await expect
        .poll(() =>
            page
                .locator('.member-list-card .roster-table .ant-table-thead th')
                .first()
                .evaluate((element) => getComputedStyle(element).textAlign),
        )
        .toBe('center');
    const schoolFilter = page.getByRole('button', { name: '学校筛选' });
    await expect
        .poll(() =>
            schoolFilter.locator('svg').evaluate((icon) => {
                const slot = icon.closest('.ant-btn-icon') ?? icon.closest('.anticon');
                return slot ? getComputedStyle(slot).paddingInlineStart : '';
            }),
        )
        .toBe('5px');
    await expect
        .poll(() =>
            page
                .locator('.member-list-card .roster-table .ant-table-tbody tr')
                .first()
                .locator('td')
                .evaluateAll((cells) => cells.every((cell) => getComputedStyle(cell).textAlign === 'center')),
        )
        .toBe(true);
    const summaryCard = page.locator('.people-members .people-metrics section').first();
    await expect(summaryCard).toBeVisible();
    await expect
        .poll(() => page.locator('.member-list-card .ant-table-content').evaluate((element) => element.scrollWidth))
        .toBeGreaterThanOrEqual(1344);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect
        .poll(() =>
            page
                .locator('.member-list-card .ant-table-content')
                .evaluate((element) => element.scrollWidth > element.clientWidth),
        )
        .toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(
        await summaryCard.evaluate((element) => {
            const style = getComputedStyle(element);

            return [style.display, style.alignItems];
        }),
    ).toEqual(['flex', 'center']);
    if (process.env['MEMBER_DIRECTORY_SCREENSHOT']) {
        await page.screenshot({ path: process.env['MEMBER_DIRECTORY_SCREENSHOT'], fullPage: true });
    }
    for (const [label, input, value] of [
        ['学校', '广东', member.school],
        ['年级', '2025级', member.grade],
        ['部门', '2026年', member.department],
    ]) {
        await page.getByRole('button', { name: label + '筛选' }).click();
        const box = page.getByRole('combobox', { name: label + '筛选' });
        await box.fill(input);
        await page
            .locator('.ant-select-item-option-content:visible')
            .getByText(value, { exact: true })
            .or(page.locator('.ant-select-item-option-content:visible').filter({ hasText: value }))
            .first()
            .click();
        await expect(page.getByRole('group', { name: '当前筛选条件' })).toContainText(label + '：' + value);
    }
    await expect
        .poll(() => Object.fromEntries(query))
        .toMatchObject({
            school: member.school,
            grade: member.grade,
            department: member.department,
            offset: '0',
        });
    await page.getByLabel('移除年级：2025').click();
    await expect.poll(() => query.has('grade')).toBe(false);
    expect(query.get('department')).toBe(member.department);
    await page.getByRole('button', { name: '清空筛选' }).click();
    await expect(page.getByRole('group', { name: '当前筛选条件' })).toHaveCount(0);
});

test('成员目录可叠加筛选并逐项移除条件', async ({ page }) => {
    const requests: URLSearchParams[] = [];
    await page.route('**/api/auth/**', (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/auth/me')
            return route.fulfill({ json: { id: 'admin', role: 'super_admin', name: '测试管理员' } });
        if (url.pathname === '/api/auth/overview') return route.fulfill({ json: { members: 2, schools: 1 } });
        if (url.pathname === '/api/auth/members') {
            requests.push(url.searchParams);
            return route.fulfill({ json: { items: [], next_offset: null, matched_count: 0 } });
        }
        return route.fulfill({ status: 404, json: { detail: '未匹配测试接口' } });
    });

    await page.goto('/people/members');
    const columnFilter = (label: string) => page.getByRole('button', { name: label + '筛选' });
    const choose = async (label: string, index: number) => {
        await columnFilter(label).click();
        const select = page.getByRole('combobox', { name: label + '筛选' });
        await select.click();
        for (let step = 0; step < index; step += 1) await select.press('ArrowDown');
        await select.press('Enter');
    };

    await choose('身份', 0);
    await expect(page.getByRole('group', { name: '当前筛选条件' })).toContainText('身份：学员');
    await choose('协会状态', 3);
    await expect(page.getByRole('group', { name: '当前筛选条件' })).toContainText('协会状态：非协会成员');
    await choose('培训状态', 0);
    const conditions = page.getByRole('group', { name: '当前筛选条件' });
    await expect(conditions.getByText('身份：学员')).toBeVisible();
    await expect(conditions.getByText('协会状态：非协会成员')).toBeVisible();
    await expect(conditions.getByText('培训状态：正在培训')).toBeVisible();
    await expect.poll(() => requests.at(-1)?.get('identity')).toBe('student');
    await expect.poll(() => requests.at(-1)?.get('association_status')).toBe('non_association');
    await expect.poll(() => requests.at(-1)?.get('training_status')).toBe('active');

    await conditions.getByLabel('移除协会状态：非协会成员').click();
    await expect(conditions.getByText('协会状态：非协会成员')).toHaveCount(0);
    await expect(conditions.getByText('身份：学员')).toBeVisible();
    await expect(conditions.getByText('培训状态：正在培训')).toBeVisible();
    await expect.poll(() => requests.at(-1)?.has('association_status')).toBe(false);
});
