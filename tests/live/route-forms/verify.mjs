// 通过正式界面的新建和选人表单核对真实回执及刷新结果。
import { chromium, expect } from '@playwright/test';

const base = process.env['ROUTE_FORM_URL'];
const password = process.env['ROUTE_FORM_PASSWORD'];

if (!password || !base?.startsWith('http://127.0.0.1:')) throw new Error('请通过隔离夹具启动');
const browser = await chromium.launch();
const page = await browser.newPage();

page.setDefaultTimeout(10000);

async function checkAction(method, suffix, status, action) {
    const [response] = await Promise.all([
        page.waitForResponse(
            (item) => item.request().method() === method && new URL(item.url()).pathname.endsWith(suffix),
        ),
        action(),
    ]);

    expect(response.status()).toBe(status);
    console.log(method, suffix, status);
    return response.json();
}

try {
    await page.goto(base + '/login');
    await page.getByPlaceholder('请输入管理员账号').fill('route-form-admin');
    await page.getByPlaceholder('请输入密码').fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/dashboard');
    await page.goto(base + '/learning/routes?view=courses');
    await page.getByRole('button', { name: '新建课程' }).click();
    const course = page.getByRole('dialog', { name: '新增课程' });

    await course.getByLabel('课程名称').fill('界面创建课程');
    await course.getByRole('combobox').click();
    await page.locator('.ant-select-item-option').filter({ hasText: '初阶' }).click();
    await course.getByRole('button', { name: '新增章节' }).click();
    await course.getByPlaceholder('章节名称').fill('界面创建第一章');
    await checkAction('POST', '/courses', 201, () => course.getByRole('button', { name: '创建课程' }).click());
    await page.goto(base + '/learning/routes?view=courses');
    await page.getByRole('button', { name: '界面创建课程', exact: true }).click();
    await expect(page.getByRole('button', { name: /界面创建第一章/ })).toBeVisible();
    await page.goto(base + '/learning/routes');
    await page.getByRole('button', { name: '新建路线', exact: true }).first().click();
    const route = page.getByRole('dialog', { name: '新增学习路线' });

    await route.getByLabel('路线名称').fill('界面创建路线');
    await checkAction('POST', '/routes', 201, () => route.getByRole('button', { name: '创建路线' }).click());
    await page.reload();
    await expect(page.getByRole('button', { name: '界面创建路线', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /适用学员/ }).click();
    const roster = page.getByRole('dialog', { name: '适用学员' });
    const people = await checkAction('GET', '/students', 200, () => roster.getByRole('textbox').fill('Learner1'));

    expect(people['students'].map((item) => item['student_id'])).toEqual(['s1']);
    await roster.getByRole('button', { name: /添加 甲学员 Learner1/ }).click();
    const result = await checkAction('PUT', '/recipients', 200, () =>
        roster.getByRole('button', { name: '保存名单' }).click(),
    );

    expect(result['students'].map((item) => item['student_id'])).toEqual(['s1']);
    await page.reload();
    await page.getByRole('button', { name: /适用学员.*1人/ }).click();
    await expect(roster.getByRole('row', { name: /甲学员.*Learner1/ })).toBeVisible();
    console.log('课程与章节、路线、已选名单均已从页面重新读取');
} finally {
    await browser.close();
}
