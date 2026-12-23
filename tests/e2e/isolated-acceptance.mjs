// 用真实会话在隔离临时库验收九个后台页面。
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

const ORIGIN = 'http://localhost:5175';
const API = '/api/auth';
const TIMEOUT = 10000;
const MEMBER = /演示学员 · 进行中/;
const errors = [];
const failures = [];

const probe = await fetch(ORIGIN + '/api/v104/health', {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT),
});
if (probe.status !== 200 || probe.headers.get('x-v104-isolated') !== 'true') {
    throw new Error('5175 的同源 API 未通过 V1.0.4 隔离校验，已停止登录。');
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const assertVisible = expect.configure({ timeout: TIMEOUT });

page.setDefaultTimeout(TIMEOUT);
page.on('pageerror', (error) => errors.push(String(error)));

function button(name, parent = page) {
    return parent.getByRole('button', { name, exact: typeof name === 'string' });
}

function dialog(name) {
    return page.getByRole('dialog', { name, exact: true });
}

function region(name) {
    return page.getByRole('region', { name, exact: true });
}

function row(name, parent = page) {
    return parent.getByRole('row').filter({ hasText: name });
}

async function readAction(path, action, method = 'GET', status = 200) {
    const [response] = await Promise.all([
        page.waitForResponse((item) => {
            const url = new URL(item.url());

            return (
                url.origin === ORIGIN &&
                item.request().method() === method &&
                (typeof path === 'string' ? url.pathname === API + path : path.test(url.pathname))
            );
        }),
        action(),
    ]);

    expect(response.status(), method + ' ' + response.url()).toBe(status);
    expect(response.headers()['x-v104-isolated'], response.url()).toBe('true');
    return response.json();
}

async function login() {
    await page.goto(ORIGIN + '/login');
    await page.getByPlaceholder('请输入管理员账号').fill('sampleadmin');
    await page.getByPlaceholder('请输入密码').fill('SampleV104-2026!');
    await readAction('/login', () => button('登录').click(), 'POST');
    await page.waitForURL(ORIGIN + '/dashboard');
}

async function checkPage(name, path, check) {
    try {
        await page.goto(ORIGIN + path);
        await expect(page).toHaveURL(ORIGIN + path);
        await check();
        console.log('通过 ' + name + ' ' + path);
    } catch (error) {
        failures.push(name);
        console.error('失败 ' + name + ' ' + path + '\n' + error.message);
    }
}

try {
    await login();
    await checkPage('学习路线', '/learning/routes', async () => {
        await button('卓工协会学习路线').click();
        const roster = dialog('适用学员');

        await button(/适用学员/).click();
        await assertVisible(row(MEMBER, roster)).toBeVisible();
    });
    await checkPage('成员管理', '/people/members', async () => {
        const search = page.getByRole('searchbox', { name: '搜索姓名或账号' });

        await search.fill('alpha');
        const value = await readAction('/members', () => search.press('Enter'));

        expect(value['items'].map((item) => item['account_id'])).toEqual(['a']);
        await button('查看详情', row(MEMBER)).click();
        await assertVisible(dialog('成员详情')).toContainText('成员学校');
    });
    await checkPage('部门管理', '/people/departments', async () => {
        await button('管理部门：组织部').click();
        await assertVisible(row(MEMBER, region('部门成员名单'))).toBeVisible();
    });
    await checkPage('座位表管理', '/people/seating', async () => {
        const year = page.getByRole('combobox', { name: '训练营' });
        const details = region('座位详情');
        const seat = button(MEMBER, region('教室座位图'));

        await year.selectOption('2026');
        await seat.click();
        await assertVisible(seat).toHaveAttribute('aria-pressed', 'true');
        await assertVisible(details).toContainText(MEMBER);
        await button('模拟离线', details).click();
        await assertVisible(details).toContainText('离线');
        await button('模拟恢复', details).click();
        await assertVisible(button('模拟离线', details)).toBeVisible();
    });
    await checkPage('管理员管理', '/people/admins', async () => {
        await button('账号详情', row('样例运营管理员')).click();
        await assertVisible(dialog('管理员账号详情')).toContainText('样例运营管理员');
    });
    await checkPage('消息通知', '/notices', async () => {
        const result = await readAction('/notifications', () => button('通知历史').click());

        expect(result['items'].length).toBeGreaterThan(0);
        const notice = result['items'][0];
        const receipts = await readAction('/notifications/' + notice['id'] + '/recipients', () => {
            return button('查看详情', row(notice['title'], region('通知历史'))).click();
        });

        expect(receipts['items'].length).toBeGreaterThan(0);
        const details = dialog('通知详情');

        await assertVisible(details).toContainText(notice['title']);
        await assertVisible(details.getByRole('region', { name: '实际收件回执' })).toContainText(
            receipts['items'][0]['name'],
        );
    });
    await checkPage('工程师认定', '/certifications', async () => {
        const list = region('工程师认定申请');
        const details = region('认定申请详情');
        const search = list.getByRole('textbox', { name: '搜索认定申请' });

        await search.fill('alpha');
        const detail = await readAction(/^\/api\/auth\/certification\/applications\/[^/]+$/, () => {
            return button('查看申请', row(MEMBER, list)).click();
        });

        expect(detail['username']).toBe('alpha');
        await assertVisible(details).toContainText(MEMBER);
        await button('返回申请列表', details).click();
        await assertVisible(search).toHaveValue('alpha');
    });
    await checkPage('徽章颁发', '/badges', async () => {
        await assertVisible(page.getByRole('status', { name: '徽章统计' })).toHaveText(
            /^[1-9]\d* 枚徽章 · [1-9]\d* 条颁发记录$/,
        );
        const result = await readAction('/badge-awards', () => page.getByRole('tab', { name: /颁发记录/ }).click());

        expect(result['items'].length).toBeGreaterThan(0);
        const award = result['items'][0];
        const awardRow = row(award['badge_name']).filter({ hasText: award['owner_name'] });

        await assertVisible(awardRow).toBeVisible();
        await button('查看颁发详情：' + award['badge_name'], awardRow).click();
        await assertVisible(dialog('颁发详情')).toContainText(award['owner_name']);
    });
    await checkPage('资料管理', '/documents', async () => {
        const roots = page.getByRole('navigation', { name: '资料目录' });
        const folderName = '验收目录-' + randomUUID().slice(0, 8);

        await assertVisible(button(/^进入母菜单 /, roots).first()).toBeVisible();
        await button('新建根目录', roots).click();
        await page.getByLabel('目录名称', { exact: true }).fill(folderName);
        const created = await readAction('/library/folders', () => button('新建目录').click(), 'POST', 201);

        expect(created['name']).toBe(folderName);
        await page.reload();
        await button('进入母菜单 ' + folderName, roots).click();
        await assertVisible(page.getByRole('heading', { name: folderName, exact: true })).toBeVisible();
    });
    expect(errors, '浏览器页面异常').toEqual([]);
    expect(failures, '九页验收失败').toEqual([]);
    console.log('九页验收通过');
} finally {
    await browser.close();
}
