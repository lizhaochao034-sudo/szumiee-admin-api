// 使用正式组织、任期路由与独占 PostgreSQL 验证浏览器提交和回读。
import { test, expect, type Page } from './isolatedTest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';

const fixture = String.raw`
import importlib, socket, sys, threading
from pathlib import Path
sys.path.insert(0, 'tests')
from postgres_fixture import run_isolated
import uvicorn
case = importlib.import_module(sys.argv[1] + '_postgres')
original = case.request
apps = []
def capture(app, *args, **kwargs):
    apps[:] = [app]
    return original(app, *args, **kwargs)
case.request = capture
def serve(db):
    case.scenario(db)
    app = apps[0]
    if sys.argv[1] == 'assistant_appointments':
        db.execute("INSERT INTO zg.account VALUES ('d', '丁', NULL, NULL, ROW('教研部'))")
    if sys.argv[1] == 'assistant_scopes':
        # 后端回归结束时样本已完成训练营登记并被撤任。浏览器从先前的课程分工开始。
        db.execute('''
            DELETE FROM zg.admin_assistant_revocation WHERE term_id='term/1';
            DELETE FROM zg.admin_assistant_appointment WHERE term_id='term/1';
            DELETE FROM zg.admin_assistant_scope_revision WHERE term_id='term/1' AND revision > 1;
            UPDATE zg.account_term SET ended_at=NULL WHERE term_id='term/1';
            UPDATE zg.teaching_assignment SET ended_at=NULL WHERE term_id='term/1' AND course_id='new';
            INSERT INTO zg.classroom VALUES ('room2', '二号教室'), ('room3', '三号教室');
            CREATE TYPE zg.duties AS (department text);
            ALTER TABLE zg.account ADD COLUMN "职务" zg.duties;
            UPDATE zg.account SET camp_periods=ARRAY[2026], "职务"=ROW('教研部') WHERE account_id='member';
        ''')
        from app.learning.version.router import router as versions_router
        from app.learning.course.router import router as courses_router
        app.include_router(versions_router)
        app.include_router(courses_router)
        db.execute("""
            ALTER TABLE zg.course ADD COLUMN description text,
                ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
            CREATE TABLE zg.chapter (course_id text REFERENCES zg.course);
            INSERT INTO zg.course (course_id, status, name) VALUES
                ('course-release','active','正式课当前草稿'), ('course-draft','active','仅有草稿的课程');
        """)
        db.execute(Path('migrations/shared/admin_course_versions.sql').read_text())
        db.execute("""
            INSERT INTO zg.admin_course_version (course_id, version_id, version_number, draft_revision,
                                                 name, snapshot, published_by)
            VALUES ('course-release', '2e2578d3-0295-4210-a989-58af2a682462', 1, repeat('0', 64),
                    '隔离正式课程', '{}', 'operator')
        """)
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    sock.listen(32)
    server = uvicorn.Server(uvicorn.Config(app, log_level='error'))
    def close():
        sys.stdin.buffer.read()
        server.should_exit = True
    threading.Thread(target=close, daemon=True).start()
    print(sock.getsockname()[1], flush=True)
    server.run(sockets=[sock])
run_isolated(serve, learning_user='organization_reader' if sys.argv[1] == 'organizations' else 'course_writer')
`;

async function useFixture(page: Page, name: string, work: () => Promise<void>) {
    const cwd = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    const child = spawn(resolve(cwd, '.venv/bin/python'), ['-u', '-c', fixture, name], { cwd });
    const ended = once(child, 'exit');
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    const lines = createInterface({ input: child.stdout });
    const port = await Promise.race([
        once(lines, 'line').then(([line]) => Number(line)),
        ended.then(([code]) => {
            throw new Error('组织隔离服务启动失败：' + code);
        }),
    ]);
    try {
        await page.route('**/api/auth/**', async (route) => {
            const path = new URL(route.request().url());
            if (path.pathname === '/api/auth/me') {
                await route.fulfill({
                    json: {
                        id: 'operator',
                        role: 'super_admin',
                        name: '验收管理员',
                        write_capabilities: { member_write: true },
                    },
                });
            } else if (name === 'assistant_appointments' && path.pathname === '/api/auth/members') {
                const items = [
                    { account_id: 'a', name: '甲' },
                    { account_id: 'b', name: '乙' },
                    { account_id: 'legacy', name: '丙' },
                    { account_id: 'd', name: '丁' },
                ];
                await route.fulfill({ json: { items, next_offset: null } });
            } else if (path.pathname === '/api/auth/members') {
                const items = [
                    { account_id: 'a', name: '甲' },
                    { account_id: 'c', name: '丙' },
                ];
                await route.fulfill({ json: { items, next_offset: null } });
            } else if (
                name === 'assistant_scopes' &&
                path.pathname === '/api/auth/teaching-assistants/options' &&
                !path.search
            ) {
                await route.fulfill({
                    json: {
                        grades: ['2026级'],
                        courses: { unknown: '未分配课程', 'course-release': '正式课当前草稿' },
                        rooms: { '2026': { room2: '二号教室', room3: '三号教室' } },
                    },
                });
            } else if (name === 'assistant_scopes' && path.pathname === '/api/auth/seating/classrooms') {
                await route.fulfill({
                    json: {
                        items: [
                            { classroom_id: 'room2', name: '二号教室' },
                            { classroom_id: 'room3', name: '三号教室' },
                        ],
                    },
                });
            } else {
                const target = 'http://127.0.0.1:' + port + path.pathname + path.search;
                const response = await route.fetch({
                    url: target,
                    headers: {
                        ...route.request().headers(),
                        origin: 'http://127.0.0.1:5173',
                    },
                });
                await route.fulfill({ response });
            }
        });
        await work();
    } finally {
        child.stdin.end();
        await ended;
    }
}

async function confirmChange(page: Page, label: string) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('button', { name: '确认提交' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('年度训练营组长设置、冲突保护及撤销回读', async ({ page }) => {
    await useFixture(page, 'organizations', async () => {
        await page.goto('/people/departments?camp_year=2026');
        const campCard = page.getByRole('article', { name: /2026 年训练营/ });
        await expect(campCard).toContainText('4 位成员');
        await expect(campCard).toContainText('在训 3 人');
        await expect(campCard).toContainText('参与学校 2 所');
        await expect(campCard.getByText('0 人', { exact: true })).toBeVisible();
        await campCard.getByRole('button', { name: /管理训练营/ }).click();
        await page.getByRole('button', { name: '新增 / 管理组长' }).click();
        const management = page.getByRole('dialog', { name: '新增 / 管理组长' });
        const search = management.getByRole('textbox', { name: '搜索组长候选' });
        await search.fill('login-a');
        await management.getByRole('checkbox', { name: /甲 · login-a/ }).check();
        await search.fill('login-d');
        await management.getByRole('checkbox', { name: /丁 · login-d/ }).check();
        await expect(management.getByRole('region', { name: '拟变更名单' })).toContainText('甲');
        await expect(management.getByRole('region', { name: '拟变更名单' })).toContainText('丁');
        await confirmChange(page, '核对组长变更');
        await expect(page.getByRole('checkbox', { name: '选择 甲' })).toBeVisible();
        await page.goto('/people/departments?camp_year=2026');
        await expect(campCard.getByText('2 人', { exact: true })).toBeVisible();
        await campCard.getByRole('button', { name: /管理训练营/ }).click();
        const leaderSearch = page.getByRole('textbox', { name: '搜索现任组长' });
        const selectVisible = page.getByRole('checkbox', { name: '全选当前搜索结果' });
        await leaderSearch.fill('login-a');
        await selectVisible.check();
        await leaderSearch.fill('login-d');
        await selectVisible.check();
        await expect(page.getByText('已选 2 位组长', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '批量撤销组长' }).click();
        const preview = page.getByRole('dialog', { name: '批量撤销组长' });
        await expect(preview).toContainText('甲');
        await expect(preview).toContainText('丁');
        await preview.getByRole('button', { name: '确认提交' }).click();
        await expect(page.getByText('暂无组长')).toBeVisible();
        await page.goto('/people/departments?camp_year=2026');
        await expect(campCard.getByText('0 人', { exact: true })).toBeVisible();
        // 年度名单只展示匹配的训练营。清除年度后再校验普通部门的兼任职务。
        await expect(page.getByRole('button', { name: /engineering.*core/ })).toHaveCount(0);
        await page.goto('/people/departments');
        await expect(page.getByRole('button', { name: /engineering.*core/ })).toBeVisible();
        await page.getByRole('button', { name: /engineering.*core/ }).click();
        await page.getByRole('button', { name: '兼任职务筛选' }).click();
        const duty = page.getByRole('combobox', { name: '兼任职务筛选' });
        const memberWithDuty = page.getByRole('row').filter({ has: page.getByRole('cell', { name: '甲 login-a' }) });
        const member = page.getByRole('row').filter({ has: page.getByRole('cell', { name: '丙 login-c' }) });

        await expect(memberWithDuty.getByRole('cell', { name: 'other · 外部职务' })).toBeVisible();
        await duty.click();
        await page.locator('.ant-select-item-option-content:visible').filter({ hasText: 'other · 外部职务' }).click();
        await expect(memberWithDuty).toBeVisible();
        await expect(member).toHaveCount(0);
        await duty.click();
        await page.locator('.ant-select-item-option-content:visible').filter({ hasText: '无其他部门职务' }).click();
        await expect(member).toBeVisible();
        await expect(memberWithDuty).toHaveCount(0);

        await page.getByRole('button', { name: '清空筛选' }).click();
        await expect(memberWithDuty).toBeVisible();
        await expect(member).toBeVisible();
        await member.getByRole('button', { name: '设置职务' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('combobox', { name: '部门职务' }).click();
        await page.getByRole('option', { name: '成员', exact: true }).click();
        await dialog.getByRole('button', { name: /下.*一.*步/ }).click();
        await dialog.getByRole('button', { name: '确认提交' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(member.getByRole('cell', { name: 'engineering/core · 成员' })).toBeVisible();
    });
});

test('助教任命、撤销与重新任命的回执', async ({ page }) => {
    await useFixture(page, 'assistant_appointments', async () => {
        await page.goto('/people/tutors');
        await page.getByRole('button', { name: /任命助教/ }).click();
        const dialog = page.getByRole('dialog', { name: '任命助教' });
        const candidates = dialog.locator('[aria-label="候选学员"]');

        await expect(dialog.getByLabel('任命类别')).toBeVisible();
        await expect(candidates).toContainText('丁');
        await dialog.getByRole('checkbox', { name: /丁/ }).check();
        await expect(dialog.getByText('已勾选 1 人')).toBeVisible();
        await dialog.getByRole('button', { name: '确认任命' }).click();
        await expect(dialog.getByRole('list', { name: '任命回执' })).toContainText('丁：已任命');
        await dialog.getByRole('button', { name: /完\s*成/ }).click();
        const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: '丁', exact: true }) });

        await expect(row).toHaveCount(1);
        await row.getByRole('checkbox').check();
        await page.getByRole('button', { name: /撤销所选任期/ }).click();
        await expect(page.getByRole('main').getByRole('alert')).toContainText('丁：已撤销');
        await expect(row).toHaveCount(0);
        await page.getByRole('button', { name: /任命助教/ }).click();
        const again = page.getByRole('dialog', { name: '任命助教' });
        await again.getByRole('checkbox', { name: /丁/ }).check();
        await again.getByRole('button', { name: '确认任命' }).click();
        await expect(again.getByRole('list', { name: '任命回执' })).toContainText('丁：已任命');
        await expect(page.getByRole('main').getByRole('alert')).toContainText('丁：已任命');
    });
});

test('助教范围整组保存后重新读取', async ({ page }) => {
    test.setTimeout(60_000);
    await useFixture(page, 'assistant_scopes', async () => {
        await page.goto('/people/tutors');
        await page.getByRole('button', { name: '负责范围筛选' }).click();
        await selectScope(page, '负责范围类型', '协会');
        await selectScope(page, '负责年级', '2026级');
        await selectScope(page, '负责课程', '未分配课程');
        await expect(page.getByText('没有符合条件的助教')).toBeVisible();
        await page.getByRole('heading', { name: '助教管理' }).click();
        await page.getByRole('button', { name: '清空筛选' }).click();
        const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: '甲', exact: true }) });

        await expect(row).toContainText('新课程');
        await row.getByRole('button', { name: '调整', exact: true }).click();
        const editor = page.getByRole('dialog', { name: '调整助教分配' });
        await expect(editor.getByRole('checkbox', { name: '新课程（当前）' })).toBeChecked();
        await expect(editor.getByRole('checkbox', { name: '正式课当前草稿' })).toHaveCount(1);
        await expect(editor.getByRole('checkbox', { name: '仅有草稿的课程' })).toHaveCount(0);
        await editor.getByRole('checkbox', { name: '正式课当前草稿' }).check();
        const saved = page.waitForResponse(
            (response) =>
                response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith('/assignments'),
        );
        await editor.getByRole('button', { name: /保\s*存/ }).click();
        const receipt = await saved;

        expect(receipt.status()).toBe(200);
        expect((await receipt.json())['course_ids'].sort()).toEqual(['course-release', 'new']);
        await expect(page.getByText('助教分工已保存并核对')).toBeVisible();
        await page.reload();
        await expect(row).toContainText('正式课当前草稿');
        await row.getByRole('button', { name: '调整', exact: true }).click();
        const campEditor = page.getByRole('dialog', { name: '调整助教分配' });
        // antd Select 的选项在 portal 内且带展开动画，用键盘选择更稳定。
        await campEditor.getByLabel('分配类型').click();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(campEditor.getByText(/切换为卓工训练营助教/)).toBeVisible();
        await campEditor.getByLabel('营期年份').click();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(campEditor.getByRole('checkbox', { name: '二号教室' })).toBeVisible();
        await campEditor.getByRole('checkbox', { name: '二号教室' }).check();
        const savedCamp = page.waitForResponse(
            (response) =>
                response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith('/assignments'),
        );
        await campEditor.getByRole('button', { name: /保\s*存/ }).click();
        const campReceipt = await savedCamp;
        const campBody = await campReceipt.json();

        expect(campReceipt.status()).toBe(200);
        expect(campBody['classroom_ids']).toEqual(['room2']);
        expect(campBody['course_ids']).toEqual([]);
        await expect(page.getByText('助教分工已保存并核对')).toBeVisible();
        await page.reload();
        await expect(row).toContainText('训练营助教');
        await expect(row).toContainText('2026年 · 二号教室');
    });
});

test('助教列表导航、命中筛选与类型色签', async ({ page }, testInfo) => {
    const errors: string[] = [];
    const revision = '0'.repeat(64);
    const emptyScope = { revision, course_ids: [], grades: [], route_ids: [], classroom_ids: [] };
    const rows = [
        { name: '样例小卓', title: '协会助教', school: '样例工学院', scope: { ...emptyScope, course_ids: ['C-01'] } },
        {
            name: '样例小工',
            title: '训练营助教',
            school: '样例技术学院',
            scope: { ...emptyScope, classroom_ids: ['B'] },
        },
        { name: '样例小林', title: '协会助教', school: null, scope: emptyScope },
        { name: '样例小陈', title: '助教', school: '样例工学院', scope: null },
    ].map((item, index) => ({
        assistant_id: 'sample-term-' + index,
        account_id: 'sample-' + index,
        name: item.name,
        school: item.school,
        title: item.title,
        started_at: '2026-09-01',
        ended_at: null,
        assignments: item.scope,
        active_course_ids: item.scope?.course_ids ?? [],
    }));

    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.route('**/api/auth/**', async (route) => {
        const { pathname, searchParams } = new URL(route.request().url());

        if (pathname.endsWith('/me')) {
            await route.fulfill({
                json: {
                    id: 'operator',
                    role: 'super_admin',
                    name: '样例管理员',
                    write_capabilities: { member_write: true },
                },
            });
        } else if (pathname.endsWith('/overview')) {
            await route.fulfill({ json: { active_assistants: 4, unavailable: [] } });
        } else if (pathname.endsWith('/members/sample-0')) {
            await route.fulfill({ json: { account_id: 'sample-0', name: '样例小卓', roles: ['ta'] } });
        } else if (pathname.endsWith('/learning/courses')) {
            await route.fulfill({
                json: {
                    items: [
                        { course_id: 'C-01', status: 'active' },
                        { course_id: 'draft', status: 'active' },
                    ],
                    next_offset: null,
                },
            });
        } else if (pathname.endsWith('/versions')) {
            const items = pathname.endsWith('/C-01/versions')
                ? [{ course_id: 'C-01', status: 'published', name: '样例 C 语言 · 初阶' }]
                : [];
            await route.fulfill({ json: { items, next_offset: null } });
        } else if (pathname.endsWith('/teaching-assistants/options')) {
            await route.fulfill({
                json: { grades: ['2026级'], courses: { 'C-01': '样例 C 语言 · 初阶' }, rooms: {} },
            });
        } else if (pathname.endsWith('/teaching-assistants')) {
            const query = searchParams.get('q') ?? '';
            const course = searchParams.get('course_id');
            const matches = rows.filter(
                (row) => row['name'].includes(query) && (!course || row['active_course_ids'].includes(course)),
            );
            const offset = searchParams.get('offset');
            const isFirstOfTwo = offset === '0' && matches.length === 4;
            const items = offset === '73' ? matches.slice(3) : isFirstOfTwo ? matches.slice(0, 3) : matches;

            await route.fulfill({
                json: {
                    items,
                    counts: { active: matches.length, ended: 0 },
                    next_offset: isFirstOfTwo ? 73 : null,
                    statistics: { total: 4, association: 0, camp: null, schools: ['样例工学院', '样例技术学院'] },
                },
            });
        } else {
            await route.fulfill({ status: 404, json: { detail: '样例未提供该接口' } });
        }
    });
    await page.goto('/people/tutors');
    const navigation = page.getByRole('menuitem', { name: '助教管理', exact: true });
    await page.getByRole('menuitem', { name: /部门管理/ }).click();
    await expect(page).toHaveURL(/people\/departments$/);
    await navigation.click();
    await expect(page).toHaveURL(/people\/tutors$/);
    await expect
        .poll(() =>
            page
                .locator('.tutor-directory .roster-table .ant-table-thead th')
                .nth(1)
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
                .locator('.tutor-directory .roster-table .ant-table-tbody tr')
                .first()
                .locator('td')
                .evaluateAll((cells) => cells.every((cell) => getComputedStyle(cell).textAlign === 'center')),
        )
        .toBe(true);
    const toolbar = page.locator('.tutor-toolbar');
    await expect(page.getByRole('columnheader').nth(1)).toHaveText('姓名／账号');
    await expect(page.getByRole('columnheader').nth(3)).toHaveText('部门');
    await expect(page.getByRole('columnheader').nth(4)).toHaveText('年级');
    await expect(toolbar).toContainText('筛选结果 4 条任期');
    await expect
        .poll(() => page.locator('.tutor-directory .ant-table-content').evaluate((element) => element.scrollWidth))
        .toBeGreaterThanOrEqual(1260);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect
        .poll(() =>
            page
                .locator('.tutor-directory .ant-table-content')
                .evaluate((element) => element.scrollWidth > element.clientWidth),
        )
        .toBe(true);
    await page.setViewportSize({ width: 1600, height: 900 });
    const summary = page.getByRole('region', { name: '在任助教总人数' });
    await expect(summary).toContainText('深大协会助教 0');
    await expect(summary).toContainText('卓工训练营助教 暂不可用');
    await expect(page.getByRole('region', { name: '助教来源院校' })).toContainText('样例技术学院');
    await expect(page.locator('.tutor-tag-association')).toHaveCount(2);
    await expect(page.locator('.tutor-tag-camp')).toHaveText('训练营助教');
    await expect(page.getByText('待分配', { exact: true })).toBeVisible();
    const pager = page.getByRole('navigation', { name: '助教任期分页' });
    const next = pager.getByRole('button', { name: '下一页' });
    const previous = pager.getByRole('button', { name: '上一页' });
    const firstRow = page.getByRole('row').filter({ hasText: '样例小卓' });

    await firstRow.getByRole('checkbox').check();
    await expect(page.getByRole('button', { name: '撤销所选任期' })).toBeVisible();
    await next.click();
    await expect(pager.getByRole('button', { name: '第 2 页' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('完整范围暂未提供')).toBeVisible();
    await expect(next).toBeDisabled();
    await expect(pager.getByRole('button', { name: '第 3 页' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '撤销所选任期' })).toHaveCount(0);
    await previous.click();
    await expect(firstRow.getByRole('checkbox')).not.toBeChecked();
    await page.screenshot({ path: testInfo.outputPath('助教列表.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '学校筛选' }).click();
    await expect(page.getByRole('combobox', { name: '学校筛选' })).toBeVisible();
    await page.getByRole('button', { name: '助教类型筛选' }).click();
    await expect(page.getByRole('combobox', { name: '助教类型', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '助教类型筛选' }).click();
    const search = page.getByRole('searchbox', { name: '搜索任期' });
    await next.click();
    await expect(page.getByText('完整范围暂未提供')).toBeVisible();
    await search.fill('小卓');
    await search.press('Enter');
    await expect(toolbar).toContainText('筛选结果 1 条任期');
    await expect(summary.locator('strong')).toHaveText('4');
    await expect(pager.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page');
    await expect(next).toBeDisabled();
    await page.getByRole('button', { name: '查看详情' }).click();
    await expect(page.getByRole('dialog', { name: '成员详情' })).toContainText('助教分工：C-01');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '调整', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '调整助教分配' });
    await expect(dialog.getByRole('checkbox', { name: '样例 C 语言 · 初阶' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'draft' })).toHaveCount(0);
    await dialog.getByRole('checkbox', { name: '2026级' }).check();
    await page.screenshot({ path: testInfo.outputPath('助教分工.png'), animations: 'disabled' });
    expect(errors).toEqual([]);
});

test('负责范围教室筛选从第二页回到首屏，区分零命中和缺分工来源', async ({ page }) => {
    await page.route('**/api/auth/demo-teaching-assistants/options', (route) => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ status: 404, json: { detail: 'Not Found' } });
    });
    let available = true;
    await page.route('**/api/auth/teaching-assistants/options', (route) =>
        route.fulfill({
            json: {
                grades: [],
                courses: {},
                rooms: available ? { '2026': { 'room/1': '第一教室', 'room-2': '第二教室' } } : {},
            },
        }),
    );
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({ json: { id: 'admin', role: 'admin', name: '测试' } }),
    );
    await page.route('**/api/auth/seating/classrooms', (route) =>
        route.fulfill({
            json: {
                items: [
                    { classroom_id: 'room/1', name: '第一教室' },
                    { classroom_id: 'room-2', name: '第二教室' },
                ],
            },
        }),
    );
    await page.route('**/api/auth/teaching-assistants?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        const room = params.get('classroom_id');
        const offset = params.get('offset');
        const term = {
            assistant_id: 'term',
            account_id: 'person',
            name: '测试助教',
            title: '训练营助教',
            active_course_ids: [],
        };
        return route.fulfill({
            json: {
                items: room === 'room-2' ? [] : [term],
                next_offset: !room && offset === '0' ? 20 : null,
                counts: { active: room === 'room-2' ? 0 : 1, ended: 0 },
                statistics: { total: 1, association: 0, camp: available ? 1 : null, schools: [] },
            },
        });
    });
    await page.goto('/people/tutors');
    const pager = page.getByRole('navigation', { name: '助教任期分页', exact: true });
    await pager.getByRole('button', { name: '下一页' }).click();
    await expect(pager.getByRole('button', { name: '第 2 页' })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: '负责范围筛选' }).click();
    await selectScope(page, '负责范围类型', '训练营');
    await selectScope(page, '训练营年份', '2026年训练营');
    const room = page.getByRole('combobox', { name: '负责教室' });
    const request = page.waitForRequest(
        (candidate) => new URL(candidate.url()).searchParams.get('classroom_id') === 'room/1',
    );
    await selectScope(page, '负责教室', '第一教室');
    expect(new URL((await request).url()).searchParams.get('offset')).toBe('0');
    await expect(page.getByText('负责教室：第一教室')).toBeVisible();
    await selectScope(page, '负责教室', '第二教室');
    await expect(page.getByText('没有符合条件的助教')).toBeVisible();
    await page.getByRole('heading', { name: '助教管理' }).click();
    await page.getByRole('button', { name: '清空筛选' }).click();
    await expect(page.getByText('负责教室：第二教室')).toHaveCount(0);
    available = false;
    await page.reload();
    await page.getByRole('button', { name: '负责范围筛选' }).click();
    await selectScope(page, '负责范围类型', '训练营');
    await expect(room).toBeDisabled();
    await expect(page.getByText('第一教室', { exact: true })).toHaveCount(0);
});

async function selectScope(page: Page, name: string, label: string) {
    await page.getByRole('combobox', { name, exact: true }).click();
    await page.locator('.ant-select-item-option-content:visible').filter({ hasText: label }).click();
}
