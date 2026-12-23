// 核对助教负责范围筛选的类别分支与服务端查询参数。
import { expect, test } from '@playwright/test';

test('训练营按年份和教室筛选，协会按年级和课程筛选', async ({ page }) => {
    let lastQuery = new URLSearchParams();

    await page.route('**/api/auth/**', async (route) => {
        const path = new URL(route.request().url()).pathname;

        if (path === '/api/auth/me') {
            return route.fulfill({ json: { id: 'admin', role: 'super_admin', name: '测试管理员' } });
        }
        if (path === '/api/auth/demo-teaching-assistants/options') {
            return route.fulfill({ status: 404, json: { detail: '使用正式助教目录' } });
        }
        if (path === '/api/auth/teaching-assistants/options') {
            return route.fulfill({
                json: {
                    grades: ['2024级', '2025级'],
                    courses: { c1: 'C语言', c2: '数据结构' },
                    rooms: { '2026': { room1: '一号教室', room2: '二号教室' } },
                },
            });
        }
        if (path === '/api/auth/teaching-assistants') {
            lastQuery = new URL(route.request().url()).searchParams;
            return route.fulfill({
                json: {
                    items: [],
                    next_offset: null,
                    counts: { active: 0, ended: 0 },
                    statistics: { total: 0, association: 0, camp: 0, schools: [] },
                },
            });
        }
        return route.fulfill({ status: 404, json: { detail: '未匹配测试接口' } });
    });

    await page.goto('/people/tutors');
    await page.getByRole('button', { name: '负责范围筛选' }).click();

    const activeFilters = page.getByLabel('当前筛选条件');

    // 按选项文字定位，避免下拉框默认高亮或选项顺序变化时选错分支。
    async function selectScopeOption(label: string, value: string) {
        const field = page.getByRole('combobox', { name: label, exact: true });

        await field.click();
        await page.locator('.ant-select-item-option:visible').getByText(value, { exact: true }).click();
        await expect(field).toHaveAttribute('aria-expanded', 'false');
    }

    await selectScopeOption('负责范围类型', '训练营');
    await selectScopeOption('训练营年份', '2026年训练营');
    await selectScopeOption('负责教室', '一号教室');

    await expect
        .poll(() => [lastQuery.get('assignment_type'), lastQuery.get('year'), lastQuery.get('classroom_id')])
        .toEqual(['camp', '2026', 'room1']);
    await expect(activeFilters.getByText('负责范围：训练营', { exact: true })).toBeVisible();
    await expect(activeFilters.getByText('训练营年份：2026', { exact: true })).toBeVisible();
    await expect(activeFilters.getByText('负责教室：一号教室', { exact: true })).toBeVisible();

    await selectScopeOption('负责范围类型', '协会');
    await selectScopeOption('负责年级', '2024级');
    await selectScopeOption('负责课程', 'C语言');

    await expect
        .poll(() => [lastQuery.get('assignment_type'), lastQuery.get('grade'), lastQuery.get('course_id')])
        .toEqual(['association', '2024级', 'c1']);
    expect(lastQuery.has('year')).toBe(false);
    expect(lastQuery.has('classroom_id')).toBe(false);
    await expect(activeFilters.getByText('负责范围：协会', { exact: true })).toBeVisible();
    await expect(activeFilters.getByText('负责年级：2024级', { exact: true })).toBeVisible();
    await expect(activeFilters.getByText('课程：c1', { exact: true })).toBeVisible();
    await expect(activeFilters).not.toContainText('训练营年份');
    await expect(activeFilters).not.toContainText('负责教室');
});
