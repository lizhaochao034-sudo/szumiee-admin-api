import { test, expect, type Page } from './isolatedTest';
import { openCourseDetail } from './courseResources';

const person = {
    account_id: 'm',
    name: '只读样例',
    username: 'fixture',
    roles: ['student'],
    association_status: 'in_association',
    camp_years: [],
    camp_groups: [],
    revision: '8',
};
const empty = { items: [], next_offset: null };
const admin = {
    admin_account_id: 'target',
    role: 'admin',
    name: '测试账号',
    account: 'unit',
    status: 'active',
    role_version: 8,
};
const reader = {
    id: 'observer',
    name: '检查账号',
    role: 'admin',
    write_capabilities: {
        business_admin: false,
        member_write: true,
        seating_write: true,
        library_file_write: false,
        library_folder_write: true,
    },
};

async function readOnly(page: Page, fileOnly = false) {
    const requests: string[] = [];
    const replies: Record<string, unknown> = {
        me: fileOnly
            ? { ...reader, write_capabilities: { ...reader.write_capabilities, library_file_write: true } }
            : reader,
        overview: { members: 1, schools: 1 },
        members: { ...empty, items: [person], matched_count: 1 },
        'members/m': person,
        'seating/members/m/camps': { years: [] },
        'library/files': empty,
        'library/folders': empty,
        'seating/classrooms': { items: [] },
        'seating/camps': { years: [2026] },
    };
    await page.route('**/api/auth/**', (route) => {
        const req = route.request();
        const key = new URL(req.url()).pathname.slice('/api/auth/'.length);
        if (req.method() !== 'GET' || !Object.hasOwn(replies, key)) {
            requests.push(req.method() + ' ' + key);
            return route.abort();
        }
        return route.fulfill({ json: replies[key] });
    });
    return requests;
}
for (const [path, heading, actions] of [
    ['/documents', '资料管理', /上传到目录|新建文件夹/],
    ['/people/seating?camp_year=2026', '座位表管理', /导入 Excel|新建教室/],
    ['/people/members', '成员管理', /编辑资料/],
] as const) {
    test('限制业务权限 · ' + heading, async ({ page }) => {
        const requests = await readOnly(page);
        await page.goto(String(path));
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        if (path === '/people/members') {
            await page.getByRole('button', { name: '查看详情' }).click();
            await expect(page.getByRole('dialog')).toContainText(person.name);
        } else if (path === '/documents') await expect(page.getByText('资料云盘').first()).toBeVisible();
        else await expect(page.getByRole('heading', { name: '教室座位图' })).toBeVisible();
        await expect(page.getByRole('button', { name: actions, disabled: false })).toHaveCount(0);
        expect(requests).toEqual([]);
    });
}
for (const business of [false, true]) {
    test('课程与大作业独立授权 · ' + business, async ({ page }) => {
        const writes: string[] = [];
        page.on('request', (req) => {
            if (req.method() !== 'GET' && req.url().includes('/api/')) writes.push(req.method());
        });
        await openCourseDetail(page, (r) => r.fulfill({ json: { items: [], can_write: true } }), {
            business_admin: business,
            assignment_write: !business,
        });
        const region = page.getByRole('region', { name: '课程大作业' });
        await expect(region).toContainText('暂无课程大作业');
        await expect(region.getByRole('button', { name: '新增大作业', disabled: false })).toHaveCount(0);
        if (!business) await expect(page.getByRole('button', { name: '编辑课程', disabled: false })).toHaveCount(0);
        expect(writes).toEqual([]);
    });
}
for (const status of [403, 409]) {
    test('管理员重置拒绝 · ' + status, async ({ page }) => {
        const writes: unknown[] = [];
        await page.route('**/api/auth/me', (r) =>
            r.fulfill({ json: { ...reader, role: 'super_admin', write_capabilities: { password_reset_admin: true } } }),
        );
        await page.route('**/api/auth/admin-accounts?*', (r) => r.fulfill({ json: { ...empty, items: [admin] } }));
        await page.route('**/api/auth/admin-accounts/target', (r) => r.fulfill({ json: admin }));
        await page.route('**/api/auth/admin-accounts/target/password-reset', (r) => {
            writes.push(r.request().postDataJSON());
            return r.fulfill({ status, json: { detail: 'rejected' } });
        });
        await page.goto('/people/admins');
        await page.getByRole('button', { name: '账号详情' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: '重置密码' }).click();
        await dialog.getByRole('button', { name: '确认重置' }).click();
        await expect(dialog).toContainText(status === 403 ? '没有重置此账号密码的权限' : '账号状态已变化');
        await expect(dialog.getByText(/^\d{6}$/)).toHaveCount(0);
        expect(writes).toEqual([{ expected_role_version: 8 }]);
    });
}

test('仅资料上传授权不开放目录管理', async ({ page }) => {
    const requests = await readOnly(page, true);
    await page.goto('/documents');
    await expect(page.getByRole('button', { name: '上传到目录' })).toBeEnabled();
    await expect(page.getByRole('button', { name: '新建文件夹', disabled: false })).toHaveCount(0);
    expect(requests).toEqual([]);
});
