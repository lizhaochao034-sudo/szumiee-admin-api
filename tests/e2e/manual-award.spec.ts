// 验证非审核授级的筛选、多选、逐人核验和整批提交。
import { expect, test } from '@playwright/test';

const BATCH = '/api/auth/certification/manual-awards/batch';
const CERT_A = 'd7493707-6900-4db6-9b0e-006d781bf4b0';
const CERT_B = 'd7493707-6900-4db6-9b0e-006d781bf4b1';
const WRONG_CERT = 'd7493707-6900-4db6-9b0e-006d781bf4b2';
const students = [
    { account_id: 'award-a', username: 'candidate-a', name: '示例甲', school: '示例大学', engineer_level: '初阶' },
    { account_id: 'award-b', username: 'candidate-b', name: '示例乙', school: '样例学院', engineer_level: '中阶' },
];
const active = { roles: ['student'], training_status: 'active' };
const body = {
    level: '卓越',
    evidence: '批量授级证据',
    items: [
        { account_id: 'award-a', certificate_id: CERT_A },
        { account_id: 'award-b', certificate_id: CERT_B },
    ],
};

test('多选学员并逐人核验，任一失败阻止整批提交', async ({ page }) => {
    const queries: URLSearchParams[] = [];
    const previews: unknown[] = [];
    const writes: unknown[] = [];
    const pageErrors: string[] = [];

    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;

        if (path === '/api/auth/me') {
            return route.fulfill({
                json: {
                    id: 'award-admin',
                    role: 'admin',
                    name: '测试管理员',
                    write_capabilities: { manual_award_write: true },
                },
            });
        }

        if (path === '/api/auth/overview') return route.fulfill({ json: { certifications: {} } });
        if (path === '/api/auth/certification/applications') {
            return route.fulfill({ json: { items: [], total: 0, pending_total: 0, next_offset: null } });
        }

        if (path === '/api/auth/members') {
            queries.push(url.searchParams);
            const q = url.searchParams.get('q') ?? '';
            const school = url.searchParams.get('school');
            const items = students
                .filter(
                    (s) => (s['name'].includes(q) || s['username'].includes(q)) && (!school || s['school'] === school),
                )
                .map(({ engineer_level: _level, ...s }) => ({ ...s, ...active }));

            return route.fulfill({ json: { items, next_offset: null, matched_count: items.length } });
        }

        const member = students.find((s) => path === '/api/auth/members/' + s['account_id']);

        if (member) return route.fulfill({ json: { ...member, ...active } });
        if (path === BATCH + '/preview') {
            const sent = route.request().postDataJSON() as typeof body;

            previews.push(sent);
            return route.fulfill({
                json: {
                    items: sent['items']
                        .map((item) => {
                            const cert = item['certificate_id'];
                            const message = !cert ? '缺少正式证书' : cert === WRONG_CERT ? '证书不属于该学员' : null;

                            return { account_id: item['account_id'], eligible: message === null, message };
                        })
                        .reverse(),
                },
            });
        }

        if (path === BATCH) {
            writes.push(route.request().postDataJSON());
            if (writes.length === 1) {
                return route.fulfill({
                    status: 409,
                    json: {
                        detail: {
                            account_id: 'award-b',
                            message: '证书状态已变化',
                        },
                    },
                });
            }

            return route.fulfill({
                status: 201,
                json: {
                    items: body['items'].map((item) => ({
                        ...item,
                        level: '卓越',
                        status: 'passed',
                    })),
                },
            });
        }

        return route.fulfill({ status: 404, json: { detail: '未模拟该接口' } });
    });
    await page.goto('/certifications');
    await page.getByRole('button', { name: '非审核授级' }).click();
    const form = page.getByRole('dialog', { name: '非审核授级' });
    const search = form.getByRole('textbox', { name: '姓名或账号' });
    const school = form.getByRole('combobox', { name: '学校' });
    const first = form.getByRole('checkbox', { name: '选择学员 award-a' });
    const second = form.getByRole('checkbox', { name: '选择学员 award-b' });

    await search.fill('示例甲');
    await school.selectOption('示例大学');
    const nameLine = form.getByText('示例甲 · candidate-a', { exact: true });
    const gradeLine = form.getByText('示例大学 · 已获：初阶', { exact: true });

    await expect(gradeLine).toBeVisible();
    const [searchWidth, schoolWidth] = await Promise.all(
        [search, school].map((locator) => locator.evaluate((element) => element.offsetWidth)),
    );
    const [nameBox, gradeBox] = await Promise.all([nameLine.boundingBox(), gradeLine.boundingBox()]);

    expect(schoolWidth).toBeGreaterThanOrEqual(106);
    expect(schoolWidth).toBeLessThanOrEqual(125);
    expect(searchWidth).toBeGreaterThan(400);
    expect(gradeBox?.y).toBeGreaterThan(nameBox?.y ?? Infinity);
    if (process.env['MANUAL_AWARD_SCREENSHOT']) {
        await form.screenshot({ path: process.env['MANUAL_AWARD_SCREENSHOT'] });
    }
    await first.check();
    await expect(second).toHaveCount(0);
    expect(
        queries.some(
            (q) =>
                q.get('q') === '示例甲' &&
                q.get('school') === '示例大学' &&
                q.get('identity') === 'student' &&
                q.get('training_status') === 'active',
        ),
    ).toBe(true);
    await school.selectOption('');
    await search.fill('candidate-b');
    await second.check();
    await expect(form.getByText('已选 2 人')).toBeVisible();
    await form.getByRole('combobox', { name: '授予等级' }).selectOption('卓越');
    await expect(form.getByRole('textbox', { name: '授级证据' })).toHaveCount(0);
    await form.getByRole('button', { name: '二次核对对象与等级' }).click();
    const review = page.getByRole('dialog', { name: '二次核对对象与等级' });
    const rowA = review.getByRole('row').filter({ hasText: '示例甲' });
    const rowB = review.getByRole('row').filter({ hasText: '示例乙' });
    const verify = review.getByRole('button', { name: '核验证书与资格' });
    const submit = review.getByRole('button', { name: '确认授级' });
    const ack = review.getByRole('checkbox', { name: '我已核对对象与等级，并确认授权' });
    const certB = rowB.getByRole('textbox', { name: '正式证书 UUID（award-b）' });

    await expect(rowA).toContainText('初阶');
    await expect(rowB).toContainText('中阶');
    await expect(rowB).toContainText('卓越');
    await expect(submit).toBeDisabled();
    await expect(verify).toBeDisabled();
    const evidence = review.getByRole('textbox', { name: '授级证据' });

    await evidence.fill('批量授级证据');
    await rowA.getByRole('textbox', { name: '正式证书 UUID（award-a）' }).fill(CERT_A);
    await verify.click();
    await expect(rowB).toContainText('缺少正式证书');
    await expect(submit).toBeDisabled();
    await certB.fill('格式错误');
    await expect(verify).toBeDisabled();
    await certB.fill(WRONG_CERT);
    await verify.click();
    await expect(rowB).toContainText('证书不属于该学员');
    await expect(rowA).toContainText('证书匹配');
    await expect(submit).toBeDisabled();
    expect(writes).toHaveLength(0);

    await certB.fill(CERT_B);
    await expect(rowA).not.toContainText('证书匹配');
    await verify.click();
    await expect(rowB).toContainText('证书匹配');
    await evidence.fill(' ');
    await expect(verify).toBeDisabled();
    await expect(ack).toBeDisabled();
    await expect(rowB).not.toContainText('证书匹配');
    await evidence.fill('批量授级证据');
    await verify.click();
    await ack.check();
    await submit.click();
    await expect(rowB).toContainText('证书状态已变化');
    await expect(submit).toBeDisabled();
    await verify.click();
    await ack.check();
    await submit.click();
    await expect(page.getByText('已为 2 名学员授级')).toBeVisible();
    expect(previews).toEqual([
        { ...body, items: [body['items'][0], { account_id: 'award-b', certificate_id: null }] },
        { ...body, items: [body['items'][0], { account_id: 'award-b', certificate_id: WRONG_CERT }] },
        body,
        body,
        body,
    ]);
    expect(writes[0]).toEqual({
        ...body,
        idempotency_key: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
    });
    expect(writes).toEqual([writes[0], writes[0]]);
    expect(pageErrors).toEqual([]);
});
