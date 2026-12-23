// 在独立浏览器和契约夹具中验证部门首页及任免回读。
import { expect, test, type Page } from '@playwright/test';

const DEPARTMENTS = ['组织部', '宣传部', '培训部', '硬件部', '软件算法部', '系统部', '嵌入式软件部'].map(
    (name, index) => ({
        organization_id: index ? 'department:fixture-' + index : 'department:organization',
        name,
        kind: 'department',
        camp_year: null,
        member_count: index ? 1 : 2,
    }),
);
const CAMP = {
    organization_id: 'camp-2026',
    name: '2026 年训练营',
    kind: 'camp',
    camp_year: 2026,
    member_count: 12,
};
const INITIAL_REVISION = 'a'.repeat(64);

const DEPARTMENT_PATH = '/api/auth/organizations/department%3Aorganization';
const NEXT_REVISIONS = ['b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64)];
type Change = { account_id: string; action: 'add' | 'set_role' | 'remove'; role?: string; title?: string };
type Patch = { expected_revision: string; changes: Change[] };

function makeMember(accountId: string, name: string, titles: string[] = [], roles = ['student']) {
    return { account_id: accountId, username: accountId, name, school: '示例大学', grade: '2024 级', titles, roles };
}

async function mockOrganizations(page: Page, options: { fillers?: number; admin?: boolean; solo?: boolean } = {}) {
    const patches: Patch[] = [];
    const posts: unknown[] = [];
    const reads: string[] = [];
    const mei = makeMember('mei', '示例梅', ['部长'], ['student', 'department_head', 'ta']);
    const chen = { ...makeMember('chen', '示例陈', ['副部长']), school: '第二大学', duties: ['宣传部 · 部长'] };
    const lin = makeMember('lin', '候选林');
    const fillers = Array.from({ length: options['fillers'] ?? 0 }, (_, index) => {
        const number = String(index + 1).padStart(2, '0');

        const grade = index === 0 ? null : index === 37 ? '2026级' : '2024 级';

        return { ...makeMember('roster-' + number, '名单成员' + number), grade, duties: index === 0 ? [] : undefined };
    });
    const accounts = [mei, chen, ...fillers, lin];
    let fullRoster = options['solo'] ? [mei] : [mei, chen, ...fillers];
    let leader: string | null = 'mei';
    let revision = INITIAL_REVISION;

    await page.route('**/api/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname;

        if (path === '/api/auth/me') {
            return route.fulfill({
                json: {
                    id: 'operator',
                    name: '隔离测试管理员',
                    role: options['admin'] ? 'admin' : 'super_admin',
                    write_capabilities: { member_write: !options['admin'] },
                },
            });
        }

        if (path === '/api/auth/organizations') {
            const departments = DEPARTMENTS.toReversed().map((item) =>
                item['organization_id'] === 'department:organization'
                    ? { ...item, member_count: fullRoster.length }
                    : item,
            );
            const items = url.searchParams.has('camp_year') ? [CAMP] : [CAMP, ...departments];

            return route.fulfill({ json: { items, camp_source_available: true } });
        }

        const department = DEPARTMENTS.find(
            (item) => path === '/api/auth/organizations/' + encodeURIComponent(item['organization_id']),
        );

        if (department) {
            const offset = Number(url.searchParams.get('offset') ?? 0);
            const limit = Number(url.searchParams.get('limit') ?? 20);
            const end = offset + limit;
            const query = (url.searchParams.get('q') ?? '').toLowerCase();
            const school = url.searchParams.get('school');
            const isTarget = path === DEPARTMENT_PATH;
            const matching = fullRoster.filter(
                (member) =>
                    (!school || school === member['school']) &&
                    (member['name'].includes(query) || member['account_id'].includes(query)),
            );
            const items = isTarget ? matching.slice(offset, end) : [mei];
            const nextOffset = isTarget
                ? end < matching.length
                    ? end
                    : null
                : department['organization_id'] === 'department:fixture-5'
                  ? 100
                  : null;

            if (isTarget) reads.push(revision);
            return route.fulfill({
                json: {
                    ...department,
                    revision,
                    groups: null,
                    member_count: isTarget ? fullRoster.length : department['member_count'],
                    titles_available: department['organization_id'] !== 'department:fixture-4',
                    members: { items, next_offset: nextOffset },
                },
            });
        }

        if (path === '/api/auth/organizations/camp-2026') {
            const group = { group_id: 'group-id', name: '第一组', revision: leader ? 1 : 2, leader_account_id: leader };

            return route.fulfill({
                json: {
                    ...CAMP,
                    revision: null,
                    titles_available: false,
                    groups: [group],
                    active_count: 8,
                    school_count: 1,
                    matched_count: 12,
                    members: { items: fullRoster.slice(0, 1), next_offset: null },
                },
            });
        }

        if (path === '/api/auth/members') {
            const query = (url.searchParams.get('q') ?? '').toLowerCase();
            const offset = Number(url.searchParams.get('offset') ?? 0);
            const end = offset + Number(url.searchParams.get('limit') ?? 50);
            const items = accounts.filter(
                (member) => member['name'].includes(query) || member['account_id'].includes(query),
            );

            return route.fulfill({
                json: {
                    matched_count: items.length,
                    items: items
                        .slice(offset, end)
                        .map((m) => ({ ...m, roles: ['student'], association_status: 'in_association' })),
                    next_offset: end < items.length ? end : null,
                },
            });
        }

        if (path.startsWith('/api/auth/members/') && request.method() === 'GET') {
            const member = accounts.find((item) => path === '/api/auth/members/' + item['account_id']);

            if (member) return route.fulfill({ json: { ...member, major: '档案独有专业' } });
        }

        if (path === '/api/auth/departments/department%3Aorganization/members' && request.method() === 'PATCH') {
            const patch: Patch = request.postDataJSON();

            patches.push(patch);
            if (options['admin'] || patch['expected_revision'] !== revision) {
                return route.fulfill({ status: 409, json: { detail: '隔离用例的版本或角色不符' } });
            }

            for (const change of patch['changes']) {
                const id = change['account_id'];
                const account = accounts.find((member) => member['account_id'] === id)!;

                if (change['action'] === 'remove') {
                    fullRoster = fullRoster.filter((member) => member['account_id'] !== id);
                } else {
                    const updated = { ...account, titles: change['title'] ? [change['title']] : [] };

                    if (change['action'] === 'add') fullRoster.push(updated);
                    else fullRoster = fullRoster.map((member) => (member['account_id'] === id ? updated : member));
                }
            }

            revision = NEXT_REVISIONS[patches.length - 1];
            return route.fulfill({
                json: {
                    revision,
                    updated_account_ids: patch['changes'].map((item) => item['account_id']),
                    unchanged_account_ids: [],
                },
            });
        }

        if (path === '/api/auth/camps/2026/leader-changes' && request.method() === 'POST') {
            posts.push(request.postDataJSON());
            leader = null;
            return route.fulfill({ json: {} });
        }

        return route.fulfill({ status: 404, json: { detail: '隔离用例未配置此请求' } });
    });

    return { patches, posts, reads };
}

async function openDepartment(page: Page) {
    await page.goto('/people/departments');
    await page.getByRole('button', { name: '管理部门：组织部' }).click();
    await expect(page.getByRole('heading', { name: '部门人员', level: 1 })).toBeVisible();
}

test('组织首页分组、数据缺失提示、训练营年度筛选与撤销组长回读', async ({ page }) => {
    const errors: string[] = [];
    const { posts } = await mockOrganizations(page);

    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1482, height: 900 });
    await page.goto('/people/departments');
    const functional = page.locator('[data-group=functional]');
    const business = page.locator('[data-group=business]');
    const camp = page.getByRole('article', { name: CAMP['name'] });

    await expect(functional.getByRole('heading')).toHaveText(['组织部', '宣传部', '培训部']);
    await expect(business.getByRole('heading')).toHaveText(['硬件部', '软件算法部', '系统部', '嵌入式软件部']);
    await expect(business.locator('.department-number')).toHaveText(['04', '05', '06', '07']);
    await expect(functional).toHaveCSS('grid-template-columns', /^\S+ \S+ \S+$/);
    await expect(business).toHaveCSS('grid-template-columns', /^\S+ \S+ \S+ \S+$/);
    await expect(
        page.getByRole('article', { name: '组织部', exact: true }).getByRole('button', { name: '示例陈' }),
    ).toBeVisible();
    await expect(page.getByText('职称数据暂缺', { exact: true })).toHaveCount(2);
    await expect(page.getByText('请查完整名单', { exact: true })).toBeVisible();
    await expect(camp).toContainText('12 位成员 · 在训 8 人 · 参与学校 1 所');
    await expect(camp).toContainText('1 人');
    if (process.env['DEPARTMENT_SCREENSHOT']) {
        await page.locator('.department-directory').screenshot({ path: process.env['DEPARTMENT_SCREENSHOT'] });
    }

    // 现行页面由年度卡片进入训练营；旧 camp_year 地址的兼容性另有跳转回归。
    await camp.getByRole('button', { name: '管理训练营：2026 年训练营' }).click();
    await expect(page).toHaveURL(/camp-2026/);
    await expect(functional).toHaveCount(0);
    await page.getByRole('checkbox', { name: '选择 mei' }).check();
    await page.getByRole('button', { name: '批量撤销组长' }).click();
    await page.getByRole('button', { name: '确认提交' }).click();
    await expect(page.getByText('暂无组长', { exact: true })).toBeVisible();
    expect(posts).toEqual([{ changes: [{ group_id: 'group-id', expected_revision: 1, leader_account_id: null }] }]);
    await page.getByRole('button', { name: /全部部门/ }).click();
    await expect(camp).toContainText('0 人');
    await expect(functional).toBeVisible();
    await page.setViewportSize({ width: 400, height: 800 });
    await expect(business).toHaveCSS('grid-template-columns', /^\S+$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(400);
    expect(errors).toEqual([]);
});

test('训练营统计失败可单独重试，并保留零值和管理入口', async ({ page }) => {
    await mockOrganizations(page);
    let shouldFail = true;
    const summaryPath = '**/api/auth/organizations/camp-2026?limit=1';
    await page.route(summaryPath, (route) =>
        route.fulfill(
            shouldFail
                ? { status: 503, json: { detail: '统计读取失败' } }
                : { json: { ...CAMP, active_count: 0, school_count: 0, groups: [] } },
        ),
    );

    await page.goto('/people/departments');
    const camp = page.getByRole('article', { name: CAMP['name'] });
    await expect(camp.getByRole('alert')).toHaveText('训练营统计读取失败');
    await expect(camp.getByRole('button', { name: /管理训练营/ })).toBeEnabled();
    const business = page.locator('[data-group=business]');
    await expect(business.getByRole('heading')).toHaveCount(4);

    shouldFail = false;
    await camp.getByRole('button', { name: '重试统计' }).click();
    await expect(camp).toContainText('在训 0 人 · 参与学校 0 所');
    await expect(camp.locator('.department-camp-body')).toContainText('0 人');
    await expect(camp.getByRole('alert')).toHaveCount(0);
});

test('部门人员展示真实摘要和六列，支持每页 20 人、跨页搜索清除及成员详情', async ({ page }) => {
    await mockOrganizations(page, { fillers: 38 });
    await page.setViewportSize({ width: 1482, height: 900 });
    await openDepartment(page);

    const table = page.getByRole('table');
    await expect
        .poll(() =>
            table
                .locator('thead th')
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
    await expect(table).toHaveCSS('min-width', '940px');
    await page.setViewportSize({ width: 900, height: 800 });
    await expect
        .poll(() =>
            page.locator('.department-list-scroll').evaluate((element) => element.scrollWidth > element.clientWidth),
        )
        .toBe(true);
    await page.setViewportSize({ width: 1482, height: 900 });
    const rows = table.getByRole('row').filter({ has: page.getByRole('cell') });
    const pager = page.getByRole('navigation', { name: /名单分页|人员分页/ });
    const next = pager.getByRole('button', { name: '下一页' });
    const previous = pager.getByRole('button', { name: '上一页' });
    const firstPage = pager.getByRole('button', { name: '第 1 页' });
    const secondPage = pager.getByRole('button', { name: '第 2 页' });
    const mei = rows.filter({ hasText: '示例梅' });

    await expect(table.getByRole('columnheader')).toHaveText([
        '姓名／账号',
        '学校',
        '年级',
        '部门职务',
        '兼任职务',
        '操作',
    ]);
    await expect
        .poll(() =>
            rows
                .first()
                .locator('td')
                .evaluateAll((cells) => cells.every((cell) => getComputedStyle(cell).textAlign === 'center')),
        )
        .toBe(true);
    const summary = page.getByRole('region', { name: '部门摘要' });

    await expect(summary).toContainText('40 位成员（含负责人）');
    await expect(summary.getByText('职能部', { exact: true })).toBeVisible();
    await expect(summary.getByRole('heading', { name: '组织部' })).toBeVisible();
    await expect(summary.getByRole('button', { name: '示例梅' })).toBeVisible();
    await expect(summary.getByRole('button', { name: '示例陈' })).toBeVisible();
    await expect(mei.getByRole('cell').nth(0)).toContainText('mei');
    await expect(mei.getByRole('cell').nth(1)).toHaveText('示例大学');
    await expect(mei.getByRole('cell').nth(2)).toHaveText('2024 级');
    await expect(rows.nth(2).getByRole('cell').nth(2)).toHaveText('—');
    await expect(mei.getByRole('cell').nth(3)).toHaveText('组织部 · 部长');
    await expect(mei.getByRole('cell').nth(4)).toHaveText('暂未提供');
    await expect(rows.nth(2).getByRole('cell').nth(4)).toHaveText('无其他部门职务');
    await expect(rows).toHaveCount(20);
    await expect(rows.last()).toContainText('名单成员18');
    await expect(firstPage).toHaveAttribute('aria-current', 'page');
    await expect(previous).toBeDisabled();

    const tableBox = (await table.boundingBox())!;
    const nextBox = (await next.boundingBox())!;

    expect(nextBox['x'] + nextBox['width']).toBeGreaterThan(tableBox['x'] + tableBox['width'] * 0.9);
    expect(nextBox['y']).toBeGreaterThanOrEqual(tableBox['y'] + tableBox['height'] - 1);
    if (process.env['DEPARTMENT_DETAIL_SCREENSHOT']) {
        await page.screenshot({ path: process.env['DEPARTMENT_DETAIL_SCREENSHOT'], fullPage: true });
    }

    await next.click();
    await expect(secondPage).toHaveAttribute('aria-current', 'page');
    await expect(rows).toHaveCount(20);
    await expect(rows.first()).toContainText('名单成员19');
    await expect(rows.last()).toContainText('名单成员38');
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(firstPage).toHaveAttribute('aria-current', 'page');
    await expect(mei).toBeVisible();
    await secondPage.click();
    await expect(rows.last()).toContainText('名单成员38');

    await page.getByRole('button', { name: '年级筛选' }).click();
    const gradeFilter = page.getByRole('combobox', { name: '年级筛选' });

    await gradeFilter.click();
    await page.locator('.ant-select-item-option-content').getByText('2026级', { exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('名单成员38');
    await expect(rows.first().getByRole('cell').nth(2)).toHaveText('2026级');
    await expect(firstPage).toHaveAttribute('aria-current', 'page');
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: '清空筛选' }).click();
    await expect(rows).toHaveCount(20);

    await page.getByRole('button', { name: '兼任职务筛选' }).click();
    const duty = page.getByRole('combobox', { name: '兼任职务筛选' });
    await duty.click();
    await page.locator('.ant-select-item-option-content:visible').filter({ hasText: '宣传部 · 部长' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('示例陈');
    await duty.click();
    await page.locator('.ant-select-item-option-content:visible').filter({ hasText: '无其他部门职务' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('名单成员01');
    await page.getByRole('button', { name: '清空筛选' }).click();

    const search = page.getByRole('textbox', { name: '搜索本部门成员' });

    await search.fill('chen');
    await search.press('Enter');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('示例陈');
    await page.getByRole('button', { name: '清空筛选' }).click();
    await expect(search).toHaveValue('');
    await expect(rows).toHaveCount(20);
    await expect(firstPage).toHaveAttribute('aria-current', 'page');
    await expect(mei).toBeVisible();

    const profileRead = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/auth/members/mei',
    );

    await mei.getByRole('button', { name: /详情/ }).click();
    expect((await profileRead).ok()).toBe(true);
    const profile = page.getByRole('dialog', { name: '成员详情' });

    await expect(profile).toContainText('示例梅');
    await expect(profile).toContainText('档案独有专业');
});

async function prepareHeadReplacement(page: Page) {
    const chen = page.getByRole('row').filter({ hasText: '示例陈' });

    await chen.getByRole('button', { name: /设职|设置职务/ }).click();
    const editor = page.getByRole('dialog');

    await editor.getByRole('combobox', { name: '部门职务' }).click();
    await expect(page.getByText('副部长（暂不可设置）', { exact: true })).toBeVisible();
    await page.getByText('部长', { exact: true }).and(page.locator('.ant-select-item-option-content')).click();
    await editor.getByRole('button', { name: '下一步' }).click();
    await expect(editor).toContainText(/现任部长示例梅.*同时转为普通成员.*一次提交/);
    return editor;
}

test('超管添加、取消换任、原子换任及移出后回读服务端名单', async ({ page }) => {
    const api = await mockOrganizations(page);

    await openDepartment(page);
    await page.getByRole('button', { name: /添加.*成员/ }).click();
    const editor = page.getByRole('dialog');
    const candidate = editor.getByPlaceholder('搜索姓名或账号');

    await candidate.fill('lin');
    await editor.getByRole('checkbox', { name: /候选林.*lin/ }).check();
    await editor.getByRole('button', { name: '确认添加' }).click();
    await expect(editor).toContainText(/添加至组织部.*候选林（lin）/);
    expect(api['patches']).toHaveLength(0);
    await editor.getByRole('button', { name: '确认提交' }).click();
    const lin = page.getByRole('row').filter({ hasText: '候选林' });

    await expect(lin.getByRole('cell').nth(3)).toHaveText('组织部 · 成员');
    await expect.poll(() => api['reads']).toContain(NEXT_REVISIONS[0]);
    expect(api['patches']).toEqual([
        {
            expected_revision: INITIAL_REVISION,
            changes: [{ account_id: 'lin', action: 'add', role: 'member' }],
        },
    ]);

    await prepareHeadReplacement(page);
    expect(api['patches']).toHaveLength(1);
    await editor.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(editor).toBeHidden();
    expect(api['patches']).toHaveLength(1);
    const mei = page.getByRole('row').filter({ hasText: '示例梅' });
    const chen = page.getByRole('row').filter({ hasText: '示例陈' });

    await expect(mei.getByRole('cell').nth(3)).toHaveText('组织部 · 部长');
    await expect(chen.getByRole('cell').nth(3)).toHaveText('组织部 · 副部长');
    await prepareHeadReplacement(page);
    expect(api['patches']).toHaveLength(1);
    await editor.getByRole('button', { name: '确认提交' }).click();
    await expect(chen.getByRole('cell').nth(3)).toHaveText('组织部 · 部长');
    await expect(mei.getByRole('cell').nth(3)).toHaveText('组织部 · 成员');
    await expect.poll(() => api['reads']).toContain(NEXT_REVISIONS[1]);
    expect(api['patches']).toHaveLength(2);
    expect(api['patches'][1]).toEqual({
        expected_revision: NEXT_REVISIONS[0],
        changes: [
            { account_id: 'chen', action: 'set_role', role: 'department_head', title: '组织部部长' },
            { account_id: 'mei', action: 'set_role', role: 'member' },
        ],
    });

    await lin.getByRole('button', { name: /移出/ }).click();
    await editor.getByRole('button', { name: '下一步' }).click();
    await expect(editor).toContainText(/保留账号和学习记录/);
    expect(api['patches']).toHaveLength(2);
    await editor.getByRole('button', { name: '确认提交' }).click();
    await expect.poll(() => api['reads']).toContain(NEXT_REVISIONS[2]);
    await expect(lin).toHaveCount(0);
    await expect(chen.getByRole('cell').nth(3)).toHaveText('组织部 · 部长');
    expect(api['patches']).toHaveLength(3);
    expect(api['patches'][2]).toEqual({
        expected_revision: NEXT_REVISIONS[1],
        changes: [{ account_id: 'lin', action: 'remove' }],
    });
});

test('普通管理员可以查看部门名单，部门写入口不可用', async ({ page }) => {
    const api = await mockOrganizations(page, { admin: true });

    await openDepartment(page);
    const mei = page.getByRole('row').filter({ hasText: '示例梅' });

    await expect(mei.getByRole('button', { name: /详情/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /添加.*成员|设职|设置职务|移出/ })).toHaveCount(0);
    expect(api['patches']).toEqual([]);
});

test('部门仅剩一人时超管不能将其移出', async ({ page }) => {
    const api = await mockOrganizations(page, { solo: true });

    await openDepartment(page);
    const mei = page.getByRole('row').filter({ hasText: '示例梅' });

    await expect(mei.getByRole('button', { name: /移出/ })).toBeDisabled();
    expect(api['patches']).toEqual([]);
});
