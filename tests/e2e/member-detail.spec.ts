// 复核成员档案的原位打开、字段展示、重置返回和请求失败恢复。
import { expect, test } from '@playwright/test';

test('成员详情展示真实字段，确认重置可返回，失败后支持重试', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let member = {
        account_id: 'profile-demo',
        username: 'demo-26',
        association_status: 'in_association',
        name: '样例明远',
        school: '示例大学',
        grade: '2026级',
        major: '生物医学工程',
        department: '组织部',
        training_status: 'active',
        roles: ['student', 'department_officer'],
        engineer_level: '初阶',
        avatar_url: null,
        revision: '123',
        department_duties: ['宣传部 · 副部长'],
        camp_years: [2026],
    };
    let isDetailUnavailable = true;
    let resetCalls = 0;
    let seatAttempts = 0;
    let conflictNextSave = true;
    const patches: { body: Record<string, unknown> }[] = [];

    await page.route('**/api/auth/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/auth/me') {
            return route.fulfill({
                json: {
                    id: 'admin',
                    role: 'super_admin',
                    name: '样例',
                    write_capabilities: { business_admin: true, member_write: true, password_reset_member: true },
                },
            });
        }
        if (path === '/api/auth/overview') return route.fulfill({ json: { members: 1, schools: 1 } });
        if (path === '/api/auth/members') {
            const query = new URL(route.request().url()).searchParams.get('q');

            if (query === '旧接口') return route.fulfill({ json: { items: [member], next_offset: null } });
            if (query === '无匹配') return route.fulfill({ json: { items: [], next_offset: null, matched_count: 0 } });
            return route.fulfill({ json: { items: [member], next_offset: null, matched_count: 37 } });
        }
        if (path === '/api/auth/seating/members/profile-demo/camps') {
            return route.fulfill({ json: { years: [2026, 2025] } });
        }
        if (path === '/api/auth/seating/camps/2026/members/profile-demo/seat') {
            if (seatAttempts++ === 0) return route.fulfill({ status: 503, json: { detail: '座位读取暂不可用' } });
            return route.fulfill({
                json: {
                    seat_assignment: {
                        seat_id: 'seat-a1',
                        seat_no: 'A1',
                        classroom_id: 'room-1',
                        classroom_name: '隔离教室',
                    },
                },
            });
        }
        if (path === '/api/auth/seating/camps/2025/members/profile-demo/seat') {
            return route.fulfill({ json: { seat_assignment: null } });
        }
        if (path === '/api/auth/members/profile-demo') {
            if (route.request().method() === 'PATCH') {
                const body = route.request().postDataJSON();
                patches.push({ body });
                if (conflictNextSave) {
                    conflictNextSave = false;
                    member = { ...member, major: '并发修改专业', revision: '124' };
                    return route.fulfill({ status: 409, json: { detail: '成员档案已变化' } });
                }
                member = { ...member, major: String(body['major']), revision: '125' };
                return route.fulfill({ json: member });
            }
            if (isDetailUnavailable) return route.fulfill({ status: 503, json: { detail: '模拟暂不可用' } });
            return route.fulfill({ json: member });
        }
        if (path === '/api/auth/members/profile-demo/association-status' && route.request().method() === 'PATCH') {
            const body = route.request().postDataJSON();
            member = { ...member, association_status: body['status'], revision: '126' };
            return route.fulfill({ json: member });
        }
        if (path.endsWith('/password-reset')) resetCalls += 1;
        return route.fulfill({ status: 404, json: { detail: '未匹配测试接口' } });
    });

    await page.goto('/people/members');
    const count = page.locator('.member-list-count');
    const search = page.getByRole('searchbox', { name: '搜索姓名或账号' });

    await expect(count).toHaveText('筛选结果 37 人');
    await search.fill('旧接口');
    await search.press('Enter');
    await expect(count).toHaveText('本页 1 人 · 筛选总数暂缺');
    await search.fill('无匹配');
    await search.press('Enter');
    await expect(count).toHaveText('筛选结果 0 人');
    await page.getByRole('button', { name: '清空筛选' }).click();
    await expect(count).toHaveText('筛选结果 37 人');
    await page.getByRole('button', { name: '查看详情', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '成员详情' });
    await expect(dialog).toContainText('无法读取账号详情');
    isDetailUnavailable = false;
    await dialog.getByRole('button', { name: /^重\s*试$/ }).click();
    await expect(dialog.getByRole('heading', { name: '样例明远' })).toBeVisible();
    await expect(dialog.getByText('协会状态')).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: '协会状态' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '任命管理员' })).toHaveCount(0);
    await expect(dialog).toContainText('生物医学工程');
    await expect(dialog).toContainText('部门干事');
    await expect(dialog).toContainText('初阶');
    await expect(dialog).toContainText('宣传部 · 副部长');
    await expect(dialog).toContainText('2026 年卓工训练营');
    const seats = dialog.getByRole('region', { name: '训练营座位' });
    await expect(seats.getByRole('alert')).toContainText('座位信息读取失败');
    await seats.getByRole('button', { name: '重试座位读取' }).click();
    await expect(seats.getByText('隔离教室', { exact: true })).toBeVisible();
    await expect(seats.getByRole('link', { name: '查看座位' })).toHaveAttribute(
        'href',
        /camp_year=2026&classroom_id=room-1&seat_id=seat-a1$/,
    );
    await seats.getByRole('combobox', { name: '座位所属年度' }).selectOption('2025');
    await expect(seats.getByText('未分配', { exact: true })).toHaveCount(2);
    await expect(seats.getByRole('link', { name: '查看座位' })).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: '查看学习详情' })).toHaveAttribute('href', /profile-demo$/);
    await dialog.getByRole('button', { name: '编辑资料' }).click();
    await expect(dialog.getByRole('region', { name: '编辑成员资料' })).toBeVisible();
    await dialog.getByLabel('专业', { exact: true }).fill('独立修改专业');
    await dialog.getByRole('button', { name: '保存资料' }).click();
    await expect(dialog.getByRole('alert')).toContainText('已由其他管理员修改');
    await expect(dialog.getByLabel('专业', { exact: true })).toHaveValue('独立修改专业');
    expect(patches[0].body['expected_revision']).toBe('123');
    await dialog.getByRole('button', { name: '保存资料' }).click();
    await expect(dialog.getByRole('region', { name: '编辑成员资料' })).toHaveCount(0);
    await expect(dialog).toContainText('独立修改专业');
    expect(patches[1].body['expected_revision']).toBe('124');
    await expect(dialog.getByRole('button', { name: '编辑资料' })).toBeEnabled();
    await dialog.getByRole('button', { name: '编辑资料' }).click();
    await dialog.getByLabel('年级', { exact: true }).fill('2027级');
    await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(dialog).toContainText('2026级');
    expect(patches).toHaveLength(2);
    await dialog.getByRole('button', { name: '编辑资料' }).click();
    await dialog.getByRole('combobox', { name: '协会状态' }).click();
    await page.getByRole('option', { name: '已退会' }).click();
    await dialog.getByRole('button', { name: '保存资料' }).click();
    await expect(dialog.getByText('已退会')).toBeVisible();
    await seats.getByRole('combobox', { name: '座位所属年度' }).selectOption('2026');
    await expect(dialog.getByRole('button', { name: '分配座位' })).toBeVisible();
    await dialog.getByRole('button', { name: '分配座位' }).click();
    const assignment = page.getByRole('dialog', { name: '为成员分配座位' });
    await expect(assignment).toBeVisible();
    await assignment.getByRole('button', { name: '取消' }).click();
    await page.screenshot({ path: testInfo.outputPath('成员详情-隔离合成样例.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '重置密码', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '确认重置密码' });
    await expect(confirmation).toContainText('原密码将失效');
    await confirmation.getByRole('button', { name: '返回详情' }).click();
    await expect(dialog.getByRole('heading', { name: '样例明远' })).toBeVisible();
    await expect(page).toHaveURL(/people\/members$/);
    expect(resetCalls).toBe(0);
    expect(errors).toEqual([]);
});
