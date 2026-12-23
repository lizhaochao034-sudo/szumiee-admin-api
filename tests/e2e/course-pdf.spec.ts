// 验证课程 PDF 的分步上传、手动绑定、保存与未确认回执恢复。
import { openCourseResources } from './courseResources';
import { expect, test, type Page } from './isolatedTest';

const files = '**/api/auth/library/files';
const course = '**/api/auth/learning/courses/course-1';
const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
const filename = '课程 讲义+一.PDF';
const mimeType = 'application/pdf';
const MAX_BYTES = 10 * 1024 * 1024;
const detail = {
    file_id: 'fedc0000-0000-4000-8000-000000000123',
    folder_id: null,
    title: filename,
    description: null,
    category: null,
    filename,
    purpose: 'general',
    version: 1,
    content_version: 1,
    media_type: 'application/octet-stream',
    size_bytes: pdf.length,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    references: [],
    course_usages: [],
};

async function openUpload(page: Page) {
    const errors: string[] = [];
    const writes: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
        if (request.method() !== 'GET') writes.push(request.method() + ' ' + new URL(request.url()).pathname);
    });
    const draft = await openCourseResources(page);
    const area = page.getByRole('region', { name: '上传本机 PDF' });
    const choose = area.getByLabel('本机 PDF', { exact: true });
    const upload = area.getByRole('button', { name: '上传到资料库' });
    const bind = area.getByRole('button', { name: '绑定此 PDF' });

    await expect(upload).toBeDisabled();
    return { draft, area, choose, upload, bind, writes, errors };
}

const uploadRequest = 'POST /api/auth/library/files';
const invalid = [
    '中断',
    '服务异常',
    '无详情',
    '错误用途',
    '正文版本非首版',
    '元数据版本非首版',
    '错误大小',
    '非约定成功码',
];

for (const scenario of invalid) {
    test('课程 PDF 上传未确认时保留草稿，禁止直接重发和绑定 · ' + scenario, async ({ page }) => {
        await page.route(files, (route) => {
            if (scenario === '中断') return route.abort('connectionreset');
            if (scenario === '服务异常') return route.fulfill({ status: 503, json: { detail: '暂不可用' } });
            if (scenario === '无详情') return route.fulfill({ status: 201, json: {} });
            const json = { ...detail };

            if (scenario === '错误用途') json['purpose'] = 'template';
            if (scenario === '正文版本非首版') json['content_version'] = 2;
            if (scenario === '元数据版本非首版') json['version'] = 2;
            if (scenario === '错误大小') json['size_bytes']++;
            return route.fulfill({ status: scenario === '非约定成功码' ? 200 : 201, json });
        });
        const { area, choose, upload, bind, writes, errors } = await openUpload(page);

        await choose.setInputFiles({ name: filename, mimeType, buffer: pdf });
        await upload.dblclick();
        await expect(area.getByRole('alert')).toContainText('上传结果未确认');
        await expect(area.getByRole('status')).toHaveCount(0);
        await expect(bind).toHaveCount(0);
        await expect(upload).toBeDisabled();
        await expect(choose).toHaveValue(/讲义\+一\.PDF$/);
        await expect(page.getByLabel('课程名称', { exact: true })).toHaveValue('未保存课程名');
        await choose.setInputFiles({ name: '另一份.pdf', mimeType, buffer: pdf });
        await expect(upload).toBeEnabled();
        await expect(area.getByRole('alert')).toHaveCount(0);
        expect({ writes, errors }).toEqual({ writes: [uploadRequest], errors: [] });
    });
}

test('课程 PDF 明确拒绝可重试，确认上传和绑定后仅手动保存写入草稿', async ({ page }) => {
    const { draft, area, choose, upload, bind, writes, errors } = await openUpload(page);
    const attachment = {
        name: filename,
        oss_key: null,
        url: null,
        library_file_id: detail['file_id'],
        library_content_version: 1,
    };
    const saved = { ...draft, name: '未保存课程名', materials: [attachment], draft_revision: 'b'.repeat(64) };
    let uploads = 0;
    let isSaved = false;
    let reads = 0;

    await page.route(files, (route) => {
        const body = route.request().postDataBuffer()!;

        expect(body.includes(pdf)).toBe(true);
        expect(body.includes(Buffer.from('filename="' + filename + '"'))).toBe(true);
        expect(body.toString()).toContain('name="title"\r\n\r\n' + filename);
        expect(body.toString()).toContain('name="purpose"\r\n\r\ngeneral');
        expect(body.toString()).not.toMatch(/name="(folder_id|replace_file_id|expected_version|course_id)"/);
        if (++uploads === 1) return route.fulfill({ status: 422, json: { detail: '文件无效' } });
        return route.fulfill({ status: 201, json: detail });
    });
    await page.route(course + '/draft', (route) => {
        expect(route.request().postDataJSON()).toMatchObject({
            expected_revision: draft['draft_revision'],
            materials: [attachment],
            name: saved['name'],
        });
        isSaved = true;
        return route.fulfill({ json: saved });
    });
    await page.route(course, (route) => {
        if (isSaved) reads++;
        return route.fulfill({ json: isSaved ? saved : draft });
    });
    await choose.setInputFiles({ name: filename, mimeType, buffer: pdf });
    await upload.click();
    await expect(area.getByRole('alert')).toContainText('422');
    await expect(upload).toBeEnabled();
    await expect(bind).toHaveCount(0);
    await upload.dblclick();
    await expect(area.getByRole('status')).toHaveText('已上传 ' + filename + ' · 内容 v1');
    await expect(upload).toBeDisabled();
    const unbind = page.getByRole('button', { name: '解除绑定 ' + filename + ' v1' });

    await expect(unbind).toHaveCount(0);
    await bind.click();
    await expect(bind).toBeDisabled();
    await expect(unbind).toHaveCount(1);
    await unbind.click();
    await expect(bind).toBeEnabled();
    await bind.click();
    expect(writes).toEqual([uploadRequest, uploadRequest]);
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByText('课程草稿已保存。')).toBeVisible();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await page.getByText('课程资源设置', { exact: true }).click();
    await expect(unbind).toBeVisible();
    expect(writes).toEqual([uploadRequest, uploadRequest, 'PUT /api/auth/learning/courses/course-1/draft']);
    expect(errors).toEqual([]);
});

test('课程 PDF 拒绝空文件、伪格式、超限和无效文件名，未上传时不写入', async ({ page }) => {
    const { area, choose, upload, bind, writes, errors } = await openUpload(page);
    const oversized = Buffer.alloc(MAX_BYTES + 1);

    pdf.copy(oversized);
    await page.route(files, (route) => route.fulfill({ status: 422, json: { detail: '服务端拒绝' } }));
    for (const { name, buffer, error } of [
        { name: '空.pdf', buffer: Buffer.alloc(0), error: '请选择 PDF 文件' },
        { name: '伪.pdf', buffer: Buffer.from('broken'), error: '请选择 PDF 文件' },
        { name: '讲义.txt', buffer: pdf, error: '请选择 PDF 文件' },
        { name: '超限.pdf', buffer: oversized, error: '10 MiB' },
        { name: '讲'.repeat(252) + '.pdf', buffer: pdf, error: '文件名' },
        { name: '隐\u200b形.pdf', buffer: pdf, error: '文件名' },
    ]) {
        await choose.setInputFiles({ name, mimeType, buffer });
        await upload.click();
        await expect(area.getByRole('alert')).toContainText(error);
        await expect(bind).toHaveCount(0);
        expect(writes).toEqual([]);
    }

    await choose.setInputFiles([]);
    await expect(upload).toBeDisabled();
    expect(errors).toEqual([]);
});

test('课程 PDF 接受恰好 10 MiB 与 255 字符文件名，标题按 120 个字符截取', async ({ page }) => {
    const { area, choose, upload, bind, writes, errors } = await openUpload(page);
    const name = '讲'.repeat(119) + '𠮷' + '义'.repeat(131) + '.pdf';
    const title = '讲'.repeat(119) + '𠮷';
    const buffer = Buffer.alloc(MAX_BYTES);

    pdf.copy(buffer);
    await page.route(files, (route) => {
        const body = route.request().postDataBuffer()!;

        expect(body.length).toBeLessThanOrEqual(MAX_BYTES + 32 * 1024);
        expect(body.includes(buffer)).toBe(true);
        expect(body.includes(Buffer.from('name="title"\r\n\r\n' + title + '\r\n'))).toBe(true);
        return route.fulfill({ status: 201, json: { ...detail, title, filename: name, size_bytes: MAX_BYTES } });
    });
    await choose.setInputFiles({ name, mimeType, buffer });
    await upload.click();
    await expect(area.getByRole('status')).toHaveText('已上传 ' + title + ' · 内容 v1');
    await expect(bind).toBeEnabled();
    expect({ writes, errors }).toEqual({ writes: [uploadRequest], errors: [] });
});
