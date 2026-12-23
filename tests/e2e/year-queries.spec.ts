// 验证首页、部门和座位表切回原范围时的等待状态，以及训练营年度的独立恢复。
import { expect, test, type Page, type Route } from './isolatedTest';

const api = '/api/auth/';
const room = { classroom_id: 'demo-room', name: '样例教室', has_layout: true };
const layoutPath = api + 'seating/classrooms/demo-room/layout';
const years = [2026, 2025];
const firstPaint = { timeout: 15_000 };

test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/me', (route) => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ json: { id: 'demo', name: '样例管理员', role: 'admin' } });
    });
});

test.afterEach(async ({ page }) => {
    expect(await page.pageErrors()).toEqual([]);
});

// 首次查询立即成功，切回后的读取由用例放行，最后才结束已取消的中间请求。
async function delayReads(page: Page, path: string, initialYear: string | null, values: unknown[]) {
    const middle = Promise.withResolvers<void>();
    const latest = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let reads = 0;

    await page.route(
        (url) => url.pathname === path,
        async (route) => {
            const request = route.request();
            const query = new URL(request.url()).searchParams;
            const year = query.get('camp_year');

            expect(request.method()).toBe('GET');
            expect([...query.keys()]).toEqual(year ? ['camp_year'] : []);
            if (year === '2025') {
                await middle.promise;
                try {
                    await route.fulfill({ json: values[1] });
                } finally {
                    finished.resolve();
                }
                return;
            }

            expect(year).toBe(initialYear);
            if (++reads === 1) return route.fulfill({ json: values[0] });
            await latest.promise;
            await route.fulfill({ json: values[2] });
        },
    );

    return {
        waitForMiddle: () => page.waitForRequest('**' + path + '?camp_year=2025'),
        waitForLatest: () => expect.poll(() => reads).toBe(2),
        releaseLatest: () => latest.resolve(),
        finishMiddle: async () => {
            middle.resolve();
            await finished.promise;
        },
        releaseAll: () => {
            latest.resolve();
            middle.resolve();
        },
    };
}

function getLayout(seat: string) {
    const cell = {
        cell_id: 'cell-' + seat,
        cell_type: 'seat',
        col_no: 1,
        row_no: 1,
        seat_no: seat,
        is_active: true,
        assignment: null,
    };

    return {
        classroom_id: room['classroom_id'],
        name: room['name'],
        layout_revision: seat === 'A02' ? 2 : 1,
        cells: [cell],
        seat_count: 1,
        assigned_count: 0,
    };
}

async function mockRooms(page: Page) {
    let reads = 0;

    await page.route('**/api/auth/seating/classrooms', (route) => {
        expect(route.request().method()).toBe('GET');
        reads += 1;
        return route.fulfill({ json: { items: [room] } });
    });
    return () => reads;
}

test('首页切回原营年度时等待最新人数，丢弃迟到响应', async ({ page }) => {
    const items = years.map((year) => ({
        kind: 'camp',
        name: year + ' 年训练营',
        organization_id: 'camp-' + year,
        camp_year: year,
        member_count: 50,
    }));
    const base = { school: null, unavailable: [], camp_year: null };
    const card = page.getByRole('region', { name: '卓工训练营参与人数' });
    const select = card.getByRole('combobox', { name: '营年度' });
    const results = [11, 22, 33].map((count) => ({
        ...base,
        camp_year: count === 22 ? 2025 : 2026,
        camp_active_students: count,
    }));
    const pending = await delayReads(page, api + 'overview', '2026', results);

    await page.route('**/api/auth/overview', (route) => route.fulfill({ json: base }));
    await page.route('**/api/auth/organizations?kind=camp', (route) =>
        route.fulfill({ json: { items, camp_source_available: true } }),
    );
    try {
        await page.goto('/dashboard?camp_year=2026');
        await expect(card).toContainText('11 人', firstPaint);
        const request = pending.waitForMiddle();

        await select.selectOption('2025');
        const obsolete = await request;

        await select.selectOption('2026');
        await pending.waitForLatest();
        await expect(card).not.toContainText('11 人');
        await expect(card).toContainText('正在读取…');
        await expect.poll(() => obsolete.failure()?.errorText).toContain('ERR_ABORTED');
        pending.releaseLatest();
        await expect(card).toContainText('33 人');
        await pending.finishMiddle();
        await expect(card).toContainText('33 人');
        await expect(card).not.toContainText('22 人');
    } finally {
        pending.releaseAll();
    }
});

test('座位表切回原年度时不能点击上一轮座位', async ({ page }) => {
    const select = page.getByRole('combobox', { name: '训练营' });
    const map = page.getByRole('region', { name: '教室座位图' });
    const oldSeat = map.getByRole('button', { name: /A01/ });
    const newSeat = map.getByRole('button', { name: /A02/ });
    const pending = await delayReads(page, layoutPath, '2026', ['A01', 'B01', 'A02'].map(getLayout));

    await mockRooms(page);
    await page.route('**/api/auth/seating/camps', (route) => route.fulfill({ json: { years } }));
    try {
        await page.goto('/people/seating?camp_year=2026');
        await expect(oldSeat).toBeVisible(firstPaint);
        const request = pending.waitForMiddle();

        await select.selectOption('2025');
        const obsolete = await request;

        await select.selectOption('2026');
        await pending.waitForLatest();
        await expect(oldSeat).toHaveCount(0);
        await expect(map).toContainText('正在读取座位图…');
        await expect.poll(() => obsolete.failure()?.errorText).toContain('ERR_ABORTED');
        pending.releaseLatest();
        await expect(newSeat).toBeVisible();
        await pending.finishMiddle();
        await expect(map.getByRole('button', { name: /B01/ })).toHaveCount(0);
        await newSeat.click();
        await expect(page.getByRole('region', { name: '座位详情' })).toContainText('样例教室 / A02');
    } finally {
        pending.releaseAll();
    }
});

test('部门按年度筛选再返回全部时不暴露过期管理入口', async ({ page }) => {
    const departments = ['样例旧部门', '样例新部门'].map((name, index) => ({
        organization_id: 'department:demo-' + index,
        name,
        kind: 'department',
        camp_year: null,
        member_count: 1,
    }));
    const oldButton = page.getByRole('button', { name: '管理部门：样例旧部门' });
    const newButton = page.getByRole('button', { name: '管理部门：样例新部门' });
    const results = [[departments[0]], [], [departments[1]]].map((items) => ({ items, camp_source_available: true }));
    const pending = await delayReads(page, api + 'organizations', null, results);

    for (const item of departments) {
        const id = encodeURIComponent(item['organization_id']);
        const person = { account_id: 'demo', name: '样例成员', school: null, grade: null, titles: [] };
        const detail = {
            ...item,
            groups: null,
            revision: 'demo-revision',
            titles_available: true,
            members: { items: [person], next_offset: null },
        };

        await page.route('**/api/auth/organizations/' + id + '?limit=100', (route) => route.fulfill({ json: detail }));
    }

    try {
        await page.goto('/people/departments');
        await expect(oldButton).toBeVisible(firstPaint);
        const request = pending.waitForMiddle();
        await page.evaluate(() => {
            history.pushState({ ...history.state, idx: history.state.idx + 1, key: 'annual' }, '', '?camp_year=2025');
            window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        });
        const obsolete = await request;
        await page.goBack();
        await pending.waitForLatest();
        await expect(oldButton).toHaveCount(0);
        await expect(page.getByText('正在读取组织目录…')).toBeVisible();
        await expect.poll(() => obsolete.failure()?.errorText).toContain('ERR_ABORTED');
        pending.releaseLatest();
        await expect(newButton).toBeVisible();
        await pending.finishMiddle();
        await expect(oldButton).toHaveCount(0);
        await expect(newButton).toBeVisible();
    } finally {
        pending.releaseAll();
    }
});

test('排座年度读取失败可单独恢复，并保留成功的教室和指定年度', async ({ page }) => {
    const roomReads = await mockRooms(page);
    const select = page.getByRole('combobox', { name: '训练营' });
    const classroom = page.getByRole('combobox', { name: '教室' });
    const retry = Promise.withResolvers<void>();
    let campReads = 0;
    let layouts = 0;

    await page.route('**/api/auth/seating/camps', async (route: Route) => {
        expect(route.request().method()).toBe('GET');
        if (++campReads === 1) return route.fulfill({ status: 503, json: { detail: '营期暂不可用' } });
        await retry.promise;
        await route.fulfill({ json: { years } });
    });
    await page.route('**' + layoutPath + '?camp_year=2025', (route) => {
        expect(route.request().method()).toBe('GET');
        layouts += 1;
        return route.fulfill({ json: getLayout('B01') });
    });
    try {
        await page.goto('/people/seating?camp_year=2025');
        await expect(page.getByRole('main').getByRole('alert')).toContainText('503', firstPaint);
        await expect(classroom).toHaveValue('demo-room');
        await expect(select).toBeDisabled();
        expect(layouts).toBe(0);
        await page.getByRole('button', { name: '重新读取' }).click();
        await expect.poll(() => campReads).toBe(2);
        await expect(classroom).toHaveValue('demo-room');
        expect(roomReads()).toBe(1);
        expect(layouts).toBe(0);
        retry.resolve();
        await expect(select).toHaveValue('2025');
        await expect(select).toBeEnabled();
        await expect(page.getByRole('button', { name: /B01/ })).toBeVisible();
        await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
        expect([campReads, roomReads(), layouts]).toEqual([2, 1, 1]);
    } finally {
        retry.resolve();
    }
});

// 只在模拟接口边界制造冲突、回执中断或首次回读失败。
async function prepareAssignment(page: Page, fault: 'conflict' | 'receipt' | 'layout') {
    const member = { account_id: 'demo', username: 'demo', name: '样例成员', school: null };
    const seat = { classroom_id: 'demo-room', classroom_name: '样例教室', seat_id: 'cell-A01', seat_no: 'A01' };
    const camp = '**/api/auth/seating/camps/2026';
    const conflict = Promise.withResolvers<void>();
    const button = page.getByRole('button', { name: '确认分配' });
    const detail = page.getByRole('region', { name: '座位详情' });
    let writes = 0;
    let reads = 0;
    let isAssigned = false;

    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'operator',
                name: '样例超管',
                role: 'super_admin',
                write_capabilities: { business_admin: true, seating_write: true },
            },
        }),
    );
    await mockRooms(page);
    await page.route('**/api/auth/seating/camps', (route) => route.fulfill({ json: { years } }));
    await page.route(camp + '/schools', (route) => route.fulfill({ json: { schools: [null] } }));
    await page.route(camp + '/members?*', (route) => {
        const items = [{ ...member, seat_assignment: isAssigned ? seat : null }];

        return route.fulfill({ json: { items, next_offset: null } });
    });
    await page.route('**' + layoutPath + '?camp_year=2026', (route) => {
        const layout = getLayout('A01');
        const cells = [{ ...layout.cells[0], assignment: isAssigned ? member : null }];

        expect(route.request().method()).toBe('GET');
        reads += 1;
        if (fault === 'layout' && reads === 2) {
            return route.fulfill({ status: 503, json: { detail: '布局暂不可用' } });
        }

        return route.fulfill({ json: { ...layout, cells, assigned_count: Number(isAssigned) } });
    });
    await page.route(camp + '/members/demo/seat', async (route) => {
        expect(route.request().method()).toBe('PUT');
        expect(route.request().postDataJSON()).toEqual({
            seat_id: 'cell-A01',
            expected_current_seat_id: null,
            expected_target_account_id: null,
        });
        writes += 1;
        if (fault === 'conflict' && writes === 1) {
            await conflict.promise;
            return route.fulfill({ status: 409, json: { detail: '座位状态已变化' } });
        }

        isAssigned = true;
        if (fault === 'receipt') return route.abort('connectionreset');

        return route.fulfill({ json: { changes: [{ account_id: 'demo', seat_assignment: seat }] } });
    });

    async function chooseMember() {
        await page.getByRole('region', { name: '教室座位图' }).getByRole('button', { name: /A01/ }).click();
        await detail.getByRole('button', { name: '分配成员 / 换座' }).click();
        await page.getByLabel('训练营成员', { exact: true }).selectOption('demo');
        await expect(button).toBeEnabled();
    }

    await page.goto('/people/seating?camp_year=2026');
    await chooseMember();
    return { button, detail, chooseMember, conflict, counts: () => [writes, reads] };
}

test('排座双击只提交一次，冲突回读后允许重新确认', async ({ page }) => {
    const { button, detail, chooseMember, conflict, counts } = await prepareAssignment(page, 'conflict');

    try {
        await button.dblclick();
        await expect(button).toBeDisabled();
        await expect.poll(counts).toEqual([1, 1]);
        conflict.resolve();
        const seatAlert = page.getByRole('main').getByRole('alert');
        await expect(seatAlert).toContainText('409');
        await expect.poll(counts).toEqual([1, 2]);
        await chooseMember();
        expect(counts()).toEqual([1, 2]);
        await button.click();
        await expect(detail).toContainText('样例成员');
        await expect(seatAlert).toHaveCount(0);
        expect(counts()).toEqual([2, 3]);
    } finally {
        conflict.resolve();
    }
});

test('排座已落库但回执中断时自动回读，手动核对也不重放写入', async ({ page }) => {
    const { button, detail, counts } = await prepareAssignment(page, 'receipt');

    await button.click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('请核对回读状态');
    await expect(detail).toContainText('样例成员');
    expect(counts()).toEqual([1, 2]);
    await page.getByRole('button', { name: '重新读取' }).click();
    await expect.poll(counts).toEqual([1, 3]);
    await expect(detail).toContainText('样例成员');
    expect(counts()).toEqual([1, 3]);
});

test('排座成功后布局回读失败，保留成功回执且仅重试读取', async ({ page }) => {
    const { button, detail, counts } = await prepareAssignment(page, 'layout');

    await button.click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('503');
    await expect(page.getByRole('status')).toContainText('座位分配已更新');
    await expect(detail.getByRole('button', { name: '分配成员 / 换座' })).toHaveCount(0);
    expect(counts()).toEqual([1, 2]);
    await page.getByRole('button', { name: '重新读取' }).click();
    await expect(detail).toContainText('样例成员');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    expect(counts()).toEqual([1, 3]);
});

// 清空只传预期座位标识，冲突后须依据回读的新成员再次确认。
async function prepareClear(page: Page, fault: 'conflict' | 'receipt') {
    const detail = page.getByRole('region', { name: '座位详情' });
    const open = detail.getByRole('button', { name: '清空座位' });
    const dialog = page.getByRole('dialog', { name: '清空座位' });
    const confirm = dialog.getByRole('button', { name: '确认清空' });
    const release = Promise.withResolvers<void>();
    const targets: string[] = [];
    let occupant = 'alpha';
    let reads = 0;

    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'operator',
                name: '样例超管',
                role: 'super_admin',
                write_capabilities: { business_admin: true, seating_write: true },
            },
        }),
    );
    await mockRooms(page);
    await page.route('**/api/auth/seating/camps', (route) => route.fulfill({ json: { years } }));
    await page.route('**' + layoutPath + '?camp_year=2026', (route) => {
        const layout = getLayout('A01');
        const person = { account_id: occupant, name: '成员' + occupant, username: occupant, school: null };
        const cells = [{ ...layout['cells'][0], assignment: occupant ? person : null }];

        expect(route.request().method()).toBe('GET');
        reads += 1;
        return route.fulfill({ json: { ...layout, cells, assigned_count: occupant ? 1 : 0 } });
    });
    await page.route('**/api/auth/seating/camps/2026/members/*/seat?*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());

        expect(request.method()).toBe('DELETE');
        expect(request.postData()).toBeNull();
        expect([...url.searchParams]).toEqual([['expected_seat_id', 'cell-A01']]);
        targets.push(url.pathname.split('/').at(-2) ?? '');
        await release.promise;
        if (fault === 'conflict' && targets.length === 1) {
            occupant = 'beta';
            return route.fulfill({ status: 409, json: { detail: '座位状态已变化' } });
        }

        occupant = '';
        if (fault === 'receipt') return route.abort('connectionreset');
        return route.fulfill({ status: 204 });
    });
    await page.goto('/people/seating?camp_year=2026');
    await page.getByRole('region', { name: '教室座位图' }).getByRole('button', { name: /A01/ }).click();
    await open.click();
    await expect(dialog).toContainText('成员alpha');
    return { detail, open, dialog, confirm, targets, release, readCount: () => reads };
}

test('清空座位取消不写入，双击仅一次，冲突后重新确认当前成员', async ({ page }) => {
    const { detail, open, dialog, confirm, targets, release, readCount } = await prepareClear(page, 'conflict');

    try {
        await dialog.getByRole('button', { name: '取消' }).click();
        await expect(dialog).toBeHidden();
        expect(targets).toEqual([]);
        await open.click();
        await confirm.dblclick();
        await expect(confirm).toBeDisabled();
        await expect.poll(() => targets).toEqual(['alpha']);
        release.resolve();
        await expect(page.getByRole('main').getByRole('alert')).toContainText('409');
        await expect(detail).toContainText('成员beta');
        await open.click();
        await expect(dialog).toContainText('成员beta');
        expect(targets).toEqual(['alpha']);
        await confirm.click();
        await expect(page.getByRole('status')).toContainText('座位已清空');
        await expect(detail).toContainText('未分配');
        await expect(open).toHaveCount(0);
        expect(targets).toEqual(['alpha', 'beta']);
        expect(readCount()).toBe(3);
    } finally {
        release.resolve();
    }
});

test('清空座位回执中断后回读空座，手动重读不重复清空', async ({ page }) => {
    const { detail, open, confirm, targets, release, readCount } = await prepareClear(page, 'receipt');

    release.resolve();
    await confirm.click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('请核对回读状态');
    await expect(detail).toContainText('未分配');
    await expect(open).toHaveCount(0);
    expect(readCount()).toBe(2);
    await page.getByRole('button', { name: '重新读取' }).click();
    await expect.poll(readCount).toBe(3);
    await expect(detail).toContainText('未分配');
    expect(targets).toEqual(['alpha']);
});

// 使用同一移动操作区分回执丢失、版本变化与可修正的校验错误。
for (const fault of ['回执中断', '中断后取消', '版本冲突', '校验失败']) {
    test('布局保存：' + fault, async ({ page }) => {
        const edit = page.getByRole('button', { name: '布局编辑' });
        const dialog = page.getByRole('dialog');
        const save = dialog.getByRole('button', { name: '保存布局' });
        const row = dialog.getByRole('spinbutton', { name: '行' });
        const select = dialog.getByRole('combobox', { name: '座位' });
        const isInterrupted = fault === '回执中断' || fault === '中断后取消';
        let writes = 0;
        let reads = 0;

        await page.route('**/api/auth/me', (route) =>
            route.fulfill({
                json: {
                    id: 'operator',
                    name: '样例超管',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true, seating_write: true },
                },
            }),
        );
        await mockRooms(page);
        await page.route('**/api/auth/seating/camps', (route) => route.fulfill({ json: { years } }));
        await page.route('**' + layoutPath + '?camp_year=2026', (route) => {
            const layout = getLayout('A01');
            const nextRow = isInterrupted ? 2 : 3;

            expect(route.request().method()).toBe('GET');
            reads += 1;
            if (writes) {
                layout['layout_revision'] = 2;
                layout['cells'][0]['row_no'] = nextRow;
            }

            return route.fulfill({ json: layout });
        });
        await page.route('**' + layoutPath, (route) => {
            expect(route.request().method()).toBe('PATCH');
            expect(route.request().postDataJSON()).toEqual({
                expected_layout_revision: 1,
                changes: [{ operation: 'move_seat', cell_id: 'cell-A01', row_no: 2, col_no: 1 }],
            });
            writes += 1;
            if (isInterrupted) return route.abort('connectionreset');
            if (fault === '版本冲突') return route.fulfill({ status: 409, json: { detail: '布局版本已变化' } });
            return route.fulfill({ status: 422, json: { detail: '坐标无效' } });
        });
        await page.goto('/people/seating?camp_year=2026');
        await edit.click();
        await select.selectOption('cell-A01');
        await row.fill('2');
        await dialog.getByRole('button', { name: '应用坐标' }).click();
        await save.click();
        await expect(dialog.getByRole('alert')).toBeVisible();
        expect(writes).toBe(1);
        if (fault === '校验失败') {
            await expect(row).toHaveValue('2');
            await expect(row).toBeEnabled();
            await expect(save).toBeEnabled();
            expect(reads).toBe(1);
            return;
        }

        if (fault === '中断后取消') {
            await dialog.getByRole('button', { name: '取消' }).click();
        } else {
            await expect(save).toBeDisabled();
            await dialog.getByRole('button', { name: '放弃草稿并读取最新布局' }).click();
        }

        await expect.poll(() => reads).toBe(2);
        await edit.click();
        await select.selectOption('cell-A01');
        await expect(row).toHaveValue(isInterrupted ? '2' : '3');
        expect(writes).toBe(1);
    });
}

for (const outcome of ['成功', '回执中断', '回执残缺', '预览冲突', '服务异常']) {
    test('布局导入：换文件后确认一次，' + outcome, async ({ page }) => {
        const base = '**/api/auth/seating/layout-imports/';
        const dialog = page.getByRole('dialog');
        const confirm = dialog.getByRole('button', { name: '确认生成' });
        const target = { classroom_id: 'new-room', name: '新教室', has_layout: true };
        const submitted: unknown[] = [];
        let reads = 0;
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });

        await page.route('**/api/auth/me', (route) =>
            route.fulfill({
                json: {
                    id: 'operator',
                    name: '样例超管',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true, seating_write: true },
                },
            }),
        );
        await page.route('**/api/auth/seating/camps', (route) => route.fulfill({ json: { years } }));
        await page.route('**/api/auth/seating/classrooms', (route) => {
            reads += 1;
            return route.fulfill({ json: { items: submitted.length ? [room, target] : [room] } });
        });
        await page.route('**/api/auth/seating/classrooms/*/layout?camp_year=2026', (route) => {
            const selected = route.request().url().includes('/new-room/') ? target : room;
            return route.fulfill({ json: { ...getLayout('01'), ...selected } });
        });
        await page.route(base + 'sheets', (route) => {
            expect(route.request().method()).toBe('POST');
            return route.fulfill({ json: { sheets: ['Sheet1'] } });
        });
        await page.route(base + 'preview', async (route) => {
            const body = route.request().postDataBuffer()?.toString() ?? '';
            const isSecond = body.includes('second.xlsx');
            const id = '00000000-0000-4000-8000-00000000000' + (isSecond ? '2' : '1');

            expect(route.request().method()).toBe('POST');
            expect(body).toContain('new_classroom_name');
            expect(body).toContain('Sheet1');
            expect(body).not.toContain('target_classroom_id');
            if (isSecond) await pending;
            const json = { cells: getLayout('01')['cells'], seat_count: 1, errors: [], preview_id: id };
            await route.fulfill({ json });
        });
        await page.route(base + 'confirm', (route) => {
            expect(route.request().method()).toBe('POST');
            submitted.push(route.request().postDataJSON());
            if (outcome === '预览冲突') return route.fulfill({ status: 409, json: { detail: '预览已失效' } });
            if (outcome === '服务异常') return route.fulfill({ status: 503, json: { detail: '暂不可用' } });
            if (outcome === '回执中断') return route.abort('failed');
            const json = outcome === '成功' ? { classroom_id: target['classroom_id'], seat_count: 1 } : {};
            return route.fulfill({ status: 201, json });
        });

        await page.goto('/people/seating?camp_year=2026');
        await page.getByRole('button', { name: '导入 Excel' }).click(firstPaint);
        await dialog.getByLabel('新教室名称').fill(target['name']);
        const upload = dialog.getByLabel('选择 Excel 座位表文件');
        const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

        await upload.setInputFiles({ name: 'first.xlsx', mimeType, buffer: Buffer.from('first') });
        await expect(confirm).toBeEnabled();
        await upload.setInputFiles({ name: 'second.xlsx', mimeType, buffer: Buffer.from('second') });
        await expect(confirm).toBeDisabled();
        release();
        await expect(confirm).toBeEnabled();
        await confirm.click({ clickCount: 2 });
        if (outcome === '预览冲突') {
            await expect(dialog.getByRole('alert')).toContainText('预览已失效');
            await expect(confirm).toBeDisabled();
            expect(submitted).toEqual([{ preview_id: '00000000-0000-4000-8000-000000000002' }]);
            return;
        }
        await expect.poll(() => reads).toBe(2);
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('option', { name: target['name'] })).toHaveCount(1);
        const success = page.getByText('教室座位图已生成');
        if (outcome === '成功') await expect(success).toBeVisible();
        else {
            await expect(success).toHaveCount(0);
            await expect(page.getByText(/导入结果未确认/)).toBeVisible();
        }
        expect(submitted).toEqual([{ preview_id: '00000000-0000-4000-8000-000000000002' }]);
    });
}

test('模拟卡槽按年度和教室隔离，刷新清空且不发送写请求', async ({ page }) => {
    const second = { ...room, classroom_id: 'second-room', name: '另一教室' };
    const writes: string[] = [];
    const seat = page.getByRole('button', { name: /A01/ });
    const count = page.getByRole('group', { name: '座位统计' }).getByText('模拟已插卡').locator('b');
    const year = page.getByLabel('训练营', { exact: true });
    const classroom = page.getByLabel('教室', { exact: true });

    page.on('request', (request) => {
        if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(request.method());
    });
    await page.route('**/api/auth/seating/camps', (route) => route.fulfill({ json: { years } }));
    await page.route('**/api/auth/seating/classrooms', (route) => route.fulfill({ json: { items: [room, second] } }));
    await page.route('**/api/auth/seating/classrooms/*/layout?camp_year=*', (route) => {
        const selected = route.request().url().includes('/second-room/') ? second : room;
        const layout = getLayout('A01');

        layout['cells'][0]['cell_id'] = selected['classroom_id'] + '-A01';
        return route.fulfill({ json: { ...layout, classroom_id: selected['classroom_id'], name: selected['name'] } });
    });
    await page.goto('/people/seating?camp_year=2026');
    await seat.click(firstPaint);
    await page.getByRole('button', { name: '模拟插卡' }).click();
    await page.getByLabel('卡片', { exact: true }).selectOption('unknown');
    await page.getByRole('button', { name: '确认插卡' }).click();
    await expect(count).toHaveText('1');
    await classroom.selectOption(second['classroom_id']);
    await expect(count).toHaveText('0');
    await expect(seat).toHaveClass(/seat-empty/);
    await classroom.selectOption(room['classroom_id']);
    await expect(count).toHaveText('1');
    await year.selectOption('2025');
    await expect(count).toHaveText('0');
    await year.selectOption('2026');
    await expect(count).toHaveText('1');
    await seat.click();
    const remove = page.getByRole('button', { name: '模拟拔卡' });

    await page.getByRole('button', { name: '模拟离线' }).click();
    await expect(count).toHaveText('0');
    await expect(remove).toBeDisabled();
    await page.getByRole('button', { name: '模拟恢复' }).click();
    await expect(count).toHaveText('1');
    await remove.click();
    await expect(count).toHaveText('0');
    await expect(seat).toHaveClass(/seat-empty/);
    await expect(remove).toBeDisabled();
    await page.getByRole('button', { name: '模拟插卡' }).click();
    await page.getByLabel('卡片', { exact: true }).selectOption('unknown');
    await page.getByRole('button', { name: '确认插卡' }).click();
    await expect(count).toHaveText('1');
    await page.reload();
    await expect(count).toHaveText('0', firstPaint);
    await expect(seat).toHaveClass(/seat-empty/);
    expect(writes).toEqual([]);
});
