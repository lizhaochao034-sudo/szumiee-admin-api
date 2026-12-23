// 验证浏览器真实登录、申请材料隔离及两种终审的写后回读。
import { chromium, expect } from '@playwright/test';

const origin = process.env['CERT_DETAIL_URL'];
if (origin !== 'http://127.0.0.1:4600') throw new Error('仅允许连接认定详情隔离服务');

const browser = await chromium.launch();
try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + '/login');
    const login = await page.evaluate(async () => {
        const response = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account: 'writer', password: 'test-only-password' }),
        });

        return response.status;
    });
    expect(login).toBe(200);
    await page.goto(origin + '/certifications');
    const list = page.getByRole('region', { name: '工程师认定申请' });
    const search = list.getByRole('textbox', { name: '搜索认定申请' });
    const detail = page.getByRole('region', { name: '认定申请详情' });

    await search.fill('学员');
    await list.getByRole('row').filter({ hasText: '初阶' }).getByRole('button', { name: '查看申请' }).click();
    await expect(detail.getByRole('table')).toContainText('course-24');
    await expect(detail.getByRole('table')).toContainText('submission-24');
    await expect(detail).toContainText('暂无申请归属记录');
    await expect(detail).toContainText('初审人');
    await expect(list).toHaveCount(0);
    const review = page.getByRole('dialog', { name: '核对终审操作' });

    await detail.getByRole('button', { name: '退回补充材料' }).click();
    await review.getByLabel('补充项').selectOption('report');
    await review.getByLabel('补充要求').fill('补充签名');
    await review.getByLabel('审核理由').fill('缺签名');
    await review.getByRole('button', { name: '确认提交' }).click();
    await expect(detail).toContainText('已退回或驳回');
    await expect(detail).toContainText('补充签名');
    await expect(detail.getByRole('button', { name: '最终审核' })).toBeDisabled();
    await detail.getByRole('button', { name: '返回申请列表' }).click();
    await expect(search).toHaveValue('学员');
    await list.getByRole('row').filter({ hasText: '中阶' }).getByRole('button', { name: '查看申请' }).click();
    await expect(detail).toContainText('本次申请暂无可读取的课程与作业关联');
    await expect(detail).not.toContainText('course-24');
    await detail.getByRole('button', { name: '最终审核' }).click();
    await review.getByRole('button', { name: '确认提交' }).click();
    await expect(detail.getByText('待签发', { exact: true }).first()).toBeVisible();
    await expect(detail).toContainText('终审人');
    await page.reload();
    await expect(detail.getByText('待签发', { exact: true }).first()).toBeVisible();
    expect(errors).toEqual([]);
    console.log('认定详情 Chromium → FastAPI → 独占 PostgreSQL 验收通过');
} finally {
    await browser.close();
}
