// 使用真实 Chromium 验证隔离站点的逐人核验和批量授级。
import { chromium, expect } from '@playwright/test';

const origin = 'http://localhost:5175';
const batch = '/api/auth/certification/manual-awards/batch';
const certificatePrefix = '00000000-0000-4000-8000-00000000517';
const health = await fetch(origin + '/api/v104/health', { redirect: 'error', signal: AbortSignal.timeout(10000) });
expect(health.status).toBe(200);
expect(health.headers.get('x-v104-isolated')).toBe('true');
expect(await health.json()).toMatchObject({ isolated: true });

const browser = await chromium.launch();
try {
    const page = await browser.newPage({ viewport: { width: 1450, height: 960 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));

    const button = (name) => page.getByRole('button', { name, exact: true });
    const field = (name) => page.getByRole('textbox', { name, exact: true });
    const checkbox = (name) => page.getByRole('checkbox', { name, exact: true });

    async function readAction(path, status, action) {
        const [result] = await Promise.all([
            page.waitForResponse(
                (response) => response.url() === origin + path && response.request().method() === 'POST',
            ),
            action(),
        ]);
        expect(result.headers()['x-v104-isolated']).toBe('true');
        const body = await result.json();
        expect(result.status(), JSON.stringify(body)).toBe(status);
        return body;
    }

    async function readLevels() {
        return Promise.all(
            ['c', 'd'].map(async (id) => {
                const result = await page.request.get(origin + '/api/auth/members/' + id);
                expect(result.headers()['x-v104-isolated']).toBe('true');
                expect(result.ok()).toBeTruthy();
                return (await result.json()).engineer_level;
            }),
        );
    }

    await page.goto(origin + '/login');
    await page.getByPlaceholder('请输入管理员账号').fill('sampleadmin');
    const password = process.env['V104_SAMPLE_PASSWORD'];
    if (!password) throw new Error('请通过 V104_SAMPLE_PASSWORD 传入隔离样例密码。');
    await page.getByPlaceholder('请输入密码').fill(password);
    await readAction('/api/auth/login', 200, () => button('登录').click());
    await page.waitForURL(origin + '/dashboard');
    const previousLevels = await readLevels();
    expect(previousLevels).not.toContain('卓越');

    await page.goto(origin + '/certifications');
    await button('非审核授级').click();
    for (const id of ['c', 'd']) await checkbox('选择学员 ' + id).check();
    await page.getByRole('combobox', { name: '授予等级' }).selectOption('卓越');
    await button('二次核对对象与等级').click();
    await expect(page.getByRole('dialog', { name: '二次核对对象与等级' })).toBeVisible();
    await field('授级证据').fill('Chromium 隔离验收 · 批量非审核授级');
    const verify = () => readAction(batch + '/preview', 200, () => button('核验证书与资格').click());
    await field('正式证书 UUID（c）').fill(certificatePrefix + '5');
    await field('正式证书 UUID（d）').fill(certificatePrefix + '7');
    const invalid = await verify();
    expect(invalid.items).toEqual([
        expect.objectContaining({ account_id: 'c', eligible: true }),
        expect.objectContaining({ account_id: 'd', eligible: false, message: expect.any(String) }),
    ]);
    await expect(button('确认授级')).toBeDisabled();
    expect(await readLevels()).toEqual(previousLevels);

    await field('正式证书 UUID（d）').fill(certificatePrefix + '6');
    const valid = await verify();
    expect(valid.items).toEqual(
        ['c', 'd'].map((account_id) => expect.objectContaining({ account_id, eligible: true })),
    );
    await checkbox('我已核对对象与等级，并确认授权').check();
    const receipt = await readAction(batch, 201, () => button('确认授级').click());
    expect(receipt.items).toEqual(
        ['c', 'd'].map((account_id, index) =>
            expect.objectContaining({
                account_id,
                certificate_id: certificatePrefix + (5 + index),
                level: '卓越',
                status: 'passed',
            }),
        ),
    );
    expect(await readLevels()).toEqual(['卓越', '卓越']);
    expect(errors).toEqual([]);
    console.log('通过 5175 Chromium：缺证书时阻断并回读原档案，补齐后两人同批授级并回读新等级。');
} finally {
    await browser.close();
}
