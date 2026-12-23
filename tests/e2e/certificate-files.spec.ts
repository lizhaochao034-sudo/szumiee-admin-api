// 验证认定页面的证书模板回执、批量导出与异常恢复。
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './isolatedTest';

const root = {
    folder_id: '9ac70000-0000-4000-8000-000000000001',
    parent_id: null,
    kind: 'association',
    name: '协会资料',
    archived_at: null,
    version: 1,
    child_folder_count: 1,
    file_count: 0,
    subtree_file_count: 0,
};
const folder = {
    ...root,
    folder_id: '9ac70000-0000-4000-8000-000000000002',
    parent_id: root['folder_id'],
    name: '证书模板',
    child_folder_count: 0,
    subtree_file_count: null,
};
const pdf = { name: '证书模板+中文.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF\n') };
const detail = {
    file_id: '9ac70000-0000-4000-8000-000000000003',
    folder_id: folder['folder_id'],
    title: '合成证书模板',
    description: '保留的资料说明',
    category: null,
    filename: pdf['name'],
    purpose: 'template',
    version: 1,
    content_version: 1,
    media_type: 'application/octet-stream',
    size_bytes: pdf['buffer'].length,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    references: [],
    course_usages: [],
};
const files = '**/api/auth/library/files';
const api = '**/api/auth/certification/';

async function openWorkspace(page: Page) {
    const errors: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'demo-admin',
                name: '审核员',
                role: 'admin',
                write_capabilities: { business_admin: true, library_file_write: true, certificate_export: true },
            },
        }),
    );
    await page.route('**/api/auth/overview', (route) =>
        route.fulfill({ json: { certifications: { 初阶: 0, 中阶: 0, 高阶: 0, 卓越: 0 } } }),
    );
    await page.route(api + 'applications?*', (route) =>
        route.fulfill({ json: { items: [], total: 0, pending_total: 0, next_offset: null } }),
    );
    await page.route('**/api/auth/members?*', (route) => route.fulfill({ json: { items: [], next_offset: null } }));
    await page.route('**/api/auth/library/files?*', (route) =>
        route.fulfill({ json: { items: [], next_offset: null } }),
    );
    await page.goto('/certifications?level=高阶');
    return errors;
}

async function openTemplate(page: Page) {
    await page.route('**/api/auth/library/folders?*', (route) => {
        const parent = new URL(route.request().url()).searchParams.get('parent_id');
        const items = parent === root['folder_id'] ? [folder] : parent ? [] : [root];

        return route.fulfill({ json: { items, next_offset: null } });
    });
    const errors = await openWorkspace(page);
    const dialog = page.getByRole('dialog', { name: '上传证书模板' });
    const location = dialog.getByLabel(/^保存位置/);
    const picker = dialog.getByLabel('本机文件', { exact: true });
    const title = dialog.getByLabel('名称', { exact: true });
    const description = dialog.getByRole('textbox', { name: '资料说明（选填）', exact: true });
    const save = dialog.getByRole('button', { name: '保存资料', exact: true });
    const success = page.getByText('模板已保存到资料库', { exact: true });

    await page.getByRole('button', { name: '上传证书模板', exact: true }).click();
    await dialog.getByLabel('认定等级', { exact: true }).click();
    await page
        .locator('.ant-select-item-option-content')
        .filter({ hasText: /^高阶$/ })
        .click();
    await dialog.getByLabel('适用年度', { exact: true }).fill('2026');
    await dialog.getByLabel('版本号', { exact: true }).fill('1');
    await location.selectOption(folder['folder_id']);
    await expect(save).toBeDisabled();
    await picker.setInputFiles(pdf);
    await title.fill(detail['title']);
    await description.fill(detail['description']);
    return { errors, dialog, location, picker, title, description, save, success };
}

for (const scenario of ['网络中断', '服务异常', '空回执', '用途不符', '目录不符', '非约定成功码']) {
    test('证书模板结果未确认时保留所选位置和表单 · ' + scenario, async ({ page }) => {
        let uploads = 0;

        await page.route(files, (route) => {
            uploads++;
            if (scenario === '网络中断') return route.abort('connectionreset');
            if (scenario === '服务异常') return route.fulfill({ status: 503, json: { detail: '暂不可用' } });
            if (scenario === '空回执') return route.fulfill({ status: 201, json: {} });
            const json = { ...detail };

            if (scenario === '用途不符') json['purpose'] = 'general';
            if (scenario === '目录不符') json['folder_id'] = root['folder_id'];
            return route.fulfill({ status: scenario === '非约定成功码' ? 200 : 201, json });
        });
        const { errors, dialog, location, picker, title, description, save, success } = await openTemplate(page);

        await save.click();
        await expect(dialog.getByRole('alert')).toContainText('上传结果未确认');
        await expect(success).toHaveCount(0);
        await expect(save).toBeDisabled();
        await expect(location).toHaveValue(folder['folder_id']);
        await expect(title).toHaveValue(detail['title']);
        await expect(description).toHaveValue(detail['description']);
        await expect(picker).toHaveValue(/中文\.pdf$/);
        await title.fill('修订后的模板');
        await expect(save).toBeDisabled();
        await picker.setInputFiles({ ...pdf, name: '另一份.pdf' });
        await expect(save).toBeEnabled();
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        expect({ errors, uploads }).toEqual({ errors: [], uploads: 1 });
    });
}

test('证书模板明确拒绝可修正重试，仅匹配的 201 回执关闭弹窗', async ({ page }) => {
    let uploads = 0;

    await page.route(files, (route) => {
        const data = route.request().postDataBuffer()!;

        expect(route.request().method()).toBe('POST');
        for (const field of ['title', 'description', 'folder_id', 'purpose'] as const) {
            expect(
                data.includes(
                    Buffer.from(
                        'name="' +
                            field +
                            '"\r\n\r\n' +
                            (field === 'description' ? '[工程师认定 2026 高阶 V1] ' : '') +
                            detail[field] +
                            '\r\n',
                    ),
                ),
            ).toBe(true);
        }
        if (++uploads === 1) return route.fulfill({ status: 415, json: { detail: '证书模板仅支持 PDF 文件' } });
        expect(data.includes(pdf['buffer'])).toBe(true);
        return route.fulfill({ status: 201, json: detail });
    });
    const { errors, dialog, picker, save, success } = await openTemplate(page);

    await picker.setInputFiles({ ...pdf, buffer: Buffer.from('invalid') });
    await save.click();
    await expect(dialog.getByRole('alert')).toContainText('证书模板仅支持 PDF 文件');
    await expect(save).toBeEnabled();
    await picker.setInputFiles(pdf);
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(success).toBeVisible();
    expect({ errors, uploads }).toEqual({ errors: [], uploads: 2 });
});

// 采用服务端同款标准库生成独立样本，不复用客户端的归档检查实现。
function makeZip(count: number, sizes: number[] = [], invalidPdf = false) {
    const program = [
        'from io import BytesIO',
        'import json, sys',
        'from zipfile import ZipFile, ZIP_STORED',
        'buffer = BytesIO()',
        'sizes = json.loads(sys.argv[2])',
        'with ZipFile(buffer, "w", compression=ZIP_STORED) as archive:',
        '    for n in range(1, int(sys.argv[1]) + 1):',
        '        header = f"%PDF-1.7\\r\\n{n}\\n".encode()',
        '        trailer = b"%%EOF\\r\\n" if sys.argv[3] == "false" else b"---"',
        '        size = sizes[n-1] if sizes else len(header) + len(trailer)',
        '        data = header.ljust(size - len(trailer), b" ") + trailer',
        '        archive.writestr(f"certificate-{n:02}.pdf", data)',
        'sys.stdout.buffer.write(buffer.getvalue())',
    ];
    const args = ['-I', '-B', '-c', program.join('\n'), String(count), JSON.stringify(sizes), String(invalidPdf)];

    return execFileSync('python3', args, { maxBuffer: 26 * 1024 * 1024 });
}

const zipHeaders = {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="certificates.zip"',
};
const exportPath = api + 'certificate-exports';
const records = Array.from({ length: 21 }, (_, index) => ({
    certificate_id: 'cert-' + String(index + 1).padStart(2, '0'),
    account_id: 'student-' + (index + 1),
    name: '合成学员' + (index + 1),
    school: '示例学校',
    level: '高阶',
    status: 'passed',
    approved_at_ms: Date.UTC(2026, 10, 6),
}));

async function openCertificates(page: Page) {
    const downloads: string[] = [];

    page.on('download', (saved) => downloads.push(saved.suggestedFilename()));
    await page.route(api + 'certificates?*', (route) => {
        const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
        const items = records.slice(offset, offset + 20);

        return route.fulfill({ json: { items, next_offset: offset === 0 ? 20 : null } });
    });
    const errors = await openWorkspace(page);

    await page.getByRole('tab', { name: '证书管理' }).click();
    await page.getByText('颁发记录', { exact: true }).click();
    const select = (index: number) =>
        page.getByRole('checkbox', { name: new RegExp(records[index]['certificate_id']) });
    const download = page.getByRole('button', { name: /下载选中证书/ });

    await expect(download).toBeDisabled();
    await expect(select(0)).toBeVisible();
    return { download, select, downloads, errors };
}

// 第一次响应先交付一块归档正文，再模拟连接中断或读取超时。重试沿用完整响应。
async function interruptExport(page: Page, isTimeout: boolean) {
    await page.evaluate((timeout) => {
        const original = window.fetch;

        window.fetch = async (...args) => {
            const response = await original(...args);

            if (!new URL(response.url).pathname.endsWith('/certificate-exports')) return response;
            window.fetch = original;
            const first = new Uint8Array(await response.arrayBuffer()).subarray(0, 32);
            const stream = new ReadableStream({
                start(controller) {
                    controller.enqueue(first);
                },
                pull(controller) {
                    controller.error(timeout ? new DOMException('请求超时', 'TimeoutError') : new TypeError('断开'));
                },
            });

            return new Response(stream, response);
        };
    }, isTimeout);
}

const failures = [
    '缺少附件头',
    '部分响应',
    '截断',
    '缺件',
    '多件',
    '等长损坏',
    '目录错位',
    'PDF 残缺',
    '伪媒体类型',
    '网络中断',
    '正文中断',
    '正文超时',
    '服务端拒绝',
];

for (const scenario of failures) {
    test('证书导出拒绝' + scenario + '，保留选中顺序且手动重试只下载完整一批', async ({ page }) => {
        const zip = makeZip(2);
        const { download, select, downloads, errors } = await openCertificates(page);
        let requests = 0;

        await page.route(exportPath, (route) => {
            expect(route.request().method()).toBe('POST');
            expect(route.request().postDataJSON()).toEqual({ certificate_ids: ['cert-02', 'cert-01'] });
            if (++requests > 1) return route.fulfill({ headers: zipHeaders, body: zip });
            if (scenario === '网络中断') return route.abort('connectionreset');
            if (scenario === '服务端拒绝') return route.fulfill({ status: 409, json: { detail: '证书文件不存在' } });
            const headers: Record<string, string> = { ...zipHeaders };
            let body = Buffer.from(zip);

            if (scenario === '缺少附件头') delete headers['Content-Disposition'];
            if (scenario === '伪媒体类型') headers['Content-Type'] = 'application/zip-error';
            if (scenario === '截断') body = body.subarray(0, -3);
            if (scenario === '缺件') body = Buffer.from(makeZip(1));
            if (scenario === '多件') body = Buffer.from(makeZip(3));
            if (scenario === '目录错位') body[body.indexOf('PK\x01\x02') + 42] ^= 1;
            if (scenario === 'PDF 残缺') body = Buffer.from(makeZip(2, [], true));
            if (scenario === '等长损坏') body[body.indexOf('%PDF-') + 10] ^= 1;
            return route.fulfill({ status: scenario === '部分响应' ? 206 : 200, headers, body });
        });
        if (scenario.startsWith('正文')) await interruptExport(page, scenario === '正文超时');
        await select(1).check();
        await select(0).check();
        await download.click();
        const feedback = page.getByRole('status').filter({ hasText: /证书|下载|409|Failed to fetch/ });

        await expect(feedback).toBeVisible();
        await expect(feedback).not.toContainText('已下载');
        if (scenario === '服务端拒绝') await expect(feedback).toContainText('409 · 证书文件不存在');
        if (scenario.endsWith('中断')) await expect(feedback).toContainText('下载中断');
        if (scenario === '正文超时') await expect(feedback).toContainText('下载超时');
        await expect(select(0)).toBeChecked();
        await expect(select(1)).toBeChecked();
        expect({ downloads, requests }).toEqual({ downloads: [], requests: 1 });
        const pending = page.waitForEvent('download');

        await download.click();
        const saved = await pending;

        expect((await readFile(await saved.path())).equals(zip)).toBe(true);
        await expect(feedback).toHaveText('证书 ZIP 已下载');
        expect({ downloads, requests, errors }).toEqual({ downloads: ['已签发证书.zip'], requests: 2, errors: [] });
    });
}

test('证书导出满 20 件后跨页禁止第 21 件，413 保留选择，手动重试同一批', async ({ page }) => {
    test.setTimeout(60000);
    const { download, select, downloads, errors } = await openCertificates(page);
    const zip = makeZip(20);
    const ids = records.slice(0, 20).map((record) => record['certificate_id']);
    let requests = 0;

    await page.route(exportPath, (route) => {
        expect(route.request().postDataJSON()).toEqual({ certificate_ids: ids });
        if (++requests === 1) return route.fulfill({ status: 413, json: { detail: '证书文件或批次超出大小限制' } });
        return route.fulfill({ headers: zipHeaders, body: zip });
    });
    for (let index = 0; index < 20; index++) await select(index).check();
    await expect(download).toContainText('（20）');
    await page.getByRole('button', { name: '下一页' }).click();
    await expect(select(20)).toBeDisabled();
    await download.click();
    await expect(page.getByText('413 · 证书文件或批次超出大小限制')).toBeVisible();
    await expect(download).toContainText('（20）');
    expect({ downloads, requests }).toEqual({ downloads: [], requests: 1 });
    const pending = page.waitForEvent('download');

    await download.click();
    const saved = await pending;

    expect((await readFile(await saved.path())).equals(zip)).toBe(true);
    expect({ downloads, requests, errors }).toEqual({ downloads: ['已签发证书.zip'], requests: 2, errors: [] });
});

test('证书导出按 PDF 字节分别限制单件和整批，完整 25 MiB 加 ZIP 开销可下载', async ({ page }) => {
    test.setTimeout(120000);
    const max = 5 * 1024 * 1024;
    const { download, select, downloads, errors } = await openCertificates(page);
    const ids = records.slice(0, 6).map((record) => record['certificate_id']);
    const sizes = [
        [max + 1, 64, 64, 64, 64, 64],
        [max, max, max, max, max - 63, 64],
        [max, max, max, max, max - 64, 64],
    ];
    let requests = 0;
    let accepted: Buffer | undefined;

    await page.route(exportPath, (route) => {
        expect(route.request().postDataJSON()).toEqual({ certificate_ids: ids });
        const zip = makeZip(ids.length, sizes[requests++]);

        if (requests === 3) accepted = zip;
        return route.fulfill({ headers: zipHeaders, body: zip });
    });
    for (let index = 0; index < ids.length; index++) await select(index).check();
    for (const attempt of [1, 2]) {
        await download.click();
        await expect(page.getByRole('status').filter({ hasText: /证书/ })).toContainText('超出大小限制');
        await expect(download).toBeEnabled();
        expect({ requests, downloads }).toEqual({ requests: attempt, downloads: [] });
        await expect(select(5)).toBeChecked();
    }

    const pending = page.waitForEvent('download');

    await download.click();
    const saved = await pending;

    expect(accepted!.length).toBeGreaterThan(25 * 1024 * 1024);
    expect((await readFile(await saved.path())).equals(accepted!)).toBe(true);
    expect({ requests, downloads, errors }).toEqual({ requests: 3, downloads: ['已签发证书.zip'], errors: [] });
});
