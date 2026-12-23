// 用合成课程核验大作业的附件下载、保存回执和关闭后的列表回读。
import { readFile } from 'node:fs/promises';
import { openCourseDetail } from './courseResources';
import { expect, test, type Page, type Route } from './isolatedTest';

const path = '/api/auth/learning/courses/course-1/assignments';
const itemPath = path + '/task-1';
const pdf = { name: '作业 要求+一.PDF', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.5\n要求一\n%%EOF') };
const notes = { name: '配套 资料+甲.txt', mimeType: 'text/plain', buffer: Buffer.from('训练用配套材料') };

function fileRef(file: typeof pdf, index: number) {
    const id = 'b48d1c00-0000-4000-8000-' + String(index).padStart(12, '0');

    return {
        file_id: id,
        original_name: file.name,
        size_bytes: file.buffer.length,
        download_url: itemPath + '/files/' + id + '/download',
    };
}

const task = {
    assignment_id: 'task-1',
    course_id: 'course-1',
    name: '独立作业',
    description: '初始说明',
    revision: '100',
    requirement_pdf: fileRef(pdf, 1),
    attachments: [fileRef(notes, 2)],
};

async function openAssignments(page: Page, onRead: (route: Route) => Promise<void>) {
    const errors: string[] = [];
    const writes: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
        if (request.method() !== 'GET') writes.push(request.method() + ' ' + new URL(request.url()).pathname);
    });
    await openCourseDetail(page, onRead);
    const panel = page.getByRole('region', { name: '课程大作业' });
    const dialog = page.getByRole('dialog');
    const save = dialog.getByRole('button', { name: /^(?:loading\s+)?保\s*存$/ });

    // 初次加载包含会话和课程详情，等面板挂载后才开始各场景的交互断言。
    await panel.waitFor({ state: 'visible' });
    return { panel, dialog, save, errors, writes };
}

test('大作业列表拒绝混入其他课程，手动重试后显示真实空列表', async ({ page }) => {
    let reads = 0;
    const other = {
        ...task,
        assignment_id: 'task-2',
        course_id: 'course-2',
        name: '其他课程的作业',
        requirement_pdf: null,
        attachments: [],
    };
    const { panel, errors, writes } = await openAssignments(page, (route) => {
        reads += 1;
        const json = reads === 1 ? { items: [task, other], can_write: true } : { items: [], can_write: false };

        return route.fulfill({ json });
    });
    const feedback = panel.getByRole('alert');
    const empty = panel.getByText('暂无课程大作业', { exact: true });

    await expect(feedback).toHaveText(/课程大作业加载失败/);
    await expect(panel.getByText(other['name'], { exact: true })).toHaveCount(0);
    await expect(panel.getByText(task['name'], { exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: /编辑|新增/ })).toHaveCount(0);
    await expect(empty).toBeHidden();
    expect(reads).toBe(1);

    await feedback.getByRole('button', { name: /^重\s*试$/ }).click();
    await expect(empty).toBeVisible();
    await expect(feedback).toBeHidden();
    expect(reads).toBe(2);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
});

for (const failure of ['等长错误页', '错文件名', '部分响应', '正文截断', '缺少附件头', '连接中断', '文件不存在']) {
    test('大作业下载拒绝' + failure + '，只保存手动重试的原件', async ({ page }) => {
        const downloads: string[] = [];
        const isPdf = ['等长错误页', '部分响应', '连接中断'].includes(failure);
        const file = isPdf ? pdf : notes;
        const ref = isPdf ? task['requirement_pdf'] : task['attachments'][0];
        const { panel, errors, writes } = await openAssignments(page, (route) =>
            route.fulfill({ json: { items: [task], can_write: false } }),
        );
        let reads = 0;

        page.on('download', (download) => downloads.push(download.suggestedFilename()));
        await page.route('**' + ref['download_url'], (route) => {
            const filename = !reads && failure === '错文件名' ? '另一份.txt' : file.name;
            const headers = {
                'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
                'X-Content-Type-Options': 'nosniff',
            };
            const response = { headers, contentType: 'application/octet-stream', body: file.buffer };

            if (++reads === 1) {
                if (failure === '连接中断') return route.abort('connectionreset');
                if (failure === '文件不存在') return route.fulfill({ status: 404, json: { detail: '文件不存在' } });
                if (failure === '部分响应') return route.fulfill({ ...response, status: 206 });
                if (failure === '缺少附件头') return route.fulfill({ ...response, headers: {} });
                if (failure === '正文截断') return route.fulfill({ ...response, body: file.buffer.subarray(0, -1) });
                if (failure === '等长错误页') {
                    const body = '<p>Error</p>'.padEnd(file.buffer.length);

                    return route.fulfill({ headers, contentType: 'text/html', body });
                }
            }

            return route.fulfill(response);
        });
        const link = panel.getByRole('link', { name: file.name });
        const feedback = panel.getByRole('alert');

        await link.click();
        await expect.poll(async () => downloads.length || (await feedback.isVisible())).toBeTruthy();
        expect(downloads).toEqual([]);
        if (failure === '连接中断') await expect(feedback).toContainText('下载中断');
        if (failure === '文件不存在') await expect(feedback).toContainText('404');
        await expect(panel.getByRole('button', { name: /编辑|新增/ })).toHaveCount(0);
        expect(reads).toBe(1);
        const ready = page.waitForEvent('download');

        await link.click();
        const saved = await ready;

        expect(await readFile(await saved.path())).toEqual(file.buffer);
        expect(downloads).toEqual([file.name]);
        await expect(feedback).toBeHidden();
        expect(reads).toBe(2);
        expect(writes).toEqual([]);
        expect(errors).toEqual([]);
    });
}

const changed = { ...task, description: '新说明', revision: '101' };

async function prepareSave(page: Page, isNew: boolean, onWrite: (route: Route) => Promise<void>) {
    let reads = 0;
    const view = await openAssignments(page, (route) => {
        if (route.request().method() === 'POST') return onWrite(route);
        const items = ++reads === 1 ? (isNew ? [] : [task]) : [changed];

        return route.fulfill({ json: { items, can_write: true } });
    });
    const { panel, dialog } = view;

    await page.route('**' + itemPath, onWrite);
    await panel.getByRole('button', { name: isNew ? '新增大作业' : /^编\s*辑$/ }).click();
    if (isNew) {
        await dialog.getByLabel('作业名称').fill(task['name']);
        await dialog.getByLabel('要求 PDF').setInputFiles(pdf);
        await dialog.getByLabel('配套资料').setInputFiles(notes);
    }

    await dialog.getByLabel('文字要求').fill('新说明');
    return { ...view, readCount: () => reads };
}

const receipts = [
    ['新增', '空回执', 201, {}],
    ['新增', '错误状态', 200, changed],
    ['新增', '缺少要求', 201, { ...changed, requirement_pdf: null }],
    ['新增', '附件缺失', 201, { ...changed, attachments: [] }],
    ['新增', '连接中断', 0, null],
    ['新增', '网关超时', 504, { detail: 'gateway timeout' }],
    ['编辑', '课程不符', 200, { ...changed, course_id: 'other' }],
    ['编辑', '作业不符', 200, { ...changed, assignment_id: 'other' }],
    ['编辑', '版本未变', 200, { ...changed, revision: task['revision'] }],
    ['编辑', '旧说明', 200, { ...changed, description: task['description'] }],
    ['编辑', '要求换件', 200, { ...changed, requirement_pdf: fileRef(pdf, 4) }],
    ['编辑', '版本冲突', 409, { detail: '大作业已更新' }],
] as const;

for (const [action, problem, status, json] of receipts) {
    test('大作业' + action + '遇到' + problem + '，保留草稿并关闭后回读一次', async ({ page }) => {
        const isNew = action === '新增';
        const { panel, dialog, save, readCount, errors, writes } = await prepareSave(page, isNew, (route) =>
            status ? route.fulfill({ status, json }) : route.abort('connectionreset'),
        );
        const feedback = dialog.getByRole('alert');

        await save.click();
        await expect.poll(async () => (await feedback.isVisible()) || !(await dialog.isVisible())).toBe(true);
        await expect(panel).not.toContainText('大作业已保存');
        await expect(feedback).toContainText(status === 409 ? '作业已被更新' : '无法确认作业是否已保存');
        await expect(dialog.getByLabel('文字要求')).toHaveValue('新说明');
        if (isNew) await expect(dialog).toContainText('待上传：' + pdf.name);
        await expect(save).toBeDisabled();
        expect(readCount()).toBe(1);
        await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
        await expect(panel).toContainText('新说明');
        expect(readCount()).toBe(2);
        expect(writes).toEqual([isNew ? 'POST ' + path : 'PUT ' + itemPath]);
        expect(errors).toEqual([]);
    });
}

test('大作业新增收到明确拒绝后只按手动修正提交，成功后回读', async ({ page }) => {
    const bodies: string[] = [];
    const { panel, dialog, save, readCount, writes, errors } = await prepareSave(page, true, (route) => {
        bodies.push(route.request().postDataBuffer()!.toString());
        if (bodies.length === 1) return route.fulfill({ status: 422, json: { detail: '请修正文字要求' } });
        return route.fulfill({ status: 201, json: changed });
    });

    await dialog.getByLabel('文字要求').fill('需修正');
    await save.click();
    await expect(dialog.getByRole('alert')).toContainText('请修正文字要求');
    await expect(dialog).toContainText('待上传：' + pdf.name);
    await expect(save).toBeEnabled();
    expect(readCount()).toBe(1);
    expect(writes).toEqual(['POST ' + path]);
    await dialog.getByLabel('文字要求').fill('新说明');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(panel).toContainText('大作业已保存');
    await expect(panel).toContainText('新说明');
    expect(readCount()).toBe(2);
    expect(writes).toEqual(['POST ' + path, 'POST ' + path]);
    expect(bodies[1]).toContain('新说明');
    expect(bodies[1]).toContain('name="requirement_pdf"');
    expect(bodies[1]).toContain('name="attachments"');
    expect(bodies[1]).not.toContain('name="revision"');
    expect(errors).toEqual([]);
});

test('大作业编辑已确认后回读失败，只重试读取并保留成功提示', async ({ page }) => {
    let body = '';
    const { panel, dialog, save, readCount, writes, errors } = await prepareSave(page, false, (route) => {
        body = route.request().postDataBuffer()!.toString();
        return route.fulfill({ json: changed });
    });

    await page.route('**' + path, (route) => route.abort('connectionreset'), { times: 1 });
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(panel).toContainText('大作业已保存');
    await expect(panel).toContainText('课程大作业加载失败');
    await expect(panel.getByRole('button', { name: '新增大作业' })).toHaveCount(0);
    await panel.getByRole('button', { name: /^重\s*试$/ }).click();
    await expect(panel).toContainText('新说明');
    await expect(panel).toContainText('大作业已保存');
    expect(body).toContain('name="revision"\r\n\r\n100');
    expect(body).not.toContain('name="requirement_pdf"');
    expect(readCount()).toBe(2);
    expect(writes).toEqual(['PUT ' + itemPath]);
    expect(errors).toEqual([]);
});

test('大作业多行说明按实际表单换行回执，保留空行和段内空格', async ({ page }) => {
    const description = '第一行  内容\n\n第二行 + 示例';
    const saved = { ...changed, description: description.replaceAll('\n', '\r\n') };
    let body = '';
    let reads = 0;
    const { panel, dialog, save, writes, errors } = await openAssignments(page, (route) =>
        route.fulfill({ json: { items: [++reads === 1 ? task : saved], can_write: true } }),
    );

    await page.route('**' + itemPath, (route) => {
        body = route.request().postDataBuffer()!.toString();
        return route.fulfill({ json: saved });
    });
    await panel.getByRole('button', { name: /^编\s*辑$/ }).click();
    await dialog.getByLabel('文字要求').fill('  ' + description + '  ');
    await save.click();
    await expect.poll(() => body).toContain('name="description"\r\n\r\n' + saved['description'] + '\r\n');
    await expect(dialog).toBeHidden();
    await expect(panel).toContainText('大作业已保存');
    await expect(panel).toContainText('第二行 + 示例');
    expect(reads).toBe(2);
    expect(writes).toEqual(['PUT ' + itemPath]);
    expect(errors).toEqual([]);
});

test('大作业旧记录无要求 PDF，清空说明时保留原附件', async ({ page }) => {
    const original = { ...task, requirement_pdf: null };
    const saved = { ...original, revision: '102', description: null };
    let body = '';
    let reads = 0;
    const { panel, dialog, save, writes, errors } = await openAssignments(page, (route) =>
        route.fulfill({ json: { items: [++reads === 1 ? original : saved], can_write: true } }),
    );

    await page.route('**' + itemPath, (route) => {
        body = route.request().postDataBuffer()!.toString();
        return route.fulfill({ json: saved });
    });
    await panel.getByRole('button', { name: /^编\s*辑$/ }).click();
    await dialog.getByLabel('文字要求').fill('   ');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(panel).toContainText('大作业已保存');
    await expect(panel).toContainText('暂无可下载的要求 PDF');
    await expect(panel.getByRole('link', { name: notes.name })).toBeVisible();
    await expect(panel).not.toContainText(task['description']);
    expect(body).toContain('name="description"\r\n\r\n\r\n');
    expect(body).not.toMatch(/name="(?:requirement_pdf|remove_attachment_ids|attachments)"/);
    expect(reads).toBe(2);
    expect(writes).toEqual(['PUT ' + itemPath]);
    expect(errors).toEqual([]);
});

for (const scenario of ['正常乱序', '复用旧附件', '复用旧要求', '重复编号', '附件大小不符']) {
    test('大作业同名重传与要求替换，回执' + scenario, async ({ page }) => {
        const other = { ...notes, buffer: Buffer.from('不同长度') };
        const attachments = [fileRef(other, 3), fileRef(notes, 4), fileRef(notes, 5)];
        const saved = { ...changed, requirement_pdf: fileRef(pdf, 6), attachments };
        let reads = 0;
        let body = '';

        if (scenario === '复用旧附件') attachments[1] = task['attachments'][0];
        if (scenario === '复用旧要求') saved['requirement_pdf'] = task['requirement_pdf'];
        if (scenario === '重复编号') attachments[2] = attachments[1];
        if (scenario === '附件大小不符') attachments[0] = fileRef(notes, 3);
        const { panel, dialog, save, writes, errors } = await openAssignments(page, (route) =>
            route.fulfill({
                json: { items: [++reads === 1 || scenario !== '正常乱序' ? task : saved], can_write: true },
            }),
        );

        await page.route('**' + itemPath, (route) => {
            body = route.request().postDataBuffer()!.toString();
            return route.fulfill({ json: saved });
        });
        await panel.getByRole('button', { name: /^编\s*辑$/ }).click();
        await dialog.getByLabel('文字要求').fill(changed['description']);
        await dialog.getByRole('button', { name: /^移\s*除$/ }).click();
        await dialog.getByLabel('要求 PDF').setInputFiles(pdf);
        await dialog.getByLabel('配套资料').setInputFiles([notes, notes, other]);
        await save.click();
        if (scenario === '正常乱序') {
            await expect(dialog).toBeHidden();
            await expect(panel).toContainText('大作业已保存');
            await expect(panel.getByRole('link', { name: notes.name })).toHaveCount(3);
        } else {
            await expect(dialog.getByRole('alert')).toContainText('无法确认作业是否已保存');
            await expect(save).toBeDisabled();
            await expect(panel).not.toContainText('大作业已保存');
            expect(reads).toBe(1);
            await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
            await expect(panel).toContainText(task['description']);
        }
        expect(body).toContain('name="remove_attachment_ids"\r\n\r\n' + task['attachments'][0]['file_id']);
        expect(body.match(/name="attachments"/g)).toHaveLength(3);
        expect(body).toContain('name="requirement_pdf"');
        expect(reads).toBe(2);
        expect(writes).toEqual(['PUT ' + itemPath]);
        expect(errors).toEqual([]);
    });
}
