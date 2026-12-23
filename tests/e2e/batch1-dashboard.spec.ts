// 验证概览异常、年度在训人数及隔离实联名单。
import { expect, test } from './isolatedTest';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const group = '卓工训练营参与人数';

test('加载、服务失败、重试、零值与缺项分别呈现', async ({ page }) => {
    let shouldFail = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });

    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { id: '1', role: 'admin', name: '测试' } }));
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({
            json: { items: [], camp_source_available: false },
        }),
    );
    await page.route('**/api/auth/overview', async (route) => {
        await gate;
        if (shouldFail) return route.fulfill({ status: 503 });
        await route.fulfill({ json: { school_students: [], courses: [], certifications: null } });
    });
    await page.goto('/dashboard');
    await expect(page.getByText('正在读取…').first()).toBeVisible();
    release();
    const retry = page.getByRole('alert').getByRole('button', { name: '重试' });

    await expect(retry).toBeVisible();
    shouldFail = false;
    await retry.click();
    await expect(page.getByText('暂无已发布课程')).toBeVisible();
    await expect(page.getByText('暂无在训学员')).toBeVisible();
    await expect(page.getByText('年度数据暂不可用')).toBeVisible();
    await expect(page.getByRole('region', { name: '待办事项' })).toContainText('认定统计暂不可用');
    await expect(page.getByRole('region', { name: '工程师认定', exact: true })).toContainText('暂不可用');
    await page.getByRole('region', { name: '全平台 Token 用量' }).getByRole('button', { name: '周' }).click();
    await expect(page).toHaveURL(/period=week/);
});

test('全部待办在弹窗内重试并区分真实零条', async ({ page }) => {
    const limits: string[] = [];
    await page.route('**/api/auth/members?*', (route) => route.fulfill({ json: { items: [], next_offset: null } }));
    let failed = true;

    await page.route('**/api/auth/certification/applications?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        const limit = params.get('limit');

        expect(route.request().method()).toBe('GET');
        expect(Object.fromEntries(params)).toEqual(
            limit === '1'
                ? { limit: '1' }
                : !params.has('status')
                  ? { limit: '20', offset: '0' }
                  : { limit: '20', offset: '0', status: 'minister_approved' },
        );
        limits.push(params.get('status') ?? limit ?? '');
        return route.fulfill({ json: { items: [], total: 0, pending_total: 0, next_offset: null } });
    });

    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { id: '1', role: 'admin', name: '测试' } }));
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({ json: { items: [], camp_source_available: true } }),
    );
    await page.route('**/api/auth/overview', (route) =>
        failed ? route.fulfill({ status: 503 }) : route.fulfill({ json: { certification_pending: 0 } }),
    );
    await page.goto('/dashboard');
    const tasks = page.getByRole('region', { name: '待办事项' });

    await tasks.getByRole('button', { name: '全部', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '全部待办事项' });

    await expect(dialog).toContainText('认定待办读取失败');
    failed = false;
    await dialog.getByRole('button', { name: '重试认定待办' }).click();
    await expect(dialog).toContainText('暂无待处理申请');
    await expect(dialog.getByText('来源待接入', { exact: true })).toHaveCount(2);
    await dialog.getByRole('link', { name: '认定工作台' }).click();
    await expect(page).toHaveURL(/\/certifications\?status=minister_approved$/);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('筛选结果 0 条', { exact: true })).toBeVisible();
    await expect.poll(() => limits.slice().sort()).toEqual(['1', '20', 'minister_approved']);
});

test('概览会话失效进入登录页', async ({ page }) => {
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { id: '1', role: 'admin', name: '测试' } }));
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({
            json: { items: [], camp_source_available: false },
        }),
    );
    await page.route('**/api/auth/overview', (route) => route.fulfill({ status: 401 }));
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
});

test('隔离实联 · 年度在训营卡、全量参营名单、返回和刷新', async ({ page, baseURL }) => {
    test.setTimeout(90000);
    page.setDefaultTimeout(8000);
    const api = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    const fixture = resolve('tests/live/batch1_dashboard.py');
    const service = spawn(api + '/.venv/bin/python', ['-u', fixture, baseURL!], {
        cwd: api,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    const closed = new Promise<void>((done) => service.once('close', () => done()));
    const lines = createInterface({ input: service.stdout });
    const errors: string[] = [];

    try {
        const port = await new Promise<string>((done, fail) => {
            service.once('error', fail);
            service.once('close', (code) => fail(new Error('概览隔离 API 提前退出：' + code)));
            lines.on('line', (line) => {
                const match = /^PORT=(\d+)$/.exec(line);

                if (match) done(match[1]);
            });
        });
        const target = 'http://127.0.0.1:' + port;

        // 保留浏览器同源登录 Cookie，只把本地页面的 API 请求转发到独占服务。
        await page.route(baseURL + '/api/**', async (route) => {
            const url = new URL(route.request().url());
            const response = await route.fetch({ url: target + url.pathname + url.search, maxRedirects: 0 });

            await route.fulfill({ response });
        });
        page.on('pageerror', (error) => errors.push(error.message));
        await page.clock.setFixedTime(new Date('2025-06-01T12:00:00Z'));
        await page.goto('/login');
        await page.getByPlaceholder('请输入管理员账号').fill('batch1-test');
        await page.getByPlaceholder('请输入密码').fill('isolated-batch1-only');
        await page.getByRole('button', { name: '登录', exact: true }).click();
        await expect(page.getByRole('heading', { name: /隔离管理员/ })).toBeVisible();
        const camp = page.getByRole('region', { name: group, exact: true });
        const selectYear = camp.getByLabel('营年度');
        const cardCount = camp.locator('.ov-stat-value');
        const link = camp.getByRole('link', { name: '年度参营名单' });
        const cases = [
            { year: '2026', active: 2, accounts: ['camp-a', 'camp-b', 'camp-c'], withdrawn: 'camp-c' },
            { year: '2027', active: 1, accounts: ['camp-a', 'camp-d'], withdrawn: 'camp-d' },
        ];

        function waitForOverview(year: string) {
            return page.waitForResponse((response) => {
                const url = new URL(response.url());

                return url.pathname === '/api/auth/overview' && url.searchParams.get('camp_year') === year;
            });
        }

        for (const { year, active, accounts, withdrawn } of cases) {
            const overview = waitForOverview(year);

            await selectYear.selectOption(year);
            const response = await overview;

            expect(response.status()).toBe(200);
            expect(await response.json()).toMatchObject({
                camp_year: Number(year),
                camp_active_students: active,
                camp_participants: accounts.length,
            });
            await expect(cardCount).toHaveText(active + ' 人');
            const directory = '/people/departments?camp_year=' + year;

            await expect(link).toHaveAttribute('href', directory);
            await link.click();
            await expect(page).toHaveURL(baseURL + directory);
            const name = year + ' 年训练营';

            await expect(page.getByRole('article', { name })).toHaveCount(1);
            await expect(page.getByRole('article')).toHaveCount(1);
            await page.getByRole('button', { name: '管理训练营：' + name }).click();
            await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
            await expect(page.getByText('成员总数 ' + accounts.length + ' 人', { exact: true })).toBeVisible();
            await expect(page.getByText('筛选结果 ' + accounts.length + ' 人', { exact: true })).toBeVisible();
            const rows = page
                .getByRole('table')
                .getByRole('row')
                .filter({ has: page.getByRole('cell') });

            await expect(rows).toHaveCount(accounts.length);
            await expect(rows).toHaveText(accounts.map((account) => new RegExp(account)));
            await expect(rows.filter({ hasText: withdrawn })).toContainText('退出培训');
            await page.goBack();
            await expect(page).toHaveURL(baseURL + directory);
            const restored = waitForOverview(year);

            await page.goBack();
            expect((await restored).status()).toBe(200);
            await expect(page).toHaveURL(baseURL + '/dashboard?camp_year=' + year);
            await expect(selectYear).toHaveValue(year);
            await expect(cardCount).toHaveText(active + ' 人');
        }

        const refreshed = waitForOverview('2027');

        await page.reload();
        expect((await refreshed).status()).toBe(200);
        await expect(page).toHaveURL(baseURL + '/dashboard?camp_year=2027');
        await expect(selectYear).toHaveValue('2027');
        await expect(cardCount).toHaveText('1 人');
        await expect(link).toHaveAttribute('href', '/people/departments?camp_year=2027');
        await expect(page.getByRole('region', { name: '成员学习概况' })).toContainText('隔离验证课程');
        await expect(page.getByRole('region', { name: '工程师认定', exact: true })).toContainText(/1\s*初阶/);
        await expect(page.locator('.ov-stats h2')).toHaveText([
            '全平台 Token 用量',
            '协会活跃人数',
            '卓工训练营参与人数',
            '助教',
        ]);
        await expect(page.getByRole('region', { name: 'AI 高频问题' })).toBeVisible();
        const activity = page.getByRole('region', { name: '成员活跃情况', exact: true });

        await expect(activity.getByText('近 7 日趋势暂不可用。')).toBeVisible();
        await expect(activity.locator('dt')).toHaveText(['今日活跃', '活跃率', '较昨日']);
        await expect(activity.locator('dd')).toHaveText(['暂不可用', '暂不可用', '暂不可用']);
        const tasks = page.getByRole('region', { name: '待办事项' });

        await expect(tasks).toContainText('1 条申请待处理');
        await tasks.getByRole('button', { name: '全部', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '全部待办事项' });

        await expect(dialog).toContainText('1 条申请待处理');
        await expect(dialog.getByText('来源待接入', { exact: true })).toHaveCount(2);
        await dialog.getByRole('link', { name: '认定工作台' }).click();
        await expect(page).toHaveURL(baseURL + '/certifications?status=minister_approved');
        const applications = page.getByRole('region', { name: '工程师认定申请' });

        await expect(applications.getByText('筛选结果 2 条')).toBeVisible();
        await expect(applications.getByRole('row').filter({ hasText: '未参营在训学员' })).toBeVisible();
        await expect(applications.getByRole('row').filter({ hasText: '首年在训学员' })).toHaveCount(0);
        await expect(page.getByRole('article', { name: '待确认申请数' })).toContainText('3 条');
        await page.reload();
        await expect(applications.getByText('筛选结果 2 条')).toBeVisible();
        await applications.getByRole('button', { name: '清空筛选' }).click();
        await expect(page).toHaveURL(baseURL + '/certifications');
        await expect(applications.getByText('筛选结果 4 条')).toBeVisible();
        await page.reload();
        await expect(applications.getByText('筛选结果 4 条')).toBeVisible();
        await expect(applications.getByRole('button', { name: '清空筛选' })).toBeDisabled();
        expect(errors).toEqual([]);
    } finally {
        service.stdin.end();
        await closed;
        lines.close();
    }
});

test('年度响应晚到不会改变新范围', async ({ page }) => {
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { id: '1', role: 'admin', name: '测试' } }));
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({
            json: { camp_source_available: true, items: [{ camp_year: 2026 }, { camp_year: 2027 }] },
        }),
    );
    await page.route('**/api/auth/overview', (route) => route.fulfill({ json: { courses: null } }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });

    await page.route('**/api/auth/overview?*', async (route) => {
        const year = Number(new URL(route.request().url()).searchParams.get('camp_year'));

        if (year === 2026) await gate;
        await route
            .fulfill({ json: { camp_year: year, camp_active_students: year === 2026 ? 12 : 0 } })
            .catch(() => {});
    });
    await page.goto('/dashboard?camp_year=2026');
    const camp = page.getByRole('region', { name: group });

    await camp.getByLabel('营年度').selectOption('2027');
    await expect(camp).toContainText('0 人');
    release();
    await expect(camp.getByRole('link')).toHaveAttribute('href', '/people/departments?camp_year=2027');
});

test('学校下钻保留精确名称，全部待办显示各来源状态', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({ json: { id: '1', role: 'admin', name: '隔离管理员' } }),
    );
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({ json: { camp_source_available: true, items: [] } }),
    );
    await page.route('**/api/auth/overview', (route) =>
        route.fulfill({
            json: {
                school_students: [{ school: '甲 & 乙学校', students: 2 }],
                certification_pending: 1,
            },
        }),
    );
    await page.goto('/dashboard');
    const school = page.getByRole('link', { name: /甲 & 乙学校/ });
    const path = await school.getAttribute('href');
    const url = new URL(path!, page.url());
    expect(url.pathname).toBe('/people/members');
    expect(Object.fromEntries(url.searchParams)).toEqual({
        school: '甲 & 乙学校',
        identity: 'student',
        training_status: 'active',
    });
    await page.getByRole('button', { name: '全部' }).click();
    const tasks = page.getByRole('dialog');
    await expect(tasks).toContainText('1 条申请待处理');
    await expect(tasks).toContainText('路线通用规则冲突');
    await expect(tasks).toContainText('账号人工处理');
    await page.keyboard.press('Escape');
    await expect(tasks).not.toBeVisible();
    await page.screenshot({ path: test.info().outputPath('3-01.png'), fullPage: true });
});

test('概览显示真实分类人数并下钻到对应现行分工名单', async ({ page }) => {
    await page.route('**/api/auth/demo-teaching-assistants/options', (route) => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ status: 404, json: { detail: 'Not Found' } });
    });
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({ json: { id: '1', role: 'admin', name: '隔离管理员' } }),
    );
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({ json: { items: [], camp_source_available: true } }),
    );
    await page.route('**/api/auth/overview', (route) =>
        route.fulfill({
            json: {
                active_assistants: 2,
                active_association_assistants: 1,
                active_camp_assistants: 1,
            },
        }),
    );
    await page.route('**/api/auth/teaching-assistants?*', (route) => {
        const filter = new URL(route.request().url()).searchParams.get('assignment_type');
        const person = {
            assistant_id: 'appointed',
            account_id: 'same',
            name: '兼任助教',
            title: '助教',
            active_course_ids: [],
        };
        return route.fulfill({
            json: {
                items: filter ? [person] : [person, { ...person, assistant_id: 'pending', name: '待分配助教' }],
                counts: { active: filter ? 1 : 2, ended: 0 },
                statistics: { total: 2, association: 1, camp: 1, schools: [] },
            },
        });
    });
    await page.goto('/dashboard');
    const card = page.getByRole('region', { name: '助教', exact: true });
    await expect(card).toContainText('在任共 2 人');
    for (const [name, type, badge] of [
        ['协会助教', 'association', '负责范围：协会'],
        ['卓工训练营助教', 'camp', '负责范围：训练营'],
    ]) {
        await expect(card.getByText(name + ' ›')).toHaveAttribute('href', '/people/tutors?assignment_type=' + type);
        const request = page.waitForRequest((candidate) => {
            const { pathname, searchParams } = new URL(candidate.url());
            return pathname === '/api/auth/teaching-assistants' && searchParams.get('assignment_type') === type;
        });
        await card.getByRole('link', { name }).click();
        await expect(page.getByRole('heading', { name: '助教管理' })).toBeVisible();
        const params = new URL((await request).url()).searchParams;
        expect(params.get('state')).toBe('active');
        expect(params.has('type')).toBe(false);
        await expect(page.getByText(badge, { exact: true })).toBeVisible();
        const roster = page.locator('.tutor-directory-card');
        await expect(roster.getByRole('button', { name: '兼任助教', exact: true })).toBeVisible();
        await expect(roster.getByRole('button', { name: '待分配助教', exact: true })).toHaveCount(0);
        await page.goBack();
    }
});

test('图 2 样例按概览标记装配，待办来源齐全才显示合计', async ({ page }, testInfo) => {
    let sampleEnabled = false;
    let certificationPending: number | null = 0;
    let sampleReads = 0;
    const errors: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { id: '1', role: 'admin', name: '测试' } }));
    await page.route('**/api/auth/organizations?*', (route) =>
        route.fulfill({ json: { items: [], camp_source_available: true } }),
    );
    await page.route('**/api/auth/overview', (route) =>
        route.fulfill({
            json: {
                sample_widgets: sampleEnabled,
                certification_pending: certificationPending,
                active_students: 8,
                grade_students: [
                    { grade: '2025级', students: 5 },
                    { grade: '2026级', students: 3 },
                ],
            },
        }),
    );
    await page.route('**/api/auth/overview/sample-widgets', (route) => {
        sampleReads++;
        return route.fulfill({
            json: {
                route_conflicts: 2,
                manual_accounts: 0,
                questions: {
                    day: { total: 246, items: [{ question: '日榜题目', count: 32 }] },
                    week: { total: 512, items: [{ question: '周榜题目', count: 84 }] },
                },
                activity: {
                    days: Array.from({ length: 7 }, (_, index) => ({ label: String(index + 1) + '日', count: index })),
                    today: 36,
                    rate: 28.1,
                    change_percent: 12.5,
                },
            },
        });
    });
    await page.goto('/dashboard');
    const tasks = page.getByRole('region', { name: '待办事项' });
    const questions = page.getByRole('region', { name: 'AI 高频问题' });
    const activity = page.getByRole('region', { name: '成员活跃情况' });
    const association = page.getByRole('region', { name: '协会活跃人数' });

    await expect(association).toContainText('2025级 5 人');
    await expect(association).toContainText('2026级 3 人');
    await expect(tasks.getByText(/合计/)).toHaveCount(0);
    await expect(questions).toContainText('当日统计数据暂不可用');
    expect(sampleReads).toBe(0);

    sampleEnabled = true;
    await page.reload();
    await expect(tasks).toContainText(/合计 2 条\s*样例/);
    await expect(tasks).toContainText(/账号人工处理\s*0 条\s*样例/);
    await expect(questions).toContainText('日榜题目');
    await expect(questions).toContainText('246 次');
    await questions.getByRole('button', { name: '周' }).click();
    await expect(questions).toContainText('周榜题目');
    await expect(questions).toContainText('512 次');
    await expect(questions.getByText('样例')).toBeVisible();
    await expect(activity.getByRole('listitem')).toHaveCount(7);
    await expect(activity.locator('dd')).toHaveText(['36 人', '28.1%', '+12.5%']);
    await expect(activity.getByText('样例')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('overview-sample.png'), fullPage: true });

    certificationPending = null;
    await page.reload();
    await expect(tasks).toContainText(/路线通用规则冲突\s*2 条\s*样例/);
    await expect(tasks.getByText(/合计/)).toHaveCount(0);
    expect(errors).toEqual([]);
});
