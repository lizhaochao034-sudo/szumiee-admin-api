// 使用分页接口夹具复核助教弹窗的跨页候选、营期限制与分配回执。
import { expect, test, type Page } from '@playwright/test';

const revision = 'a'.repeat(64);

function member(index: number) {
    return { account_id: 'm' + index, name: '学员' + index, username: 'user' + index, department: '软件算法部' };
}

function assistant(index: number) {
    const id = 'ta' + index;
    const campYear = index === 102 ? 2026 : index === 103 ? 2025 : null;

    return {
        ...member(index === 101 ? 1 : index + 200),
        assistant_id: id,
        title: '助教',
        school: null,
        grade: null,
        started_at: null,
        ended_at: null,
        assistant_type: campYear ? 'camp' : 'association',
        camp_year: campYear,
        active_course_ids: campYear ? [] : ['c1'],
        assignments: {
            assistant_id: id,
            revision,
            course_ids: campYear ? [] : ['c1'],
            grades: campYear ? [] : ['2025'],
            route_ids: campYear ? [] : ['r1'],
            classroom_ids: campYear ? ['old' + campYear] : [],
        },
    };
}

async function openDirectory(page: Page, mode: 'complete' | 'invalid-offset' | 'missing-route' = 'complete') {
    const writes: unknown[] = [];
    const members = Array.from({ length: 101 }, (_, index) => member(index + 1));
    const terms = Array.from({ length: 103 }, (_, index) => assistant(index + 1));

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.route('**/api/auth/**', async (route) => {
        const request = route.request();
        const { pathname, searchParams } = new URL(request.url());
        const offset = Number(searchParams.get('offset') ?? 0);
        const limit = Number(searchParams.get('limit') ?? 20);

        if (request.method() === 'PUT' && pathname.endsWith('/teaching-assistants/ta101/assignments')) {
            const body = request.postDataJSON();

            writes.push(body);
            return route.fulfill({
                json: {
                    assistant_id: 'ta101',
                    revision: 'b'.repeat(64),
                    course_ids: [...body['course_ids']].reverse(),
                    route_ids: mode === 'missing-route' ? [] : body['route_ids'],
                    grades: body['grades'],
                    classroom_ids: body['classroom_ids'],
                },
            });
        }

        if (request.method() !== 'GET') return route.abort();

        if (pathname.endsWith('/me')) {
            return route.fulfill({
                json: {
                    id: 'operator',
                    role: 'super_admin',
                    name: '样例管理员',
                    write_capabilities: { member_write: true },
                },
            });
        }

        if (pathname.endsWith('/teaching-assistants/options')) {
            return route.fulfill({
                json: {
                    grades: ['2025', '2026'],
                    courses: { c1: '原课程', c2: '新课程' },
                    rooms: { '2026': { new2026: '新教室' }, '2025': { old2025: '旧教室' } },
                },
            });
        }

        if (pathname.endsWith('/members')) {
            return route.fulfill({
                json: {
                    items: members.slice(offset, offset + limit),
                    next_offset: offset + limit < members.length ? offset + limit : null,
                    matched_count: members.length,
                },
            });
        }

        if (pathname.endsWith('/teaching-assistants') && searchParams.get('state') === 'active') {
            const total = terms.length;

            return route.fulfill({
                json: {
                    items: terms.slice(offset, offset + limit),
                    next_offset:
                        mode === 'invalid-offset' && offset ? offset : offset + limit < total ? offset + limit : null,
                    counts: { active: total, ended: 0 },
                    statistics: { total, association: total - 2, camp: 2, schools: [] },
                },
            });
        }

        return route.fulfill({ status: 404, json: { detail: '未匹配测试接口' } });
    });
    await page.goto('/people/tutors');
    return writes;
}

test('任命读取第 101 位成员，跨搜索保留选择并排除第二页在任助教', async ({ page }) => {
    await openDirectory(page);
    await page.getByRole('button', { name: /任命助教/ }).click();
    const dialog = page.getByRole('dialog', { name: '任命助教' });
    const query = dialog.getByLabel('搜索姓名或账号');

    await dialog.getByRole('checkbox', { name: /user2\b/ }).check();
    await expect(dialog.getByRole('checkbox', { name: /user1\b/ })).toHaveCount(0);
    await query.fill('user101');
    await dialog.getByRole('checkbox', { name: /user101/ }).check();
    await query.fill('user2');
    await expect(dialog.getByRole('checkbox', { name: /user2\b/ })).toBeChecked();
    await expect(dialog.getByText('已勾选 2 人')).toBeVisible();
});

test('在任助教后续页游标重复时拒绝使用残缺名单', async ({ page }) => {
    await openDirectory(page, 'invalid-offset');
    await page.getByRole('button', { name: /任命助教/ }).click();
    const dialog = page.getByRole('dialog', { name: '任命助教' });

    await expect(dialog.getByText('候选名单分页异常，请刷新后重试')).toBeVisible();
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '确认任命' })).toBeDisabled();
});

async function addCourse(page: Page) {
    await page.getByRole('button', { name: '新增分配' }).click();
    const dialog = page.getByRole('dialog', { name: '新增助教分配' });

    await dialog.getByLabel('负责年级').selectOption('2026');
    await dialog.getByLabel('正式已发布课程').selectOption('c2');
    await dialog.getByLabel('负责助教').selectOption('ta101');
    await dialog.getByRole('button', { name: '保存并核对' }).click();
    return dialog;
}

test('为第二页助教新增课程时保留既有课程、路线和年级，允许回执排序变化', async ({ page }) => {
    const writes = await openDirectory(page);

    await addCourse(page);
    await expect(page.getByText('助教分工已保存并核对')).toBeVisible();
    expect(writes).toEqual([
        {
            expected_revision: revision,
            kind: 'association',
            course_ids: ['c1', 'c2'],
            route_ids: ['r1'],
            grades: ['2025', '2026'],
            classroom_ids: [],
        },
    ]);
});

test('新增分配回执遗漏已有路线时保留弹窗并提示核对', async ({ page }) => {
    await openDirectory(page, 'missing-route');
    const dialog = await addCourse(page);

    await expect(dialog.getByText('保存回执与提交的分工不一致，请刷新核对')).toBeVisible();
    await expect(page.getByText('助教分工已保存并核对')).toHaveCount(0);
});

test('训练营仅显示所选营期的在任助教，改期后清除原选择', async ({ page }) => {
    await openDirectory(page);
    await page.getByRole('button', { name: '新增分配' }).click();
    const dialog = page.getByRole('dialog', { name: '新增助教分配' });
    const owner = dialog.getByLabel('负责助教');

    await dialog.getByLabel('分配类型').selectOption('camp');
    await dialog.getByLabel('营期年份').selectOption('2026');
    await owner.selectOption('ta102');
    await expect(owner.locator('option[value="ta103"]')).toHaveCount(0);
    await dialog.getByLabel('营期年份').selectOption('2025');
    await expect(owner).toHaveValue('');
    await expect(owner.locator('option[value="ta102"]')).toHaveCount(0);
    await owner.selectOption('ta103');
});
