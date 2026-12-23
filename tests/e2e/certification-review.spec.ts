// 用合成申请核对详情、复核弹窗和终审写入，所有请求只走隔离路由。
import { expect, test, type Page, type Route } from '@playwright/test';

const api = '/api/auth/certification/';
const first = {
    application_id: 'review-1',
    account_id: 'student-1',
    name: '示例学员甲',
    school: null,
    level: '初阶',
    submitted_at_ms: 1700000000000,
    status: 'minister_approved',
    stage: 'admin_review',
};
const second = { ...first, application_id: 'review-2', account_id: 'student-2', name: '示例学员乙' };
const missing = { material_status: 'association_unavailable', material_refs: null };
const linked = {
    ...first,
    material_status: 'linked',
    material_refs: [{ course_id: 'course-1', submission_id: 'work-1' }],
    department_review: null,
    admin_review: null,
    final_review_audit: null,
    rejection: null,
    previous_application_id: null,
};
const other = { ...linked, ...second, ...missing };
const receipt = {
    application_id: first['application_id'],
    action: 'approve',
    status: 'processing',
    reviewed_at_ms: 1700000001000,
    reviewer_name: '示例管理员',
    reviewer_id: 'admin-1',
};

type Respond = (route: Route, attempt: number) => Promise<void>;

async function prepare(page: Page, onRead?: Respond, onWrite?: Respond) {
    const errors: string[] = [];
    const reads: string[] = [];
    const writes: { pathname: string; body: unknown }[] = [];
    const lists: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', (route) => {
        const request = route.request();
        const { pathname, searchParams } = new URL(request.url());

        if (request.method() !== 'GET') {
            expect(request.method()).toBe('POST');
            writes.push({ pathname, body: request.postDataJSON() });
            if (onWrite) return onWrite(route, writes.length);
            return route.fulfill({ json: { items: [receipt] } });
        }

        if (pathname === '/api/auth/me') {
            return route.fulfill({
                json: {
                    role: 'admin',
                    id: 'admin-1',
                    name: '示例管理员',
                    write_capabilities: { certification_write: true },
                },
            });
        }

        if (pathname === '/api/auth/overview') return route.fulfill({ json: {} });
        if (pathname === api + 'applications') {
            const isCount = searchParams.get('limit') === '1';
            const items = isCount ? [first] : [first, second];

            if (!isCount) lists.push(pathname);
            return route.fulfill({ json: { items, pending_total: 2, total: 2, next_offset: isCount ? 1 : null } });
        }

        if (pathname === api + 'applications/review-1') {
            reads.push(pathname);
            return onRead ? onRead(route, reads.length) : route.fulfill({ json: linked });
        }

        if (pathname === api + 'applications/review-2') return route.fulfill({ json: other });
        return route.fulfill({ status: 404, json: { detail: '未配置的合成请求' } });
    });
    await page.goto('/certifications');
    const list = page.getByRole('region', { name: '工程师认定申请' });
    const detail = page.getByRole('region', { name: '认定申请详情' });
    const approve = detail.getByRole('button', { name: '最终审核' });
    const dialog = page.getByRole('dialog', { name: '核对终审操作' });
    const confirm = dialog.getByRole('button', { name: '确认提交' });
    const open = () =>
        list.getByRole('row').filter({ hasText: first['name'] }).getByRole('button', { name: '查看申请' }).click();

    await expect(list.getByRole('row')).toHaveCount(3, { timeout: 15000 });
    return { list, detail, approve, dialog, confirm, open, errors, reads, writes, lists };
}

test('申请详情错位不展示他人材料，手动重读后才能终审或退回', async ({ page }) => {
    const { detail, approve, open, reads, writes, errors } = await prepare(page, (route, attempt) =>
        route.fulfill({ json: attempt === 1 ? { ...linked, ...second } : linked }),
    );

    await open();
    const retry = detail.getByRole('button', { name: /重\s*试/ });

    await expect(retry).toBeVisible();
    await expect(detail).not.toContainText(second['name']);
    await expect(approve).toBeDisabled();
    await expect(detail.getByRole('button', { name: '退回补充' })).toBeDisabled();
    await retry.click();
    await expect(detail).toContainText('作业提交编号 work-1');
    await expect(approve).toBeEnabled();
    expect(reads).toHaveLength(2);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
});

test('终审复核在途与读取失败均不可提交，手动重试不丢审核理由', async ({ page }) => {
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    const { approve, dialog, confirm, open, writes, reads, errors } = await prepare(page, async (route, attempt) => {
        if (attempt === 2) {
            await pending;
            return route.fulfill({ status: 503, json: { detail: '暂时无法读取申请' } });
        }

        return route.fulfill({ json: linked });
    });

    await open();
    await approve.click();
    const reason = dialog.getByRole('textbox', { name: '审核理由' });

    await expect(dialog).toContainText('正在读取');
    await reason.fill('已核对汇报');
    try {
        await expect(confirm).toBeDisabled();
    } finally {
        release();
    }

    await expect(dialog).toContainText('暂时无法读取申请');
    await expect(confirm).toBeDisabled();
    expect(writes).toHaveLength(0);
    await dialog.getByRole('button', { name: /重\s*试/ }).click();
    await expect(dialog).toContainText('course-1 / work-1');
    await expect(reason).toHaveValue('已核对汇报');
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => reads.length).toBe(4);
    expect(writes).toHaveLength(1);
    expect(writes[0]['body']).toMatchObject({ items: [{ application_id: 'review-1', reason: '已核对汇报' }] });
    expect(errors).toEqual([]);
});

test('批量终审核对不把残缺关联算作通过，合法不可用的关联可核对', async ({ page }) => {
    const { list, writes, errors } = await prepare(page, (route, attempt) =>
        route.fulfill({ json: attempt === 1 ? { ...linked, material_refs: [] } : linked }),
    );
    const start = list.getByRole('button', { name: '批量确认' });
    const dialog = page.getByRole('dialog', { name: '核对最终认定' });
    const confirm = dialog.getByRole('button', { name: '最终确认' });

    await list.getByRole('checkbox', { name: '选择本页可终审申请' }).check();
    await start.click();
    await expect(dialog).toContainText('已选 2 条 · 可确认 1 条 · 不符合 1 条');
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('button', { name: '返回核对' }).click();
    await start.click();
    await expect(dialog).toContainText('已选 2 条 · 可确认 2 条 · 不符合 0 条');
    await expect(confirm).toBeEnabled();
    expect(writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test('浏览器离开申请再返回时不恢复先前打开的终审窗口', async ({ page }) => {
    const { open, approve, list, detail, dialog, confirm, errors, writes } = await prepare(page);

    await open();
    await approve.click();
    await expect(confirm).toBeEnabled();
    await dialog.getByRole('textbox', { name: '审核理由' }).fill('上一轮理由');
    await page.goBack();
    await expect(list).toBeVisible();
    await expect(dialog).toBeHidden();
    await page.goForward();
    await expect(detail).toContainText('作业提交编号 work-1');
    await expect(dialog).toBeHidden();
    await approve.click();
    await expect(confirm).toBeEnabled();
    await expect(dialog.getByRole('textbox', { name: '审核理由' })).toHaveValue('');
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
});

test('复核不接受学员、等级或状态变化，明确无关联仍可审核', async ({ page }) => {
    const responses = [
        linked,
        { ...linked, account_id: second['account_id'] },
        { ...linked, level: '高阶' },
        { ...linked, status: 'passed', stage: 'completed' },
        { ...linked, stage: 'department_review' },
        { ...linked, ...missing, course_evidence: null },
    ];
    const { open, approve, dialog, confirm, writes, errors } = await prepare(page, (route, attempt) =>
        route.fulfill({ json: responses[attempt - 1] }),
    );

    await open();
    await approve.click();
    const retry = dialog.getByRole('button', { name: /重\s*试/ });

    for (const attempt of [2, 3, 4, 5]) {
        await expect(dialog).toContainText(attempt <= 3 ? '申请信息已变化或不完整' : '当前状态不符合终审条件');
        await expect(dialog).not.toContainText('work-1');
        await expect(confirm).toBeDisabled();
        const response = page.waitForResponse((r) => r.url().endsWith('applications/review-1'));

        await retry.click();
        await response;
    }

    await expect(dialog).toContainText('暂无可用材料关联');
    await expect(confirm).toBeEnabled();
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
});

test('材料字段缺失、损坏或与声明相悖时不渲染，重试可恢复', async ({ page }) => {
    const invalid = [
        { ...linked, material_status: undefined },
        { ...linked, material_refs: null },
        { ...linked, material_refs: [null] },
        { ...linked, material_refs: [{ course_id: 'course-1', submission_id: '  ' }] },
        { ...linked, material_status: 'association_unavailable' },
        { ...linked, course_evidence: [null] },
        { ...linked, course_evidence: { course_name: '非列表' } },
        { ...linked, department_review: { reviewer_name: {} } },
        { ...linked, final_review_audit: { supplement_items: [null] } },
        null,
    ];
    const { open, detail, approve, errors, writes, reads } = await prepare(page, (route, attempt) => {
        if (attempt > invalid.length) return route.fulfill({ json: linked });
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(invalid[attempt - 1]) });
    });

    await open();
    const retry = detail.getByRole('button', { name: /重\s*试/ });

    for (const _ of invalid) {
        await expect(retry).toBeVisible();
        await expect(approve).toBeDisabled();
        await expect(detail).not.toContainText('work-1');
        const response = page.waitForResponse((r) => r.url().endsWith('applications/review-1'));

        await retry.click();
        await response;
    }

    await expect(detail).toContainText('work-1');
    await expect(approve).toBeEnabled();
    expect(reads).toHaveLength(invalid.length + 1);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
});

async function openReturn(page: Page, onWrite: Respond, onRead?: Respond) {
    const view = await prepare(page, onRead, onWrite);
    const { open, detail, dialog } = view;

    await open();
    await detail.getByRole('button', { name: '退回补充' }).click();
    await dialog.getByRole('combobox', { name: '补充项' }).selectOption('report');
    await dialog.getByRole('textbox', { name: '补充要求' }).fill('请补交报告');
    await dialog.getByRole('textbox', { name: '审核理由' }).fill('报告缺少签名');
    return view;
}

const returned = { ...receipt, action: 'return', status: 'rejected' };
const approved = { ...linked, status: 'processing', stage: 'admin_review' };
const nextReceipt = { ...receipt, application_id: second['application_id'] };

test('退回补充缺失回执时保留表单并阻止重发，关闭只回读', async ({ page }) => {
    const { dialog, confirm, detail, reads, writes, errors } = await openReturn(page, (route) =>
        route.fulfill({ status: 200, body: '' }),
    );

    await confirm.click();
    await expect(dialog).toContainText('结果待核对');
    await expect(dialog.getByRole('textbox', { name: '补充要求' })).toHaveValue('请补交报告');
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('button', { name: /取\s*消/ }).click();
    await expect.poll(() => reads.length).toBe(2);
    await expect(detail).not.toContainText('已收到终审回执');
    expect(writes).toHaveLength(1);
    expect(errors).toEqual([]);
});

test('单条终审连接中断不允许原窗口重发，关闭回读最新结果', async ({ page }) => {
    const { open, approve, dialog, confirm, detail, reads, writes, errors } = await prepare(
        page,
        (route, n) => route.fulfill({ json: n > 2 ? approved : linked }),
        (route) => route.abort('connectionreset'),
    );

    await open();
    await approve.click();
    await confirm.click();
    await expect(dialog).toContainText('结果待核对');
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(detail).toContainText('待签发');
    await expect(approve).toBeDisabled();
    expect(reads).toHaveLength(3);
    expect(writes).toHaveLength(1);
    expect(errors).toEqual([]);
});

async function openBatch(page: Page, onWrite: Respond) {
    const view = await prepare(page, undefined, onWrite);
    const { list } = view;

    await list.getByRole('checkbox', { name: '选择本页可终审申请' }).check();
    await list.getByRole('button', { name: '批量确认' }).click();
    const dialog = page.getByRole('dialog', { name: '核对最终认定' });
    const confirm = dialog.getByRole('button', { name: '最终确认' });

    await expect(confirm).toBeEnabled();
    return { ...view, dialog, confirm };
}

for (const [name, items] of [
    ['缺项', [receipt]],
    ['乱序', [nextReceipt, receipt]],
    ['重复', [receipt, receipt]],
    ['动作不符', [returned, nextReceipt]],
    ['缺审核人', [{ ...receipt, reviewer_id: undefined }, nextReceipt]],
    ['错误状态', [receipt, { ...nextReceipt, status: 'rejected' }]],
    ['非法失败项', [receipt, { application_id: 'review-2', status_code: 503, detail: '不可用' }]],
] as const) {
    test('批量终审回执' + name + '时整批待核对，关闭后只重读一次', async ({ page }) => {
        const { dialog, confirm, list, writes, lists, errors } = await openBatch(page, (route) =>
            route.fulfill({ json: { items } }),
        );
        const initial = lists.length;

        await confirm.click();
        await expect(dialog).toContainText('结果待核对');
        await expect(confirm).toBeDisabled();
        await dialog.getByRole('button', { name: '返回核对' }).click();
        await expect.poll(() => lists.length).toBe(initial + 1);
        await expect(list).not.toContainText('已收到终审回执');
        await expect(list).not.toContainText('review-1 · 待签发');
        expect(writes).toHaveLength(1);
        expect(errors).toEqual([]);
    });
}

test('退回补充遇到 422 保留理由，只在修正后按原申请再提交', async ({ page }) => {
    const rejected = {
        ...linked,
        stage: 'completed',
        status: 'rejected',
        final_review_audit: {
            action: 'return',
            from_status: 'minister_approved',
            to_status: 'rejected',
            reviewer_id: returned['reviewer_id'],
            reviewer_name: returned['reviewer_name'],
            reviewed_at_ms: returned['reviewed_at_ms'],
            reason: '报告缺少签名',
            supplement_items: [{ field: 'report', description: '请补交已签名报告' }],
        },
    };
    const { dialog, confirm, detail, reads, writes, errors } = await openReturn(
        page,
        (route, n) =>
            n === 1
                ? route.fulfill({ status: 422, json: { detail: '请核对补充项说明' } })
                : route.fulfill({ json: returned }),
        (route, n) => route.fulfill({ json: n === 1 ? linked : rejected }),
    );

    await confirm.click();
    await expect(dialog).toContainText('请核对补充项说明');
    await expect(dialog.getByRole('textbox', { name: '审核理由' })).toHaveValue('报告缺少签名');
    await expect(confirm).toBeEnabled();
    expect(reads).toHaveLength(1);
    expect(writes).toHaveLength(1);
    await dialog.getByRole('textbox', { name: '补充要求' }).fill('  请补交已签名报告  ');
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(detail).toContainText('请补交已签名报告');
    await expect(detail.getByRole('button', { name: '退回补充' })).toBeDisabled();
    expect(reads).toHaveLength(2);
    expect(writes).toEqual(
        ['请补交报告', '请补交已签名报告'].map((description) => ({
            pathname: api + 'applications/review-1/returns',
            body: {
                expected_status: 'minister_approved',
                reason: '报告缺少签名',
                stage: 'admin_review',
                supplement_items: [{ field: 'report', description }],
            },
        })),
    );
    expect(errors).toEqual([]);
});

test('单条终审已确认但回读失败，重试只读详情且保留回执', async ({ page }) => {
    const { open, approve, dialog, confirm, detail, reads, writes, errors } = await prepare(page, (route, n) => {
        if (n === 3) return route.fulfill({ status: 503, json: { detail: '详情暂时不可用' } });
        return route.fulfill({ json: n > 3 ? approved : linked });
    });

    await open();
    await approve.click();
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(detail).toContainText('详情暂时不可用');
    await expect(detail).toContainText('review-1 · 待签发');
    await expect(approve).toBeDisabled();
    await detail.getByRole('button', { name: /重\s*试/ }).click();
    await expect(detail.getByRole('complementary')).toContainText('待签发');
    await expect(detail).toContainText('review-1 · 待签发');
    await expect(approve).toBeDisabled();
    expect(reads).toHaveLength(4);
    expect(writes).toHaveLength(1);
    expect(errors).toEqual([]);
});

test('批量部分成功后仅保留失败项，重新核对后不重发已成功项', async ({ page }) => {
    const failure = { application_id: second['application_id'], status_code: 409, detail: '请核对第二份申请' };
    const { list, dialog, confirm, writes, errors } = await openBatch(page, (route, n) =>
        route.fulfill({ json: { items: n === 1 ? [receipt, failure] : [nextReceipt] } }),
    );

    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(list).toContainText('review-1 · 待签发');
    await expect(list).toContainText('review-2 · 请核对第二份申请');
    await expect(list.getByRole('checkbox', { name: '选择申请 review-1' })).not.toBeChecked();
    await expect(list.getByRole('checkbox', { name: '选择申请 review-2' })).toBeChecked();
    await list.getByRole('button', { name: '批量确认' }).click();
    await expect(dialog).toContainText('已选 1 条 · 可确认 1 条 · 不符合 0 条');
    await confirm.click();
    await expect(list).toContainText('review-2 · 待签发');
    await expect(list.getByRole('checkbox', { name: '选择申请 review-2' })).not.toBeChecked();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ pathname: api + 'reviews', body: { items: [{ application_id: 'review-2' }] } });
    expect(errors).toEqual([]);
});

test('提交在途不能重复操作，浏览器切换申请后迟到回执不会串到新详情', async ({ page }) => {
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    const { open, approve, dialog, confirm, list, detail, writes, errors } = await prepare(
        page,
        undefined,
        async (route) => {
            await pending;
            await route.fulfill({ json: { items: [receipt] } });
        },
    );

    await open();
    await approve.click();
    await confirm.click();
    try {
        await expect.poll(() => writes.length).toBe(1);
        await expect(confirm).toBeDisabled();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeVisible();
        await page.goBack();
        await expect(list).toBeVisible();
        await list
            .getByRole('row')
            .filter({ hasText: second['name'] })
            .getByRole('button', { name: '查看申请' })
            .click();
        await expect(detail).toContainText('review-2');
        await expect(approve).toBeDisabled();
    } finally {
        release();
    }

    await expect(approve).toBeEnabled();
    await expect(detail).toContainText('review-2');
    await expect(detail).not.toContainText('review-1');
    await expect(detail).not.toContainText('已收到终审回执');
    expect(writes).toHaveLength(1);
    expect(errors).toEqual([]);
});
