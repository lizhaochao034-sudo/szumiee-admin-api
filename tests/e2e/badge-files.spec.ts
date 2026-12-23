// 验证徽章图标上传与定义保存的独立回执，避免重试重复写入与固定版本漂移。
import { expect, test, type Page, type Route } from './isolatedTest';

const png = {
    name: '合成图标+1.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
    ),
};
const icon = {
    file_id: 'ab340000-0000-4000-8000-000000000001',
    folder_id: null,
    title: png['name'],
    filename: png['name'],
    purpose: 'general',
    description: null,
    category: null,
    version: 1,
    content_version: 1,
    media_type: png['mimeType'],
    size_bytes: png['buffer'].length,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    references: [],
    course_usages: [],
};
const created = {
    badge_id: 'badge_demo',
    name: '学习之星',
    intro: '',
    type: 'study',
    status: 'active',
    image_url: '/api/auth/badges/badge_demo/icon',
    icon_file_id: icon['file_id'],
    icon_content_version: 1,
    version: 1,
};
const prior = { ...created, name: '旧名称', version: 4, icon_content_version: 2 };
const uploadPath = '**/api/auth/library/files';
const badges = '**/api/auth/badges';
type Respond = (route: Route, attempt: number) => Promise<void>;

async function openEditor(page: Page, isNew: boolean, onSave?: Respond, onUpload?: Respond) {
    const uploads: string[] = [];
    const writes: Record<string, unknown>[] = [];
    const reads: string[] = [];
    const errors: string[] = [];
    let current = isNew ? null : prior;

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'demo-admin',
                name: '审核员',
                role: 'admin',
                write_capabilities: { badge_write: true, library_file_write: true },
            },
        }),
    );
    await page.route(badges + '?*', (route) => {
        reads.push(route.request().method());
        const items = current ? [{ ...current, awarded_count: 0 }] : [];

        return route.fulfill({ json: { items, badge_total: items.length, award_total: 0, next_offset: null } });
    });
    await page.route(badges + '/*/icon', (route) => route.fulfill({ contentType: 'image/png', body: png['buffer'] }));
    await page.route(uploadPath, (route) => {
        expect(route.request().method()).toBe('POST');
        uploads.push(route.request().postDataBuffer()!.toString());
        return onUpload ? onUpload(route, uploads.length) : route.fulfill({ status: 201, json: icon });
    });
    await page.route(isNew ? badges : badges + '/badge_demo', (route) => {
        expect(route.request().method()).toBe(isNew ? 'POST' : 'PATCH');
        const body = route.request().postDataJSON();

        writes.push(body);
        if (onSave) return onSave(route, writes.length);
        // 同一个资料 ID 再次提交会固定到第七版，新上传的资料则从第一版开始。
        const previous = current ?? prior;
        const fileId = body['icon_file_id'];
        const version = fileId === prior['icon_file_id'] ? 7 : 1;

        current = isNew
            ? created
            : {
                  ...previous,
                  name: body['name'] ?? previous['name'],
                  version: previous['version'] + 1,
                  icon_file_id: fileId ?? previous['icon_file_id'],
                  icon_content_version: fileId ? version : previous['icon_content_version'],
              };
        return route.fulfill({ status: isNew ? 201 : 200, json: current });
    });
    await page.goto('/badges');
    await expect(page.getByRole('status', { name: '徽章统计' })).toContainText('枚徽章', { timeout: 15000 });
    await page.getByRole('button', { name: isNew ? /新建徽章/ : /编\s*辑/ }).click();
    const dialog = page.getByRole('dialog', { name: isNew ? '新建徽章' : '编辑徽章' });
    const save = dialog.getByRole('button', { name: /保存徽章/ });
    const name = dialog.getByLabel('徽章名称（必填）', { exact: true });
    const picker = dialog.locator('input[type=file]');

    await name.fill(created['name']);
    if (isNew) await picker.setInputFiles(png);
    return { dialog, name, picker, save, uploads, reads, writes, errors };
}

test('新增徽章允许空简介，上传成功才按文件编号保存并回读', async ({ page }) => {
    const { dialog, save, uploads, writes, reads, errors } = await openEditor(page, true);

    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('article')).toContainText(created['name']);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toContain('name="purpose"\r\n\r\ngeneral');
    expect(uploads[0]).toContain('filename="' + png['name'] + '"');
    expect(writes).toEqual([{ name: created['name'], type: 'study', intro: '', icon_file_id: icon['file_id'] }]);
    expect(reads).toEqual(['GET', 'GET']);
    expect(errors).toEqual([]);
});

test('只改名称时不重绑已换版的资料图标', async ({ page }) => {
    const { dialog, save, uploads, writes, reads } = await openEditor(page, false);

    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('article')).toContainText(created['name']);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ name: created['name'], expected_version: 4 });
    expect(writes[0]).not.toHaveProperty('icon_file_id');
    expect(writes[0]).not.toHaveProperty('image_url');
    expect(uploads).toEqual([]);
    expect(reads).toEqual(['GET', 'GET']);
});

test('保存定义被明确拒绝时仅手动重试定义，复用已确认图标', async ({ page }) => {
    const { dialog, name, save, uploads, writes, reads } = await openEditor(page, true, (route, attempt) =>
        attempt === 1
            ? route.fulfill({ status: 422, json: { detail: '请修正名称' } })
            : route.fulfill({ status: 201, json: { ...created, name: '新名称' } }),
    );

    await save.click();
    await expect(dialog.getByRole('status')).toContainText('请修正名称');
    expect(writes).toHaveLength(1);
    expect(reads).toHaveLength(1);
    await name.fill('新名称');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => reads.length).toBe(2);
    expect(uploads).toHaveLength(1);
    expect(writes).toEqual([
        { name: created['name'], type: 'study', intro: '', icon_file_id: icon['file_id'] },
        { name: '新名称', type: 'study', intro: '', icon_file_id: icon['file_id'] },
    ]);
});

test('图标上传回执残缺时不发定义，保留名称并要求重新选图', async ({ page }) => {
    const { dialog, name, save, uploads, writes } = await openEditor(page, true, undefined, (route) =>
        route.fulfill({ status: 201, json: { file_id: icon['file_id'] } }),
    );

    await save.click();
    await expect(dialog.getByRole('status')).toContainText('图标上传结果');
    await expect(name).toHaveValue(created['name']);
    await expect(save).toBeDisabled();
    expect(uploads).toHaveLength(1);
    expect(writes).toEqual([]);
});

test('定义空回执不报成功，保留草稿并关闭后回读', async ({ page }) => {
    const { dialog, name, save, uploads, writes, reads } = await openEditor(page, true, (route) =>
        route.fulfill({ status: 201, json: {} }),
    );

    await save.click();
    await expect(dialog.getByRole('status')).toContainText('徽章保存结果');
    await expect(name).toHaveValue(created['name']);
    await expect(save).toBeDisabled();
    expect(reads).toHaveLength(1);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect.poll(() => reads.length).toBe(2);
    expect(uploads).toHaveLength(1);
    expect(writes).toHaveLength(1);
});

const otherId = 'ab340000-0000-4000-8000-000000000002';

test('选图后手填资料编号，以最后指定的资料保存且不上传本地图片', async ({ page }) => {
    const updated = { ...created, version: 5, icon_file_id: otherId, icon_content_version: 6 };
    const { dialog, picker, save, uploads, writes } = await openEditor(page, false, (route) =>
        route.fulfill({ json: updated }),
    );

    await picker.setInputFiles(png);
    await dialog.locator('summary').click();
    await dialog.getByLabel('资料文件 ID', { exact: true }).fill(otherId);
    await save.click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toMatchObject({ icon_file_id: otherId, expected_version: 4 });
    expect(writes[0]).not.toHaveProperty('image_url');
    expect(uploads).toHaveLength(0);
    await expect(dialog).toBeHidden();
});

test('选图后切换到外部图标，清空本地文件并仅保存指定地址', async ({ page }) => {
    const url = 'https://example.invalid/icon.png';
    const updated = { ...created, version: 5, image_url: url, icon_file_id: null, icon_content_version: null };
    const { dialog, picker, save, uploads, writes } = await openEditor(page, false, (route) =>
        route.fulfill({ json: updated }),
    );

    await picker.setInputFiles(png);
    await dialog.locator('summary').click();
    await dialog.getByRole('combobox', { name: '图标来源' }).selectOption('url');
    await expect(picker).toHaveValue('');
    await expect(save).toBeDisabled();
    await dialog.getByLabel('HTTPS 地址', { exact: true }).fill(url);
    await save.click();
    await expect(dialog).toBeHidden();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ image_url: url, expected_version: 4 });
    expect(writes[0]).not.toHaveProperty('icon_file_id');
    expect(uploads).toHaveLength(0);
});

test('换图成功后重开只改名，文件框清空并沿用回读版本', async ({ page }) => {
    const { dialog, name, picker, save, uploads, writes, reads, errors } = await openEditor(
        page,
        false,
        undefined,
        (route) => route.fulfill({ status: 201, json: { ...icon, file_id: otherId } }),
    );

    await picker.setInputFiles(png);
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('article')).toContainText(created['name']);
    await page.getByRole('button', { name: /编\s*辑/ }).click();
    await expect(picker).toHaveValue('');
    await expect(name).toHaveValue(created['name']);
    await name.fill('再次改名');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('article')).toContainText('再次改名');
    expect(uploads).toHaveLength(1);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ icon_file_id: otherId, expected_version: 4 });
    expect(writes[1]).toMatchObject({ name: '再次改名', expected_version: 5 });
    expect(writes[1]).not.toHaveProperty('icon_file_id');
    expect(writes[1]).not.toHaveProperty('image_url');
    expect(reads).toEqual(['GET', 'GET', 'GET']);
    expect(errors).toEqual([]);
});

test('取消被拒绝的编辑后重开，文件、回执和提示都不跨表单', async ({ page }) => {
    const { dialog, name, picker, save, uploads, writes, reads } = await openEditor(page, false, (route, attempt) =>
        attempt === 1
            ? route.fulfill({ status: 422, json: { detail: '请修正名称' } })
            : route.fulfill({ json: { ...prior, name: created['name'], version: 5 } }),
    );

    await picker.setInputFiles(png);
    await save.click();
    await expect(dialog.getByRole('status')).toContainText('请修正名称');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: /编\s*辑/ }).click();
    await expect(name).toHaveValue(prior['name']);
    await expect(picker).toHaveValue('');
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await name.fill(created['name']);
    await save.click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => reads.length).toBe(2);
    expect(uploads).toHaveLength(1);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toHaveProperty('icon_file_id', icon['file_id']);
    expect(writes[1]).not.toHaveProperty('icon_file_id');
});

test('同名同大小图片重新选择后不复用前一次上传编号', async ({ page }) => {
    const { dialog, picker, save, uploads, writes } = await openEditor(
        page,
        true,
        (route, attempt) =>
            attempt === 1
                ? route.fulfill({ status: 422, json: { detail: '请重新选择' } })
                : route.fulfill({ status: 201, json: { ...created, icon_file_id: otherId } }),
        (route, attempt) => route.fulfill({ status: 201, json: attempt === 1 ? icon : { ...icon, file_id: otherId } }),
    );

    await save.click();
    await expect(dialog.getByRole('status')).toContainText('请重新选择');
    await picker.setInputFiles({ ...png, buffer: Buffer.from(png['buffer']) });
    await save.click();
    await expect(dialog).toBeHidden();
    expect(uploads).toHaveLength(2);
    expect(writes.map((body) => body['icon_file_id'])).toEqual([icon['file_id'], otherId]);
});

for (const failure of ['版本冲突', '连接中断', '网关超时', '固定版本漂移', '定义版本未变', '编号错位']) {
    test('编辑遇到' + failure + '时保留草稿，关闭后只重读列表', async ({ page }) => {
        const { dialog, name, picker, save, uploads, writes, reads } = await openEditor(page, false, (route) => {
            if (failure === '连接中断') return route.abort('failed');
            if (failure === '版本冲突') return route.fulfill({ status: 409, json: { detail: '版本冲突' } });
            if (failure === '网关超时') return route.fulfill({ status: 504, body: 'gateway timeout' });
            const changed = {
                ...prior,
                name: created['name'],
                badge_id: failure === '编号错位' ? 'badge_other' : prior['badge_id'],
                version: failure === '定义版本未变' ? 4 : 5,
                icon_content_version: failure === '固定版本漂移' ? 7 : 2,
            };

            return route.fulfill({ json: changed });
        });

        await save.click();
        await expect(dialog.getByRole('status')).toContainText(failure === '版本冲突' ? failure : '徽章保存结果');
        await expect(name).toHaveValue(created['name']);
        await name.fill('修正后仍需核对');
        await expect(save).toBeDisabled();
        await expect(picker).toBeDisabled();
        expect(reads).toHaveLength(1);
        await dialog.getByRole('button', { name: '取消', exact: true }).click();
        await expect.poll(() => reads.length).toBe(2);
        expect(writes).toHaveLength(1);
        expect(uploads).toHaveLength(0);
    });
}

test('徽章选图按 5 MiB 限制，空文件和超限不提交，临界值可保存', async ({ page }) => {
    test.setTimeout(60000);
    const limit = 5 * 1024 * 1024;
    const { dialog, picker, save, uploads, writes } = await openEditor(page, true, undefined, (route) =>
        route.fulfill({ status: 201, json: { ...icon, size_bytes: limit } }),
    );
    const sizedPng = (size: number) => ({ ...png, buffer: Buffer.concat([png['buffer']], size) });

    for (const file of [sizedPng(0), { ...png, mimeType: 'text/plain' }, sizedPng(limit + 1)]) {
        await picker.setInputFiles(file);
        await expect(dialog.getByRole('alert')).toContainText('5 MiB');
        await expect(save).toBeDisabled();
        await expect(picker).toHaveValue('');
    }

    await picker.setInputFiles(sizedPng(limit - 1));
    await expect(save).toBeEnabled();
    expect(uploads).toHaveLength(0);
    expect(writes).toHaveLength(0);
    await picker.setInputFiles(sizedPng(limit));
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog).toBeHidden();
    expect(uploads).toHaveLength(1);
    expect(writes).toHaveLength(1);
});

for (const failure of ['中断', '媒体类型错误', '大小不符']) {
    test('图标上传' + failure + '后重选恢复，只提交一次定义', async ({ page }) => {
        const { dialog, picker, save, uploads, writes } = await openEditor(page, true, undefined, (route, attempt) => {
            if (attempt > 1) return route.fulfill({ status: 201, json: icon });
            if (failure === '中断') return route.abort('failed');
            const change = failure === '媒体类型错误' ? { media_type: 'image/jpeg' } : { size_bytes: 1 };

            return route.fulfill({ status: 201, json: { ...icon, ...change } });
        });

        await save.click();
        await expect(dialog.getByRole('status')).toContainText('图标上传结果');
        await expect(save).toBeDisabled();
        expect(writes).toHaveLength(0);
        await picker.setInputFiles(png);
        await save.click();
        await expect(dialog).toBeHidden();
        expect(uploads).toHaveLength(2);
        expect(writes).toHaveLength(1);
    });
}
