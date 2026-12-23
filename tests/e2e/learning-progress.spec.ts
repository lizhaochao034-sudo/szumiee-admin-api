/** 用隔离的管理员会话验证学习详情前端闭环。 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './isolatedTest';

const base = '/learning/progress';
const learner = base + '/students/demo-learner-01';
const api = '/api/auth/learning/progress/students';

/** 使用与离线预览服务器相同的 meta 声明启用样例。 */
async function enablePreview(page: Page) {
    await page.route('**/learning/progress**', async (route) => {
        if (!route.request().isNavigationRequest()) return route.fallback();
        const response = await route.fetch();
        const html = (await response.text()).replace(
            '<head>',
            '<head><meta name="learning-prototype-preview" content="true">',
        );
        await route.fulfill({ response, body: html });
    });
}

test.beforeEach(async ({ page }) => {
    await page.route('**/course-summary?*', (route) =>
        route.fulfill({
            json: { items: [], unavailable: [], next_offset: null },
        }),
    );
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({ json: { id: 'qa', name: '测试管理员', role: 'admin' } }),
    );
});

test('名单搜索、版本隔离、学员详情刷新和返回', async ({ page }) => {
    await enablePreview(page);
    await page.goto(base);
    await page.getByRole('textbox', { name: '搜索成员' }).fill('张明远');
    await expect(page.getByRole('link', { name: /^查看详情/ })).toHaveCount(1);
    await page.getByRole('link', { name: '查看详情 张明远' }).click();
    await expect(page.getByRole('heading', { name: '学员学习详情' })).toBeVisible();
    await expect(page).toHaveURL(/prototype-learner-01/);
    await page.reload();
    await expect(page.getByRole('heading', { name: /张明远/ })).toBeVisible();
    await expect(page.getByText('当前学习进度', { exact: true })).toBeVisible();
    await page.getByText('C语言 · v1', { exact: true }).click();
    await expect(page.getByText('第 1 章 · 开发环境与首个程序')).toBeVisible();
    await expect(page.getByText('配置编译器并运行Hello World。')).toBeVisible();
    await page.getByRole('link', { name: '返回学习情况' }).click();
    await expect(page.getByRole('textbox', { name: '搜索成员' })).toHaveValue('张明远');
    await page.goto(learner);
    await page.getByText('C 语言程序设计 · v2', { exact: true }).click();
    await expect(page.getByText('配置 C 语言开发环境')).toBeVisible();
    await page.getByText('C 语言程序设计 · v1', { exact: true }).click();
    await expect(page.getByText('旧版入门练习')).toBeVisible();
    await page.getByRole('button', { name: '学习之星' }).click();
    await expect(page.getByRole('dialog', { name: '学习之星' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
});

test('课程确认仅在当前样例生效，个人导出只包含当前学员', async ({ page }) => {
    await enablePreview(page);
    await page.goto(learner);
    await page.getByRole('button', { name: '老师直接确认' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox', { name: /v1/ }).first()).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /v2/ }).check();
    await dialog.getByRole('button', { name: '核对确认范围' }).click();
    await expect(dialog.getByRole('button', { name: '提交确认' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /保留章节记录及等级/ }).check();
    await dialog.getByRole('button', { name: '提交确认' }).click();
    await expect(page.getByText('已模拟确认', { exact: true })).toBeVisible();
    const confirmedCourse = page.locator('details').filter({ hasText: '已模拟确认' });
    await expect(confirmedCourse.getByText('完成进度 100%', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '个人导出' }).click();
    await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '个人导出' }).click();
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '确认导出' }).click();
    const download = await downloadPromise;
    const data = JSON.parse(await readFile((await download.path())!, 'utf8'));
    expect(data.demo).toBe(true);
    expect(data.student.id).toBe('demo-learner-01');
    expect(data.student.courses).toHaveLength(4);
    expect(data.exportType).toBe('table');
    await page.reload();
    await expect(page.getByRole('heading', { name: /林晓研/ })).toBeVisible();
    await expect(page.getByText('已模拟确认', { exact: true })).toHaveCount(0);
});

test('窄屏保持阅读顺序并处理空资料与未知学员', async ({ page }) => {
    await enablePreview(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/students/demo-learner-02');
    await expect(page.getByRole('heading', { name: /周知行/ })).toBeVisible();
    const courses = page.getByText('课程学习记录', { exact: true });
    const activity = page.getByText('最近学习动态', { exact: true });
    expect((await courses.boundingBox())!.y).toBeLessThan((await activity.boundingBox())!.y);
    await expect(page.getByText('暂无课程学习记录')).toBeVisible();
    await expect(page.getByText('暂无学习动态')).toBeVisible();
    await expect(page.getByText('暂未获得徽章')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.goto(base + '/students/unknown');
    await expect(page.getByText('未找到该学员')).toBeVisible();
    await expect(page.getByRole('link', { name: '返回学习情况' })).toBeVisible();
});

const sharedStudent = {
    id: 'shared-student-1',
    name: '真实接口学员',
    account: 'shared-1',
    training: 'active',
    school: '测试大学',
    grade: null,
    department: null,
    routeId: 'shared-route-1',
    route: '共享路线',
    routePublished: true,
    stage: '初阶',
    currentCourse: '共享课程',
    percent: 33,
    tutor: null,
    avatarUrl: null,
    engineerLevel: null,
};

const sharedDetail = {
    ...sharedStudent,
    courses: [
        {
            id: 'shared-course-1',
            name: '共享课程',
            version: null,
            state: 'learning',
            total: { done: 2, count: 6 },
            required: { done: 2, count: 3 },
            chapters: [
                {
                    id: 'shared-1',
                    name: '已解锁章节',
                    percent: 100,
                    accessible: true,
                    tasks: [
                        { id: 'shared-task-1', name: '共有任务', done: true, requirement: 'required', counts: true },
                    ],
                },
                { id: 'shared-2', name: '锁定章节', percent: null, accessible: false, tasks: [] },
            ],
        },
    ],
    events: [],
    badges: [{ id: 'shared-badge-1', name: '真实徽章', imageUrl: '/badge.png', description: null, earnedAt: null }],
};

test('发布统计失败可独立重试，接口缺数或零人不覆盖已发布路线在训名单', async ({ page }) => {
    let requests = 0;
    let rosterRequests = 0;

    await page.route('**' + api + '?offset=0', (route) => {
        rosterRequests++;
        return route.fulfill({ json: { items: [sharedStudent], next_offset: null } });
    });
    await page.route('**/released-course-stats*', (route) => {
        requests++;
        if (requests === 1) return route.fulfill({ status: 503 });
        const school = new URL(route.request().url()).searchParams.get('school');
        return route.fulfill({ json: { learning: school ? 0 : null, courses: [] } });
    });
    await page.goto(base);
    const members = page.getByRole('region', { name: '成员概况' });
    await expect(members.getByText('发布课程统计读取失败（HTTP 503）')).toBeVisible();
    const readsBeforeRetry = rosterRequests;
    await members.getByRole('button', { name: '重试发布课程统计' }).click();
    await expect(members.getByText(/发布课程统计读取失败/)).toHaveCount(0);
    await expect(members.getByRole('strong')).toHaveText(/^1\s*人$/);
    await expect.poll(() => requests).toBe(2);
    expect(rosterRequests).toBe(readsBeforeRetry);
    await page.goto(base + '?statsSchool=' + encodeURIComponent('测试大学'));
    await expect(members.getByRole('strong')).toHaveText(/^1\s*人$/);
    await expect.poll(() => requests).toBe(3);
});

test('按发布版本和院校核对六组名单，读取可重试', async ({ page }) => {
    const queries: Array<Record<string, string>> = [];
    let shouldFail = true;
    const versionId = '20000000-0000-4000-8000-000000000002';
    const completed = { account_id: 'stable-id', name: '测试学员', username: 'tester', percent: 100 };
    const learning = { account_id: 'learning-id', name: '在学学员', username: 'learning', percent: 50 };
    const notStarted = { account_id: 'unstarted-id', name: '未开始学员', username: 'unstarted', percent: 0 };
    const unknown = { account_id: 'unknown-id', name: '旧版本学员', username: 'previous', percent: null };

    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({ json: { items: [sharedStudent], next_offset: null } }),
    );
    await page.route('**/released-course-stats*', (route) =>
        route.fulfill({
            json: {
                learning: 1,
                courses: [
                    {
                        route_id: 'r1',
                        route_name: '路线一',
                        course_id: 'c1',
                        version_id: versionId,
                        stage: '高阶',
                        name: '系统实践',
                        expected: 4,
                        learning: 1,
                        completed: 1,
                        completion_percent: 25,
                    },
                ],
            },
        }),
    );
    await page.route('**/released-course-audit?*', (route) => {
        expect(route.request().method()).toBe('GET');
        queries.push(Object.fromEntries(new URL(route.request().url()).searchParams));
        if (shouldFail) return route.fulfill({ status: 503, json: { detail: '共享学习数据暂不可用' } });
        return route.fulfill({
            json: {
                expected: 4,
                learning: 1,
                completed: 1,
                completion_percent: 25,
                groups: {
                    expected: [completed, learning, notStarted, unknown],
                    learning: [learning],
                    completed: [completed],
                    not_started: [notStarted],
                    unknown: [unknown],
                    history: [],
                },
            },
        });
    });
    await page.goto(base + '?statsSchool=' + encodeURIComponent('测试大学'));
    const report = page.getByRole('region', { name: '正式课程汇总' });

    await report.getByRole('button', { name: '展开详情' }).click();
    await expect(report.getByRole('heading', { name: '高阶课程' })).toBeVisible();
    await report.getByRole('button', { name: '核对人数与名单' }).click();
    const dialog = page.getByRole('dialog', { name: '核对课程统计' });

    await expect(dialog.getByText(/HTTP 503/)).toBeVisible();
    const initialReads = queries.length;

    shouldFail = false;
    await dialog.getByRole('button', { name: '重试读取名单' }).click();
    await expect(dialog.getByText(/1 ÷ 4 = 25%/)).toBeVisible();
    await expect(dialog.getByRole('heading', { level: 3 })).toHaveText([
        '应学 · 4 人',
        '在学 · 1 人',
        '已学完 · 1 人',
        '未开始 / 无记录 · 1 人',
        '进度待核对 · 1 人',
        '范围内退出培训历史（不计分母） · 0 人',
    ]);
    await expect(dialog.getByRole('listitem').filter({ hasText: /测试学员.*tester.*stable-id.*100%/ })).toHaveCount(2);
    await expect(dialog.getByText('暂无人员')).toHaveCount(1);
    expect(queries).toHaveLength(initialReads + 1);
    expect(queries).toEqual(
        queries.map(() => ({
            route_id: 'r1',
            course_id: 'c1',
            version_id: versionId,
            school: '测试大学',
        })),
    );
});

test('核对名单区分发布资料缺失与必填名单格式错误', async ({ page }) => {
    const person = { account_id: 'unknown-id', name: '待核学员', username: null, percent: null };
    const course = {
        route_id: 'released-route',
        route_name: '发布路线',
        course_id: 'released-course',
        version_id: '20000000-0000-4000-8000-000000000003',
        stage: '初阶',
        name: '进阶开发',
        expected: 1,
        learning: null,
        completed: null,
        completion_percent: null,
    };
    let invalidGroup: 'expected' | 'unknown' | undefined;

    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({ json: { items: [sharedStudent], next_offset: null } }),
    );
    await page.route('**/released-course-stats*', (route) =>
        route.fulfill({ json: { learning: null, courses: [course] } }),
    );
    await page.route('**/released-course-audit?*', (route) =>
        route.fulfill({
            json: {
                expected: 1,
                learning: null,
                completed: null,
                completion_percent: null,
                groups: {
                    expected: invalidGroup === 'expected' ? null : [person],
                    learning: null,
                    completed: null,
                    not_started: null,
                    unknown: invalidGroup === 'unknown' ? null : [person],
                    history: null,
                },
            },
        }),
    );
    await page.goto(base);
    const report = page.getByRole('region', { name: '正式课程汇总' });

    await report.getByRole('button', { name: '展开详情' }).click();
    const auditButton = report.getByRole('button', { name: '核对人数与名单' });
    const dialog = page.getByRole('dialog', { name: '核对课程统计' });

    await auditButton.click();
    await expect(dialog.getByRole('heading', { level: 3 })).toHaveText([
        '应学 · 1 人',
        '在学 · —',
        '已学完 · —',
        '未开始 / 无记录 · —',
        '进度待核对 · 1 人',
        '范围内退出培训历史（不计分母） · —',
    ]);
    await expect(dialog.getByText('名单暂不可用')).toHaveCount(4);
    await expect(dialog.getByRole('listitem').filter({ hasText: /待核学员.*unknown-id/ })).toHaveCount(2);

    for (const key of ['unknown', 'expected'] as const) {
        await dialog
            .getByRole('button', { name: /^关\s*闭$/ })
            .last()
            .click();
        await expect(dialog).toBeHidden();
        invalidGroup = key;
        await auditButton.click();
        await expect(dialog.getByText('课程名单响应格式无效')).toBeVisible();
        await expect(dialog.getByRole('listitem')).toHaveCount(0);
    }
});

test('区分无发布课程、无初阶及发布版本缺数', async ({ page }) => {
    const course = {
        route_id: 'r',
        route_name: '发布路线',
        stage: '中阶',
        course_id: 'c',
        name: '进阶开发',
        expected: 3,
        learning: 1,
        completed: 1,
        completion_percent: 33,
    };
    let stats: {
        learning: number | null;
        courses: Array<
            | typeof course
            | (Omit<typeof course, 'learning' | 'completed' | 'completion_percent'> & {
                  learning: null;
                  completed: null;
                  completion_percent: null;
              })
        >;
    } = { learning: 0, courses: [] };

    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({
            json: { items: [sharedStudent], next_offset: null },
        }),
    );
    await page.route('**/released-course-stats*', (route) => route.fulfill({ json: stats }));
    await page.route('**/course-summary?*', (route) =>
        route.fulfill({
            json: { items: [], unavailable: [], next_offset: null },
        }),
    );
    const report = page.getByRole('region', { name: '正式课程汇总' });

    await page.goto(base);
    await expect(report.getByText('当前范围暂无已发布课程')).toBeVisible();
    await expect(page.getByRole('link', { name: /^查看详情/ })).toHaveCount(1);

    stats = { learning: 1, courses: [course] };
    await page.reload();
    await expect(report.getByText('已有发布课程，暂无初阶课程。展开详情可查看其他阶段。')).toBeVisible();
    await report.getByRole('button', { name: '展开详情' }).click();
    const card = report.getByRole('article', { name: '进阶开发' });

    await expect(card.getByText('33%')).toBeVisible();
    await expect(card.getByText('中阶')).toHaveCount(0);
    await expect(report.getByRole('heading', { name: '中阶课程' })).toBeVisible();

    stats = {
        learning: null,
        courses: [{ ...course, stage: '初阶', learning: null, completed: null, completion_percent: null }],
    };
    await page.reload();
    await expect(report.getByText('发布课程进度数据暂缺，相关统计显示为「—」。')).toBeVisible();
    await expect(card.getByText('—', { exact: true })).toHaveCount(3);
});

test('默认读取分页名单、未发布路线和只读详情', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'qa',
                name: '授课教师',
                role: 'admin',
                write_capabilities: { course_confirmation_write: true },
            },
        }),
    );
    await page.route('**/released-course-stats*', (route) => route.fulfill({ json: { learning: 0, courses: [] } }));
    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({
            json: {
                items: [
                    { id: 'shared-student-2', name: null, account: null, training: null, percent: null, routeId: null },
                ],
                next_offset: 1,
            },
        }),
    );
    await page.route('**' + api + '?offset=1', (route) =>
        route.fulfill({ json: { items: [{ ...sharedStudent, routePublished: false }], next_offset: null } }),
    );
    await page.route('**' + api + '/shared-student-1', (route) =>
        route.fulfill({ json: { ...sharedDetail, routePublished: false } }),
    );
    await page.route('**' + api + '/shared-student-2', (route) =>
        route.fulfill({
            json: {
                id: 'shared-student-2',
                name: null,
                account: null,
                training: null,
                percent: null,
                courses: [],
                events: [],
                badges: [],
            },
        }),
    );
    await page.route('**/badge.png', (route) =>
        route.fulfill({
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle r="6" cx="8" cy="8"/></svg>',
        }),
    );
    await page.goto(base + '?learning-prototype-preview=true');
    await expect(page.getByRole('link', { name: /^查看详情/ })).toHaveCount(2);
    await expect(page.getByText('测试大学', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '集体导出' })).toBeEnabled();
    const members = page.getByRole('region', { name: '成员概况' });
    await expect(members.getByRole('strong')).toHaveText(/^0\s*人$/);
    await expect(page.getByText('张明远')).toHaveCount(0);
    await page.getByRole('combobox', { name: '学习路线' }).click();
    await page.getByText('共享路线（未发布）', { exact: true }).click();
    await expect(page.getByRole('link', { name: /^查看详情/ })).toHaveCount(1);
    await page.getByRole('textbox', { name: '搜索成员' }).fill('shared-1');
    await expect(page.getByRole('link', { name: '查看详情 真实接口学员' })).toHaveAttribute(
        'href',
        /[?&]q=shared-1(?:&|$)/,
    );
    await page.getByRole('link', { name: '查看详情 真实接口学员' }).click();
    await expect(page.getByRole('heading', { name: /真实接口学员/ })).toBeVisible();
    await expect(page.getByText('共享路线（未发布）', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '老师直接确认' }).click();
    await expect(page.getByText('暂无可确认的报名版本。')).toBeVisible();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const downloads: string[] = [];
    page.on('download', (item) => downloads.push(item.suggestedFilename()));
    const exportButton = page.getByRole('button', { name: '个人导出' });
    const preview = page.getByRole('dialog', { name: '个人学习情况导出' });
    await exportButton.click();
    await expect(preview.getByText('真实接口学员 · shared-1')).toBeVisible();
    await expect(preview.getByRole('cell', { name: '共享课程' })).toBeVisible();
    await preview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(preview).toBeHidden();
    expect(downloads).toEqual([]);
    await exportButton.click();
    const download = page.waitForEvent('download');
    await preview.getByRole('button', { name: '确认导出' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('学员学习记录.csv');
    const csv = await readFile(await file.path(), 'utf8');
    expect(csv).toContain('共有任务');
    expect(csv).toContain('shared-1');
    expect(csv).not.toContain('shared-student-2');
    await expect(page.getByText('完成进度 33%（2/6）')).toBeVisible();
    await expect(preview).toBeHidden();
    await page.locator('summary').filter({ hasText: '共享课程' }).click();
    await expect(page.getByText('必修进度 67%（2/3）')).toBeVisible();
    await expect(page.getByText('未解锁', { exact: true })).toBeVisible();
    await expect(page.getByText('共有任务', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '真实徽章' }).locator('img')).toHaveAttribute('src', '/badge.png');
    await page.getByRole('link', { name: '返回学习情况' }).click();
    await expect(page.getByRole('textbox', { name: '搜索成员' })).toHaveValue('shared-1');
    await expect(page).toHaveURL(/route=shared-route-1/);
    await page.goto(base + '/students/shared-student-2');
    await expect(page.getByRole('heading', { name: /未填写姓名/ })).toBeVisible();
    await expect(page.getByText('培训状态未记录')).toBeVisible();
});

// 名单概况独立于发布课程统计，校验院校参数后返回无发布课程的结果。
async function mockEmptyCourseStats(page: Page, school: string | null) {
    const path = '/api/auth/learning/progress/released-course-stats';

    await page.route(
        (url) => url.pathname === path,
        (route) => {
            const params = new URL(route.request().url()).searchParams;

            expect(route.request().method()).toBe('GET');
            expect(Object.fromEntries(params)).toEqual(school === null ? {} : { school });
            return route.fulfill({ json: { learning: 0, courses: [] } });
        },
    );
}

// 课程区不再批量操作。按四份个人详情验证各类回执，确认不会带上其他学员。
test('K2-01 #81 个人教师确认按固定版本和当前学员提交并回读四类回执', async ({ page }) => {
    const outcomes = [
        ['confirmed', '已确认'],
        ['already_completed', '此前已完成'],
        ['not_enrolled', '未报名此课程'],
        ['version_mismatch', '报名版本不符'],
    ];
    const versionId = '11111111-1111-4111-8111-111111111111';
    const saved: string[][] = [];
    const reads = new Map<string, number>();

    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'teacher',
                name: '授课教师',
                role: 'admin',
                write_capabilities: { course_confirmation_write: true },
            },
        }),
    );
    await page.route('**' + api + '/qa-*', (route) => {
        const id = new URL(route.request().url()).pathname.split('/').pop()!;

        reads.set(id, (reads.get(id) ?? 0) + 1);
        return route.fulfill({
            json: {
                ...sharedDetail,
                id,
                account: id,
                courses: [{ ...sharedDetail.courses[0], versionId, version: 1 }],
            },
        });
    });
    await page.route('**/api/auth/learning/course-confirmations', (route) => {
        const request = route.request();
        const body = request.postDataJSON();
        const [result] = outcomes[saved.length];

        expect(request.method()).toBe('POST');
        expect(body).toMatchObject({
            course_id: 'shared-course-1',
            version_id: versionId,
            evidence: '隔离测试依据',
            account_ids: ['qa-' + result],
        });
        expect(body.idempotency_key).toBeTruthy();
        saved.push(body.account_ids);
        return route.fulfill({
            json: {
                confirmation_id: '22222222-2222-4222-8222-222222222222',
                items: [{ account_id: body.account_ids[0], result }],
            },
        });
    });

    for (const [result, label] of outcomes) {
        const id = 'qa-' + result;

        await page.goto(base + '/students/' + id);
        await page.getByRole('button', { name: '老师直接确认' }).click();
        await page.getByRole('combobox', { name: '选择报名课程' }).click();
        await page.getByText('共享课程 · v1', { exact: true }).last().click();
        await page.getByRole('button', { name: '核对报名与依据' }).click();
        const dialog = page.getByRole('dialog', { name: '教师确认课程完成' });
        const submit = dialog.getByRole('button', { name: '提交课程确认' });

        await expect(dialog.getByRole('combobox', { name: '确认学员' })).toBeDisabled();
        await expect(submit).toBeDisabled();
        await dialog.getByRole('textbox', { name: '确认依据', exact: true }).fill('隔离测试依据');
        await dialog.getByRole('checkbox').check();
        await submit.click();
        await expect(dialog.getByLabel('确认回执').getByRole('listitem')).toHaveText(['真实接口学员 · ' + label]);
        await expect(submit).toBeDisabled();
        await expect.poll(() => reads.get(id)).toBeGreaterThanOrEqual(2);
    }
    expect(saved).toEqual(outcomes.map(([result]) => ['qa-' + result]));
});

test('正式入口处理失败、空名单和未知学员且不回退到演示', async ({ page }) => {
    await mockEmptyCourseStats(page, null);
    let status = 503;
    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({ status, json: { items: [], next_offset: null } }),
    );
    await page.route('**' + api + '/demo-learner-01', (route) => route.fulfill({ status: 404 }));
    await page.goto(base);
    await expect(page.getByText('名单加载失败')).toBeVisible();
    await expect(page.getByText('张明远')).toHaveCount(0);
    status = 200;
    await page.getByRole('button', { name: /^重\s*试$/ }).click();
    await expect(page.getByText('没有符合条件的成员')).toBeVisible();
    await expect(page.getByRole('navigation', { name: '演示学员详情' })).toHaveCount(0);
    await page.goto(learner);
    await expect(page.getByText('未找到该学员')).toBeVisible();
    await expect(page.getByText('林晓研')).toHaveCount(0);
});

// 验证正式统计卡在宽窄布局下保留真实口径和明细操作。
test('发布课程概览、院校筛选与集体导出预览', async ({ page }, testInfo) => {
    const errors: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({
            json: { items: [sharedStudent], next_offset: null },
        }),
    );
    await page.route('**/course-summary?*', (route) =>
        route.fulfill({
            json: {
                items: [
                    {
                        course_id: 'c',
                        version_id: null,
                        version_number: null,
                        name: 'C 语言',
                        enrolled: 3,
                        completed: 0,
                        completion_percent: 0,
                    },
                ],
                unavailable: ['camp_periods', 'enrollment_version'],
                next_offset: null,
            },
        }),
    );
    await page.route('**/released-course-stats*', (route) => {
        const school = new URL(route.request().url()).searchParams.get('school');

        return route.fulfill({
            json: {
                learning: 2,
                courses: [
                    {
                        route_id: 'r',
                        route_name: '路线一',
                        stage: '初阶',
                        course_id: 'c',
                        name: 'C 语言发布版',
                        expected: school ? 2 : 4,
                        learning: 1,
                        completed: 1,
                        completion_percent: school ? 50 : 25,
                    },
                ],
            },
        });
    });
    await page.setViewportSize({ width: 1685, height: 919 });
    await page.goto(base);
    const members = page.getByRole('region', { name: '成员概况' });
    const report = page.getByRole('region', { name: '正式课程汇总' });
    await expect(members.getByText('一共在学')).toBeVisible();
    await expect(members.getByRole('strong')).toHaveText(/^1\s*人$/);
    const card = report.getByRole('article', { name: 'C 语言发布版' });

    await expect(card.getByText('在学 1 人')).toBeVisible();
    await expect(card.getByText('25%', { exact: true })).toBeVisible();
    await expect(report.getByText(/训练营期次数据暂缺/)).toBeHidden();
    const wideMembers = (await members.boundingBox())!;
    const wideReport = (await report.boundingBox())!;

    expect(wideMembers.x + wideMembers.width).toBeLessThan(wideReport.x);
    await report.getByRole('button', { name: '展开详情' }).click();
    await report.getByRole('combobox', { name: '统计院校' }).click();
    await page.getByText('测试大学', { exact: true }).last().click();
    await expect(page).toHaveURL(/statsSchool=/);
    await expect(card.getByText('50%', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '集体导出' }).click();
    const dialog = page.getByRole('dialog', { name: '集体学习情况导出' });

    await expect(dialog.getByText('C 语言发布版')).toBeVisible();
    await expect(dialog.getByText('学习路线：全部路线')).toBeVisible();
    await expect(dialog.getByText('实际在学人数：1 人')).toBeVisible();
    await expect(dialog.getByText('统计院校：测试大学')).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '路线名单工程师认定人数' })).toBeVisible();
    const certification = dialog.getByRole('list', { name: '四级认定人数' });
    await expect(certification.getByRole('listitem')).toHaveText([
        '初阶：暂缺',
        '中阶：暂缺',
        '高阶：暂缺',
        '卓越：暂缺',
    ]);
    await dialog.getByRole('button', { name: '预览导出反馈' }).click();
    await expect(dialog.getByText('预览已更新，本次未生成导出文件。')).toBeVisible();
    await dialog.getByRole('checkbox', { name: '纳入已退出培训的历史学员' }).check();
    await expect(dialog.getByText('预览已更新，本次未生成导出文件。')).toBeHidden();
    await dialog.screenshot({ path: testInfo.outputPath('group-progress-preview.png') });
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    await report.getByRole('button', { name: '收起详情' }).click();
    await expect(report.getByText('测试大学', { exact: true }).last()).toBeVisible();
    await expect(card.getByText('50%', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 800, height: 919 });
    const narrowMembers = (await members.boundingBox())!;
    const narrowReport = (await report.boundingBox())!;

    expect(narrowMembers.y + narrowMembers.height).toBeLessThan(narrowReport.y);
    expect(narrowReport.x + narrowReport.width).toBeLessThanOrEqual(800);
    expect(errors).toEqual([]);
});

test('折叠只预览前四门初阶课，重名标路线，网格随视口调整', async ({ page }) => {
    const course = (i: number, stage = '初阶') => ({
        route_id: 'r' + i,
        route_name: '路线' + i,
        course_id: 'c' + i,
        version_id: 'v' + i,
        stage,
        name: i < 3 ? '同名课程' : '课程' + i,
        expected: i === 1 ? 0 : 4,
        learning: 0,
        completed: 0,
        completion_percent: 0,
    });

    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({
            json: { items: [sharedStudent], next_offset: null },
        }),
    );
    await page.route('**/released-course-stats*', (route) =>
        route.fulfill({
            json: {
                learning: 0,
                courses: [course(1), course(2), course(3), course(4), course(5), course(6, '拓展')],
            },
        }),
    );
    await page.setViewportSize({ width: 1685, height: 919 });
    await page.goto(base);
    const report = page.getByRole('region', { name: '正式课程汇总' });
    const cards = report.getByRole('article');

    await expect(report.getByText('6门课程')).toBeVisible();
    await expect(report.getByText('初阶课程概览 · 展示 4 / 5 门')).toBeVisible();
    await expect(cards).toHaveCount(4);
    await expect(cards.nth(0).getByText('路线1')).toBeVisible();
    await expect(cards.nth(1).getByText('路线2')).toBeVisible();
    await expect(cards.nth(0).getByText('—', { exact: true })).toBeVisible();
    await expect(cards.nth(1).getByText('0%', { exact: true })).toBeVisible();
    const tops = () => cards.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().y));
    const preview = await tops();

    expect(preview[0]).toBe(preview[1]);
    expect(preview[2]).toBeGreaterThan(preview[1]);
    await report.getByRole('button', { name: '展开详情' }).click();
    await expect(report.getByRole('heading', { name: '拓展课程' })).toBeVisible();
    await expect(cards).toHaveCount(6);
    const expanded = await tops();

    expect(expanded.slice(0, 4)).toEqual(Array(4).fill(expanded[0]));
    expect(expanded[4]).toBeGreaterThan(expanded[3]);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await tops();

    expect(mobile[2]).toBeGreaterThan(mobile[0]);
    expect((await report.boundingBox())!.width).toBeLessThanOrEqual(390);
});

// DEC-083 采用名单口径，已完成和未开始都计入已发布路线的在训人数。
test('课程区不提供报名明细或批量确认，名单概况和集体导出按路线去重', async ({ page }) => {
    const roster = [
        { ...sharedStudent, school: '深圳大学', percent: 100 },
        { ...sharedStudent, id: 's2', camp_departments: ['训练营'], percent: 0 },
        { ...sharedStudent, id: 's3', percent: 50 },
        { ...sharedStudent, id: 's4', training: 'withdrawn' },
        { ...sharedStudent, id: 's5', routeId: 'draft', route: '另一条路线', routePublished: false },
        { ...sharedStudent, id: 's6', routeId: null, route: null, routePublished: false },
    ];
    const oldRequests: string[] = [];

    await mockEmptyCourseStats(page, '测试大学');
    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({ json: { items: roster, next_offset: null } }),
    );
    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;

        if (path.endsWith('/course-summary') || path.endsWith('/course-confirmations')) oldRequests.push(path);
    });
    await page.goto(base + '?statsSchool=' + encodeURIComponent('测试大学'));
    const report = page.getByRole('region', { name: '正式课程汇总' });
    const members = page.getByRole('region', { name: '成员概况' });

    await expect(members.getByRole('strong')).toHaveText(/^3\s*人$/);
    await expect(members.getByText('深大协会在学').locator('..')).toHaveText(/深大协会在学\s*1\s*人/);
    await expect(members.getByText('卓工训练营在学').locator('..')).toHaveText(/卓工训练营在学\s*1\s*人/);
    await report.getByRole('button', { name: '展开详情' }).click();
    await expect(report.getByRole('button', { name: /报名明细|教师确认/ })).toHaveCount(0);
    await expect(report.getByRole('table', { name: '课程报名明细' })).toHaveCount(0);
    await page.getByRole('button', { name: '集体导出' }).click();
    const preview = page.getByRole('dialog', { name: '集体学习情况导出' });

    await expect(preview.getByText('实际在学人数：3 人')).toBeVisible();
    await expect(preview.getByText(/样例模式/)).toHaveCount(0);
    expect(oldRequests).toEqual([]);
});

// 验证名单展示分页，并保留导出预览的完整筛选范围。
test('学习名单每页二十人且筛选回首页', async ({ page }) => {
    await mockEmptyCourseStats(page, null);
    const students = Array.from({ length: 23 }, (_, index) => ({
        ...sharedStudent,
        id: 'roster-' + (index + 1),
        name: '测试学员 ' + (index + 1),
        account: 'roster-' + (index + 1),
    }));
    const errors: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**' + api + '?offset=0', (route) =>
        route.fulfill({
            json: { items: students.slice(0, 12), next_offset: 12 },
        }),
    );
    await page.route('**' + api + '?offset=12', (route) =>
        route.fulfill({
            json: { items: students.slice(12), next_offset: null },
        }),
    );
    await page.goto(base);
    const list = page.getByRole('region', { name: '学习名单' });
    await expect
        .poll(() =>
            list
                .locator('.roster-table .ant-table-thead th')
                .first()
                .evaluate((element) => getComputedStyle(element).textAlign),
        )
        .toBe('center');
    const schoolFilter = list.getByRole('button', { name: '学校筛选' });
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
            list
                .locator('.roster-table .ant-table-tbody tr')
                .first()
                .locator('td')
                .evaluateAll((cells) => cells.every((cell) => getComputedStyle(cell).textAlign === 'center')),
        )
        .toBe(true);
    await expect
        .poll(() => list.locator('.ant-table-content').evaluate((element) => element.scrollWidth))
        .toBeGreaterThanOrEqual(1350);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect
        .poll(() => list.locator('.ant-table-content').evaluate((element) => element.scrollWidth > element.clientWidth))
        .toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    const links = list.getByRole('link', { name: /^查看详情/ });
    const pagination = list.getByRole('navigation', { name: '学习名单分页' });
    const search = list.getByRole('textbox', { name: '搜索成员' });

    await expect(links).toHaveCount(20);
    await pagination.getByRole('button', { name: '下一页' }).click();
    await expect(links).toHaveCount(3);
    await expect(links.first()).toHaveAccessibleName('查看详情 测试学员 21');
    await expect(pagination.getByRole('button', { name: '下一页' })).toBeDisabled();
    await expect(list.getByRole('status')).toContainText('23');
    await page.getByRole('button', { name: '集体导出' }).click();
    const exportDialog = page.getByRole('dialog', { name: '集体学习情况导出' });

    await expect(exportDialog.getByText(/导出预览 23 人/)).toBeVisible();
    await exportDialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    await search.fill('roster-1');
    await expect(pagination.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page');
    await expect(page).not.toHaveURL(/rosterPage=/);
    await expect(links).toHaveCount(11);
    expect(errors).toEqual([]);
});
