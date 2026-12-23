// 模拟通知选人、发送前预览和回执，验证离开页面只取消失效的查询。
import { expect, test, type Page } from './isolatedTest';

const actor = {
    id: 'operator',
    name: '样例管理员',
    role: 'super_admin',
    avatar_file_id: null,
    write_capabilities: { business_admin: true, notification_write: true },
};
const recipient = { account_id: 'u1', name: '成员一' };
const member = { ...recipient, username: 'user1', roles: ['student'], association_status: 'in_association' };
const previewPath = '**/api/auth/notifications/recipients/preview';
const sendPath = '**/api/auth/notifications';
const preview = { recipients: [recipient], recipient_count: 1, unreachable_account_ids: [] };
const firstPaint = { timeout: 15_000 };

test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: actor }));
    await page.route('**/api/auth/overview', (route) =>
        route.fulfill({ json: { school: null, camp_year: null, members: 1, schools: 1, unavailable: [] } }),
    );
});

test.afterEach(async ({ page }) => {
    expect(await page.pageErrors()).toEqual([]);
});

async function openDraft(page: Page, individual = false) {
    const compose = page.getByRole('region', { name: '编辑通知' });

    await page.goto('/notices');
    await compose.getByLabel('通知标题').fill('隔离通知', firstPaint);
    await compose.getByLabel('通知正文').fill('测试正文');
    await compose.getByRole('button', { name: '选择对象' }).click();
    const dialog = page.getByRole('dialog', { name: '选择通知接收对象' });
    if (individual) {
        await dialog.getByRole('checkbox', { name: '指定个人' }).check();
        await dialog.getByRole('button', { name: '从成员名单选择' }).click();
        const list = page.getByRole('dialog', { name: /选择人员/ });
        await list.getByText('成员一', { exact: true }).click();
        await list.getByText('成员二', { exact: true }).click();
        await list.getByRole('button', { name: '确认选择' }).click();
    } else await dialog.getByRole('checkbox', { name: '全部学员' }).check();
    await dialog.getByRole('button', { name: '确认选择' }).click();
    return compose.getByRole('button', { name: '发送通知', exact: true });
}

for (const phase of ['核对账号', '弹窗试算', '发送前预览', '取消选择']) {
    test('通知查询取消：' + phase, async ({ page }) => {
        const release = Promise.withResolvers<void>();
        const isLookup = phase === '核对账号';
        const isPicker = phase !== '发送前预览';
        const picker = page.getByRole('dialog', { name: '选择通知接收对象' });
        const queries: string[] = [];
        let writes = 0;

        await page.route('**/api/auth/members?*', async (route) => {
            const url = new URL(route.request().url());
            const term = isLookup && url.searchParams.get('limit') === '100' ? '名单' : null;

            expect(route.request().method()).toBe('GET');
            if (term) {
                queries.push(term);
                await release.promise;
            }

            await route.fulfill({ json: { items: [member], matched_count: 1, next_offset: null } });
        });
        await page.route(previewPath, async (route) => {
            expect(route.request().method()).toBe('POST');
            expect(route.request().postDataJSON()).toEqual({ account_ids: ['u1'], roles: [], department: null });
            if (!isPicker && !queries.length) {
                queries.push('选人');
                return route.fulfill({ json: preview });
            }
            queries.push('试算');
            await release.promise;
            await route.fulfill({ json: preview });
        });
        await page.route(sendPath, (route) => {
            writes += 1;
            return route.abort();
        });

        try {
            // 从成员管理进入，弹窗遮住菜单时仍可用浏览器返回触发同文档卸载。
            await page.goto('/people/members');
            const origin = await page.evaluate(() => performance.timeOrigin);
            const menu = page.getByRole('menuitem', { name: /消息通知$/ });

            await menu.click(firstPaint);
            const compose = page.getByRole('region', { name: '编辑通知' });

            if (!isPicker) {
                await compose.getByRole('button', { name: '选择对象' }).click();
                await picker.getByRole('checkbox', { name: '全部学员' }).check();
                await picker.getByRole('button', { name: '确认选择' }).click();
            }
            const pending = page.waitForRequest(isLookup ? '**/api/auth/members?limit=100&offset=0' : previewPath);
            if (isPicker) {
                await compose.getByRole('button', { name: '选择对象' }).click();
                if (!isLookup) await picker.getByRole('checkbox', { name: '全部学员' }).check();
            } else await compose.getByRole('button', { name: '发送通知' }).click();

            const request = await pending;

            expect(request.failure()).toBeNull();
            if (phase === '取消选择') {
                await picker.getByRole('button', { name: /^取\s*消$/ }).click();
                await expect(picker).toBeHidden();
                await expect(compose).toBeVisible();
            } else {
                await page.goBack();
                await expect(page).toHaveURL(/people\/members/);
                await expect(compose).toBeHidden();
            }

            expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
            await expect.poll(() => request.failure()?.errorText).toContain('ERR_ABORTED');
            expect(queries).toEqual(isLookup ? ['名单'] : isPicker ? ['试算'] : ['选人', '试算']);
            expect(writes).toBe(0);
        } finally {
            release.resolve();
        }
    });
}

const notification = {
    id: 'msg_example',
    title: '隔离通知',
    content: '测试正文',
    kind: 'notification',
    deadline_at: null,
    sender_id: actor['id'],
    sent_at: 1_790_000_000_000,
    status: 'sent',
    recipient_count: 1,
    read_count: 0,
    deleted_count: 0,
    unreachable_count: 0,
};
const success = { notification, unreachable_account_ids: [] };
const historyPath = '**/api/auth/notifications?*';
const historyPage = { items: [notification], next_offset: null };

async function prepareSend(page: Page) {
    await page.route('**/api/auth/members?*', (route) =>
        route.fulfill({ json: { items: [member], matched_count: 1, next_offset: null } }),
    );
    await page.route(previewPath, (route) => route.fulfill({ json: preview }));
    const send = await openDraft(page);

    await send.click();
    await expect(page.getByRole('heading', { name: '确认接收人 · 1 人' })).toBeVisible();
    return page.getByRole('button', { name: '确认发送' });
}

function readDraft(body: Record<string, unknown>) {
    expect(body).toEqual({
        title: notification['title'],
        content: notification['content'],
        kind: notification['kind'],
        deadline_at: null,
        audience: { account_ids: ['u1'], roles: [], department: null },
        idempotency_key: expect.stringMatching(/^.{1,128}$/),
    });
    return body['idempotency_key'];
}

test('通知发送双击只提交一次，成功后历史读取失败仅重读历史', async ({ page }) => {
    const release = Promise.withResolvers<void>();
    let writes = 0;
    let reads = 0;

    await page.route(sendPath, async (route) => {
        writes++;
        expect(route.request().method()).toBe('POST');
        readDraft(route.request().postDataJSON());
        await release.promise;
        await route.fulfill({ status: 201, json: success });
    });
    await page.route(historyPath, (route) => {
        expect(route.request().method()).toBe('GET');
        reads++;
        if (reads === 1) return route.fulfill({ status: 503, json: { detail: '历史暂不可用' } });
        return route.fulfill({ json: historyPage });
    });
    const confirm = await prepareSend(page);

    try {
        await confirm.dblclick();
        await expect(confirm).toBeDisabled();
        await expect.poll(() => writes).toBe(1);
        expect(reads).toBe(0);
    } finally {
        release.resolve();
    }

    await expect(page.locator('p.eng-status[role=status]')).toContainText('已发送 · 站内收件 1 人');
    const history = page.getByRole('region', { name: '通知历史', exact: true });
    await expect(history.getByRole('alert')).toContainText('历史暂不可用');
    await page.getByRole('button', { name: '刷新记录' }).click();
    await expect(page.getByRole('row', { name: /隔离通知/ })).toContainText('实发 1 人');
    expect([writes, reads]).toEqual([1, 2]);
});

for (const issue of ['连接中断', '缺失不可达名单', '缺失消息标识', '非约定成功状态', '服务异常']) {
    test('通知发送结果未知：' + issue + '，先查历史再由用户原键重试', async ({ page }) => {
        const keys: unknown[] = [];
        const events: string[] = [];
        const tabs = page.getByRole('navigation', { name: '消息通知视图' });

        await page.route(sendPath, (route) => {
            expect(route.request().method()).toBe('POST');
            events.push('发送');
            keys.push(readDraft(route.request().postDataJSON()));
            if (keys.length > 1) return route.fulfill({ status: 201, json: success });
            if (issue === '连接中断') return route.abort('connectionreset');
            if (issue === '缺失不可达名单') return route.fulfill({ status: 201, json: { notification } });
            if (issue === '缺失消息标识') {
                const invalid = { ...success, notification: { ...notification, id: '' } };

                return route.fulfill({ status: 201, json: invalid });
            }
            if (issue === '非约定成功状态') return route.fulfill({ status: 200, json: success });
            return route.fulfill({ status: 503, json: { detail: '服务暂不可用' } });
        });
        await page.route(historyPath, (route) => {
            expect(route.request().method()).toBe('GET');
            const url = new URL(route.request().url());

            expect(Object.fromEntries(url.searchParams)).toEqual({ offset: '0', limit: '20' });
            events.push('历史');
            // 同标题和正文不能证明本次发送成功，历史接口不返回幂等键。
            return route.fulfill({ json: historyPage });
        });
        const confirm = await prepareSend(page);

        await confirm.click();
        await expect(page.locator('p.eng-status[role=status]')).toContainText('先核对通知历史');
        await expect(page.getByRole('row', { name: /隔离通知/ })).toBeVisible();
        expect(events).toEqual(['发送', '历史']);
        await tabs.getByRole('button', { name: '发送通知' }).click();
        await expect(page.getByLabel('通知标题')).toHaveValue(notification['title']);
        await expect(page.getByLabel('通知正文')).toHaveValue(notification['content']);
        await expect(page.getByRole('region', { name: '编辑通知' })).toContainText('成员一');
        await confirm.click();
        await expect(page.locator('p.eng-status[role=status]')).toContainText('已发送 · 站内收件 1 人');
        await expect(page.getByRole('row', { name: /隔离通知/ })).toBeVisible();
        expect(events).toEqual(['发送', '历史', '发送', '历史']);
        expect(keys[1]).toBe(keys[0]);
    });
}

for (const status of [403, 409, 422]) {
    test('通知明确拒绝 ' + status + ' 保留草稿，修改并重新预览后用新键发送', async ({ page }) => {
        const keys: string[] = [];
        const detail = { 403: '权限不足', 409: '幂等冲突', 422: '没有可达接收者' }[status];
        const nextTitle = '修改后的通知';
        const updated = { ...notification, title: nextTitle };
        let reads = 0;

        await page.route(sendPath, (route) => {
            const draft = route.request().postDataJSON();

            keys.push(draft['idempotency_key']);
            if (keys.length === 1) return route.fulfill({ status, json: { detail } });
            expect(draft['title']).toBe(nextTitle);
            return route.fulfill({ status: 201, json: { ...success, notification: updated } });
        });
        await page.route(historyPath, (route) => {
            reads++;
            return route.fulfill({ json: { items: [updated], next_offset: null } });
        });
        const confirm = await prepareSend(page);
        const message = page.locator('p.eng-status[role=status]');
        const title = page.getByLabel('通知标题');

        await confirm.click();
        await expect(message).toContainText(status + ' · ' + detail);
        await expect(message).not.toContainText('结果不明');
        await expect(title).toHaveValue(notification['title']);
        await expect(page.getByLabel('通知正文')).toHaveValue(notification['content']);
        expect([reads, keys.length]).toEqual([0, 1]);
        await title.fill(nextTitle);
        await expect(confirm).toBeHidden();
        const compose = page.getByRole('region', { name: '编辑通知' });

        await compose.getByRole('button', { name: '发送通知' }).click();
        await confirm.click();
        await expect(page.getByRole('row', { name: /修改后的通知/ })).toBeVisible();
        expect([reads, keys.length]).toEqual([1, 2]);
        expect(keys[1]).toBeTruthy();
        expect(keys[1]).not.toBe(keys[0]);
    });
}

test('通知部分发送按实际回执计数，保留不可达账号和历史', async ({ page }) => {
    const other = {
        account_id: 'u2',
        name: '成员二',
        username: 'user2',
        roles: ['student'],
        association_status: 'in_association',
    };
    const recipients = [recipient, { account_id: other['account_id'], name: other['name'] }];
    const partial = { ...notification, status: 'partially_sent', unreachable_count: 1 };
    const audience = { account_ids: ['u1', 'u2'], roles: [], department: null };
    let writes = 0;

    await page.route('**/api/auth/members?*', (route) =>
        route.fulfill({ json: { items: [member, other], matched_count: 2, next_offset: null } }),
    );
    await page.route(previewPath, (route) => {
        expect(route.request().postDataJSON()).toEqual(audience);
        return route.fulfill({ json: { ...preview, recipients, recipient_count: 2 } });
    });
    await page.route(sendPath, (route) => {
        writes++;
        expect(route.request().postDataJSON()['audience']).toEqual(audience);
        return route.fulfill({ status: 201, json: { notification: partial, unreachable_account_ids: ['u2'] } });
    });
    await page.route(historyPath, (route) => route.fulfill({ json: { items: [partial], next_offset: null } }));
    const send = await openDraft(page, true);
    await send.click();
    await expect(page.getByRole('heading', { name: '确认接收人 · 2 人' })).toBeVisible();
    await page.getByRole('button', { name: '确认发送' }).click();
    await expect(page.locator('p.eng-status[role=status]')).toContainText('部分发送 · 站内收件 1 人。不可达：u2');
    await expect(page.getByRole('row', { name: /隔离通知/ })).toContainText('实发 1 人');
    expect(writes).toBe(1);
});
