// 验证认定申请表头筛选、选择资格和证书导航，并保留合成数据截图。
import { expect, test } from '@playwright/test';

const api = '/api/auth/certification/';
const seed = { school: '示例大学', level: '高阶', submitted_at_ms: Date.UTC(2026, 10, 6) };
const history = {
    department_review: null,
    admin_review: null,
    final_review_audit: null,
    rejection: null,
    previous_application_id: null,
    material_status: 'association_unavailable',
    material_refs: null,
};
const records = [
    {
        ...seed,
        application_id: 'sample-1',
        account_id: 'demo-01',
        name: '示例学员甲',
        stage: 'admin_review',
        status: 'minister_approved',
    },
    {
        ...seed,
        application_id: 'sample-2',
        account_id: 'demo-02',
        name: '示例学员乙',
        stage: 'completed',
        status: 'passed',
        school: '样例理工学院',
        level: '中阶',
    },
    {
        ...seed,
        application_id: 'sample-3',
        account_id: 'demo-03',
        name: '示例学员丙',
        stage: 'completed',
        status: 'rejected',
        level: '初阶',
    },
];

test('认定列表按契约筛选，并从获证记录打开对应的证书', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const errors: string[] = [];
    const requests: URL[] = [];
    let pendingUnavailable = true;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        requests.push(url);
        if (url.pathname === '/api/auth/me') {
            return route.fulfill({
                json: {
                    id: 'demo-admin',
                    role: 'admin',
                    name: '样例管理员',
                    write_capabilities: { certification_write: true },
                },
            });
        }
        if (url.pathname === '/api/auth/members')
            return route.fulfill({
                json: {
                    items: records.map((r) => ({ account_id: r.account_id, department: '组织部' })),
                    next_offset: null,
                },
            });
        if (url.pathname === '/api/auth/library/files')
            return route.fulfill({ json: { items: [], next_offset: null } });
        if (url.pathname === '/api/auth/overview') {
            return route.fulfill({ json: { certifications: { 初阶: 0, 中阶: 1, 高阶: 0, 卓越: 0 } } });
        }
        if (url.pathname === api + 'applications') {
            if (url.searchParams.get('limit') === '1') {
                if (pendingUnavailable) {
                    return route.fulfill({ status: 503, json: { detail: '统计读取失败' } });
                }
                return route.fulfill({ json: { items: [], total: 0, pending_total: 0, next_offset: null } });
            }
            const keys = ['school', 'level', 'status', 'stage'] as const;
            const items = records.filter(
                (record) =>
                    keys.every((key) => !url.searchParams.has(key) || url.searchParams.get(key) === record[key]) &&
                    record.name.includes(url.searchParams.get('q') ?? ''),
            );
            return route.fulfill({ json: { items, total: items.length, pending_total: 1, next_offset: null } });
        }
        if (url.pathname === api + 'applications/sample-1') {
            return route.fulfill({
                json: {
                    ...records[0],
                    ...history,
                    department_review: { reviewer_id: 'reviewer', reviewer_name: '示例审核员', at_ms: null },
                    course_evidence: [
                        {
                            course_name: 'C语言',
                            learning_status: '已确认完成',
                            report_result: '汇报通过',
                            report_reviewer: '示例汇报助教',
                            teaching_assistant: null,
                            qualification: '已达标',
                        },
                    ],
                },
            });
        }
        if (url.pathname === api + 'certificates') {
            return route.fulfill({
                json: {
                    next_offset: null,
                    items: [
                        { certificate_id: 'demo-cert', account_id: 'demo-02', name: '示例学员乙', level: '中阶' },
                        { certificate_id: 'wrong-user', account_id: 'demo-03', name: '其他人', level: '中阶' },
                        { certificate_id: 'wrong-level', account_id: 'demo-02', name: '示例学员乙', level: '初阶' },
                    ],
                },
            });
        }
        return route.fulfill({ status: 404, json: { detail: '测试未配置此接口' } });
    });
    await page.goto('/certifications');
    const list = page.getByRole('region', { name: '工程师认定申请' });
    await expect(list.getByRole('row')).toHaveCount(4, { timeout: 15000 });
    const pages = list.getByRole('navigation', { name: '认定申请分页' });
    await expect(pages.getByRole('button', { name: '上一页' })).toBeDisabled();
    await expect(pages.getByRole('button', { name: '下一页' })).toBeDisabled();
    await expect(pages.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page');
    const pendingCard = page.getByRole('article', { name: '待确认申请数' });
    await expect(pendingCard).toContainText('读取失败');
    pendingUnavailable = false;
    await pendingCard.getByRole('button', { name: '重试待确认统计' }).click();
    await expect(pendingCard).toContainText('0 条');
    const search = list.getByRole('textbox', { name: '搜索认定申请' });
    await search.fill('示例学员甲');
    await expect(list.getByRole('row')).toHaveCount(2);
    expect(requests.some((url) => url.searchParams.get('q') === '示例学员甲')).toBe(true);
    await expect(pendingCard).toContainText('0 条');
    await search.clear();
    await expect(list.getByRole('row')).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath('certification-list.png'), animations: 'disabled' });

    const filter = (name: string) => list.getByRole('button', { name: name + '筛选' });
    await filter('所属部门').click();
    const choose = async (name: string, label: string) => {
        await page.getByRole('combobox', { name: name + '筛选', exact: true }).click();
        await page.locator('.ant-select-item-option-content:visible').filter({ hasText: label }).click();
    };
    await choose('所属部门', '组织部');
    await expect(list.getByRole('row')).toHaveCount(4);
    await list.getByRole('button', { name: '清空筛选' }).click();
    await filter('学校').click();
    await choose('学校', '示例大学');
    await expect(list.getByRole('row')).toHaveCount(3);
    await filter('等级').click();
    await choose('等级', '高阶');
    await expect(list.getByRole('row')).toHaveCount(2);
    await filter('审核结果').click();
    await choose('审核结果', '部长已通过');
    await choose('审核阶段', '后台终审');
    await expect(list.getByText('待管理员终审')).toBeVisible();
    expect(
        requests.some(
            (url) =>
                url.searchParams.get('school') === '示例大学' &&
                url.searchParams.get('level') === '高阶' &&
                url.searchParams.get('status') === 'minister_approved' &&
                url.searchParams.get('stage') === 'admin_review' &&
                url.searchParams.get('offset') === '0',
        ),
    ).toBe(true);

    await list.getByRole('button', { name: '清空筛选' }).click();
    await expect(list.getByRole('row')).toHaveCount(4);
    await list.getByRole('checkbox', { name: '选择本页可终审申请' }).check();
    await expect(list.getByText('已选 1 条')).toBeVisible();
    await expect(list.getByRole('button', { name: '批量确认' })).toBeEnabled();
    await expect(list.getByRole('button', { name: '核对驳回' })).toBeEnabled();
    const pending = list.getByRole('row').filter({ hasText: '示例学员甲' });
    await expect(pending.getByRole('button', { name: '查看证书' })).toBeDisabled();
    await pending.getByRole('button', { name: '查看申请' }).click();
    await expect(page.getByRole('region', { name: '认定申请详情' })).toContainText('示例审核员');
    const detailActions = await page.getByRole('button', { name: '返回申请列表' }).boundingBox();
    const detailCard = await page.getByRole('complementary', { name: '申请与审核信息' }).boundingBox();
    expect(detailActions!.y + detailActions!.height).toBeLessThan(detailCard!.y);
    const table = page.getByRole('table', { name: '本次申请的课程与大作业汇报' });
    await expect(table.getByRole('columnheader')).toHaveText([
        '课程',
        '学习完成情况',
        '汇报结果',
        '汇报审核助教',
        '授课助教',
        '课程达标',
    ]);
    const course = table.getByRole('row').filter({ hasText: 'C语言' });
    await expect(course.getByRole('cell')).toHaveText(['已确认完成', '汇报通过', '示例汇报助教', '—', '已达标']);
    await page.screenshot({ path: testInfo.outputPath('certification-detail.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '返回申请列表' }).click();
    await list.getByRole('row').filter({ hasText: '示例学员乙' }).getByRole('button', { name: '查看证书' }).click();
    await expect(page.getByRole('tab', { name: '证书管理' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('checkbox', { name: /demo-cert/ })).toBeVisible();
    // 证书管理按页读齐后在本地同时过滤账号与等级。
    expect(
        requests.some((url) => url.pathname === api + 'certificates' && url.searchParams.get('offset') === '0'),
    ).toBe(true);
    await expect(page.getByRole('checkbox', { name: /wrong-user|wrong-level/ })).toHaveCount(0);
    await page.getByRole('tab', { name: '认定申请' }).click();
    const exportList = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === api + 'certificates' && !url.searchParams.has('account_id');
    });
    await list.getByRole('button', { name: '批量导出证书' }).click();
    await page.getByText('颁发记录', { exact: true }).click();
    await exportList;
    await expect(page.getByRole('checkbox', { name: /wrong-user|wrong-level/ })).toHaveCount(2);
    await expect(page.getByRole('tab', { name: '证书管理' })).toHaveAttribute('aria-selected', 'true');
    expect(errors).toEqual([]);
});

test('批次核对期间和部分不符合时不能提交，重新核对后保留并发回执', async ({ page }, testInfo) => {
    const second = { ...records[0], application_id: 'sample-4', account_id: 'demo-04', name: '示例学员丁' };
    const third = { ...records[0], application_id: 'sample-5', account_id: 'demo-05', name: '示例学员戊' };
    const errors: string[] = [];
    const writes: unknown[] = [];
    let allowChecks = false;
    let releaseFirst: () => void = () => {};
    const firstRead = new Promise<void>((resolve) => {
        releaseFirst = resolve;
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/api/auth/me')
            return route.fulfill({
                json: {
                    id: 'demo-admin',
                    role: 'admin',
                    name: 'Demo',
                    write_capabilities: { certification_write: true },
                },
            });
        if (pathname === '/api/auth/overview') return route.fulfill({ json: {} });
        if (pathname === api + 'applications') {
            return route.fulfill({
                json: { items: [records[0], second, third], next_offset: null, total: 3, pending_total: 3 },
            });
        }
        if (pathname === api + 'applications/sample-1') {
            await firstRead;
            return route.fulfill({ json: { ...records[0], ...history } });
        }
        if (pathname === api + 'applications/sample-4') {
            return allowChecks
                ? route.fulfill({ json: { ...second, ...history } })
                : route.fulfill({ status: 503, json: {} });
        }
        if (pathname === api + 'applications/sample-5') {
            return route.fulfill({
                json: {
                    ...third,
                    ...history,
                    ...(allowChecks ? {} : { stage: 'department_review', status: 'submitted' }),
                },
            });
        }
        if (pathname === api + 'reviews') {
            writes.push(route.request().postDataJSON());
            const success = {
                action: 'approve',
                status: 'processing',
                reviewer_id: 'demo-admin',
                reviewer_name: 'Demo',
                reviewed_at_ms: Date.UTC(2026, 10, 7),
            };

            return route.fulfill({
                json: {
                    items: [
                        { application_id: 'sample-1', ...success },
                        { application_id: 'sample-4', status_code: 409, detail: '并发状态变化' },
                        { application_id: 'sample-5', ...success },
                    ],
                },
            });
        }
        return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/certifications');
    await page.getByRole('checkbox', { name: '选择本页可终审申请' }).check();
    await page.getByRole('button', { name: '批量确认' }).click();
    const dialog = page.getByRole('dialog', { name: '核对最终认定' });
    const confirm = dialog.getByRole('button', { name: '最终确认' });
    const reason = dialog.getByRole('textbox', { name: '审核理由（选填）' });
    await expect(reason).toBeHidden();
    await dialog.getByRole('button', { name: '填写审核理由（选填）' }).click();
    await expect(reason).toBeVisible();
    await dialog.getByRole('button', { name: '收起审核理由（选填）' }).click();
    await expect(reason).toBeHidden();
    await expect(dialog).toContainText('正在核对');
    await expect(confirm).toBeDisabled();
    releaseFirst();
    await expect(dialog).toContainText('已选 3 条 · 可确认 1 条 · 不符合 2 条');
    await expect(dialog).toContainText('读取申请详情失败');
    await expect(dialog).toContainText('当前状态不符合终审条件');
    await expect(confirm).toBeDisabled();
    expect(writes).toEqual([]);
    await dialog.getByRole('button', { name: '返回核对' }).click();
    await expect(page.getByText('已选 3 条', { exact: true })).toBeVisible();
    allowChecks = true;
    await page.getByRole('button', { name: '核对驳回' }).click();
    const rejection = page.getByRole('dialog', { name: '核对批量驳回' });
    await expect(rejection).toContainText('已选 3 条 · 可确认 3 条 · 不符合 0 条');
    const rejectionReason = rejection.getByRole('textbox', { name: '审核理由' });
    const reject = rejection.getByRole('button', { name: '确认驳回' });
    await expect(rejectionReason).toBeVisible();
    await expect(reject).toBeDisabled();
    await rejectionReason.fill('汇报材料需要补充');
    await expect(reject).toBeEnabled();
    await rejection.getByRole('button', { name: '返回核对' }).click();
    await page.getByRole('button', { name: '批量确认' }).click();
    await expect(reason).toBeHidden();
    await expect(dialog).toContainText('已选 3 条 · 可确认 3 条 · 不符合 0 条');
    await page.screenshot({ path: testInfo.outputPath('certification-review.png'), animations: 'disabled' });
    await confirm.click();
    await expect(page.getByText('sample-4 · 并发状态变化')).toBeVisible();
    expect(writes).toEqual([
        {
            items: ['sample-1', 'sample-4', 'sample-5'].map((id) => ({
                application_id: id,
                expected_status: 'minister_approved',
                stage: 'admin_review',
                decision: 'approve',
                reason: null,
            })),
        },
    ]);
    expect(errors).toEqual([]);
});

test('数字分页清除选择，清空筛选返回第一页', async ({ page }) => {
    const items = Array.from({ length: 21 }, (_, index) => ({ ...records[0], application_id: 'page-' + index }));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/auth/me')
            return route.fulfill({
                json: {
                    id: 'demo-admin',
                    role: 'admin',
                    name: 'Demo',
                    write_capabilities: { certification_write: true },
                },
            });
        if (url.pathname === '/api/auth/overview') return route.fulfill({ json: {} });
        if (url.pathname === api + 'applications') {
            const offset = Number(url.searchParams.get('offset'));
            return route.fulfill({
                json: {
                    items: items.slice(offset, offset + 20),
                    total: 21,
                    pending_total: 21,
                    next_offset: offset ? null : 20,
                },
            });
        }
        return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/certifications');
    const list = page.getByRole('region', { name: '工程师认定申请' });
    const pages = list.getByRole('navigation', { name: '认定申请分页' });
    await list.getByRole('textbox', { name: '搜索认定申请' }).fill('示例');
    await list.getByRole('checkbox', { name: '选择申请 page-0' }).check();
    await expect(list.getByText('已选 1 条')).toBeVisible();
    await pages.getByRole('button', { name: '第 2 页' }).click();
    await expect(pages.getByRole('button', { name: '第 2 页' })).toHaveAttribute('aria-current', 'page');
    await expect(list.getByText('已选 0 条')).toBeVisible();
    await list.getByRole('button', { name: '清空筛选' }).click();
    await expect(pages.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page');
    await expect(list.getByRole('textbox', { name: '搜索认定申请' })).toHaveValue('');
    await expect(list.getByRole('button', { name: /清除所选/ })).toHaveCount(0);
    await expect(list.getByText('21 条认定申请记录')).toHaveCount(0);
    const table = await list.locator('.cert-table-wrap').boundingBox();
    const pager = await pages.boundingBox();

    expect(table && pager).toBeTruthy();
    expect(table!.x + table!.width - pager!.x - pager!.width).toBeCloseTo(24, 0);
    const tabs = page.getByRole('tablist');
    await expect(tabs.getByRole('tab')).toHaveText(['认定申请', '证书管理', '人工授级']);
    const tabBounds = await tabs.boundingBox();
    const listBounds = await list.boundingBox();
    expect(tabBounds!.y + tabBounds!.height).toBeLessThanOrEqual(listBounds!.y);
});

test('认定搜索只改变筛选结果，待确认数不随搜索或清空变化', async ({ page }) => {
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());

        if (url.pathname === '/api/auth/me') {
            return route.fulfill({
                json: {
                    id: 'demo-admin',
                    role: 'admin',
                    name: '样例管理员',
                    write_capabilities: { certification_write: true },
                },
            });
        }
        if (url.pathname === '/api/auth/overview') return route.fulfill({ json: { certifications: null } });
        if (url.pathname !== api + 'applications') return route.fulfill({ status: 404 });

        const query = url.searchParams.get('q')?.toLowerCase();
        const filtered = records.filter((row) => !query || row['account_id'].includes(query));
        const limit = Number(url.searchParams.get('limit'));
        const items = filtered.slice(0, limit);
        const next = filtered.length > limit ? limit : null;

        return route.fulfill({ json: { items, total: filtered.length, pending_total: 1, next_offset: next } });
    });
    await page.goto('/certifications');
    const list = page.getByRole('region', { name: '工程师认定申请' });
    const pending = page.getByRole('article', { name: '待确认申请数' });
    const search = list.getByRole('textbox', { name: '搜索认定申请' });

    await expect(list).toContainText('筛选结果 3 条', { timeout: 15_000 });
    await expect(pending).toContainText('1 条');
    const request = page.waitForRequest((req) => new URL(req.url()).searchParams.get('q') === 'DEMO-02');

    await search.fill('  DEMO-02  ');
    expect((await request).method()).toBe('GET');
    await expect(list).toContainText('筛选结果 1 条');
    await expect(list).toContainText('示例学员乙');
    await expect(pending).toContainText('1 条');
    await list.getByRole('button', { name: '清空筛选' }).click();
    await expect(list).toContainText('筛选结果 3 条');
    await expect(pending).toContainText('1 条');
});

test('认定搜索尚未完成就清空时，等待本轮清单且不能操作旧申请', async ({ page }) => {
    const searchGate = Promise.withResolvers<void>();
    const listGate = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let waitingForClear = false;
    let reads = 0;
    await page.route('**/api/auth/members?*', (route) => route.fulfill({ json: { items: [], next_offset: null } }));

    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());

        if (url.pathname === '/api/auth/me') {
            return route.fulfill({
                json: {
                    id: 'demo-admin',
                    role: 'admin',
                    name: '样例管理员',
                    write_capabilities: { certification_write: true },
                },
            });
        }
        if (url.pathname === '/api/auth/overview') return route.fulfill({ json: { certifications: null } });
        if (url.pathname !== api + 'applications') return route.fulfill({ status: 404 });

        const first = { items: records, total: 3, pending_total: 1, next_offset: null };

        if (url.searchParams.get('limit') === '1') {
            return route.fulfill({ json: { ...first, items: [records[0]], next_offset: 1 } });
        }
        if (url.searchParams.has('q')) {
            await searchGate.promise;
            try {
                await route.fulfill({ json: { ...first, items: [records[1]], total: 1 } });
            } finally {
                finished.resolve();
            }
            return;
        }
        if (!waitingForClear) return route.fulfill({ json: first });
        reads++;
        await listGate.promise;
        const updated = { ...records[0], name: '新回读学员' };

        await route.fulfill({ json: { ...first, items: [updated, ...records.slice(1)] } });
    });
    try {
        await page.goto('/certifications');
        const list = page.getByRole('region', { name: '工程师认定申请' });
        const oldRow = list.getByRole('row', { name: /示例学员甲/ });
        const search = list.getByRole('textbox', { name: '搜索认定申请' });

        await expect(oldRow).toBeVisible({ timeout: 15_000 });
        const searching = page.waitForRequest((req) => new URL(req.url()).searchParams.get('q') === '乙');

        await search.fill('乙');
        const obsolete = await searching;
        waitingForClear = true;

        await list.getByRole('button', { name: '清空筛选' }).click();
        await expect.poll(() => reads).toBe(1);
        await expect(oldRow).toHaveCount(0);
        await expect(list).toContainText('筛选结果 — 条');
        await expect(list.getByRole('button', { name: '批量确认' })).toBeDisabled();
        await expect.poll(() => obsolete.failure()?.errorText).toContain('ERR_ABORTED');
        listGate.resolve();
        await expect(list).toContainText('新回读学员');
        searchGate.resolve();
        await finished.promise;
        await expect(list).toContainText('筛选结果 3 条');
        await expect(list).toContainText('新回读学员');
        await expect(oldRow).toHaveCount(0);
    } finally {
        listGate.resolve();
        searchGate.resolve();
    }
});
