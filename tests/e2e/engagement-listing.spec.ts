// 在浏览器中验证资料列表的翻页、重新读取与请求顺序。
import { expect, test, type Page } from './isolatedTest';

const rootFolders = Array.from({ length: 101 }, (_, index) => ({
    folder_id: 'folder-' + index,
    parent_id: null,
    name: '根目录 ' + index,
    version: 1,
    kind: 'custom',
}));

function paginate<T>(rows: T[], url: URL) {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const end = offset + Number(url.searchParams.get('limit') ?? 20);

    return { items: rows.slice(offset, end), next_offset: end < rows.length ? end : null };
}

test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'admin',
                name: '资料管理员',
                role: 'super_admin',
                write_capabilities: { business_admin: true, library_file_write: true },
            },
        }),
    );
    await page.route('**/api/auth/library/folders?*', (route) => {
        const url = new URL(route.request().url());
        const rows = url.searchParams.has('parent_id') ? [] : rootFolders;

        return route.fulfill({ json: paginate(rows, url) });
    });
    await page.route('**/api/auth/library/files?*', (route) =>
        route.fulfill({ json: { items: [], next_offset: null } }),
    );
});

test('母菜单保留全部根目录，独立于表格分页和当前子目录', async ({ page }) => {
    await page.goto('/documents');
    const menu = page.getByRole('navigation', { name: '资料目录', exact: true });
    const first = menu.getByRole('button', { name: '进入母菜单 根目录 0', exact: true });
    const last = menu.getByRole('button', { name: '进入母菜单 根目录 20', exact: true });

    await expect(menu).toBeVisible({ timeout: 15000 });
    await expect(first).toBeVisible();
    await expect(first.getByTitle('目录及子目录文件数')).toHaveText('—');
    await expect(menu.getByRole('button', { name: '进入母菜单 根目录 100', exact: true })).toBeVisible();
    await page.locator('.library-load-status').scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: '根目录 20', exact: true })).toBeVisible();
    await expect(first).toBeVisible();
    await last.click();
    await expect(page.getByRole('heading', { name: '根目录 20', exact: true })).toBeVisible();
    await first.click();
    await expect(page.getByRole('heading', { name: '根目录 0', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '母菜单', exact: true }).click();
    await expect(page.getByRole('heading', { name: '资料云盘', exact: true })).toBeVisible();
});

function makeFile(index: number, title = '文件 ' + index) {
    return { file_id: 'file-' + index, title, updated_at: '2026-01-01', size_bytes: index };
}

test('滚动累积文件，读取失败后可在原批次重试', async ({ page }) => {
    const files = Array.from({ length: 21 }, (_, index) => makeFile(index));
    let failed = false;

    await page.route('**/api/auth/library/folders?*', (route) =>
        route.fulfill({ json: { items: [], next_offset: null } }),
    );
    await page.route('**/api/auth/library/files?*', (route) => {
        const url = new URL(route.request().url());

        if (!failed && url.searchParams.get('offset') === '20') {
            failed = true;
            return route.fulfill({ status: 503, json: { detail: '暂不可用' } });
        }

        return route.fulfill({ json: paginate(files, url) });
    });
    await page.goto('/documents');
    const first = page.getByRole('button', { name: '文件 0', exact: true });
    const end = page.getByText('我也是有底线的', { exact: true });

    await expect(first).toBeVisible();
    await expect(end).toHaveCount(0);
    await page.locator('.library-load-status').scrollIntoViewIfNeeded();
    const retry = page.getByRole('button', { name: '重试读取文件' });

    await expect(retry).toBeVisible();
    await expect(first).toBeVisible();
    await retry.click();
    await expect(page.getByRole('button', { name: '文件 20', exact: true })).toBeVisible();
    await expect(first).toBeVisible();
    await expect(end).toBeVisible();
    await expect(page.getByRole('button', { name: /^(上一页|下一页)(文件|目录)$/ })).toHaveCount(0);
});

test('搜索定位跨页文件，并支持逐层返回和跨层跳转', async ({ page }) => {
    const course = {
        ...rootFolders[0],
        folder_id: '00000000-0000-4000-8000-000000000001',
        archived_at: null,
        name: '课程资料',
    };
    const route = {
        ...course,
        folder_id: '00000000-0000-4000-8000-000000000002',
        parent_id: course.folder_id,
        name: '学习路线',
    };
    const stage = {
        ...route,
        folder_id: '00000000-0000-4000-8000-000000000003',
        parent_id: route.folder_id,
        name: '初阶课程',
    };
    const path = [course, route, stage];
    const files = Array.from({ length: 21 }, (_, index) => ({ ...makeFile(index), folder_id: stage.folder_id }));
    const target = { ...files[20], title: '跨页目标' };
    const withCounts = (folder: (typeof path)[number]) => ({
        ...folder,
        child_folder_count: folder === stage ? 0 : 1,
        file_count: folder === stage ? files.length : 0,
    });
    const errors: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/auth/library/folders?*', async (request) => {
        const parent = new URL(request.request().url()).searchParams.get('parent_id');
        const children = path.filter((item) => item['parent_id'] === parent).map(withCounts);

        await request.fulfill({ json: { items: children, next_offset: null } });
    });
    for (const [index, folder] of path.entries()) {
        await page.route('**/api/auth/library/folders/' + folder.folder_id + '/path', (request) => {
            expect(request.request().method()).toBe('GET');
            return request.fulfill({ json: [...path.slice(0, index), withCounts(folder)] });
        });
    }
    await page.route('**/api/auth/library/files/file-20', (request) => request.fulfill({ json: target }));
    await page.route('**/api/auth/library/files?*', (request) => {
        const url = new URL(request.request().url());
        const items = url.searchParams.has('q')
            ? [target]
            : url.searchParams.get('folder_id') === stage.folder_id
              ? [...files.slice(0, 20), target]
              : [];

        return request.fulfill({ json: paginate(items, url) });
    });
    await page.goto('/documents');
    const breadcrumbs = page.getByRole('navigation', { name: '当前路径' });
    const search = page.getByLabel('跨目录搜索文件');

    await search.fill('目标');
    await page.getByRole('button', { name: '定位', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(breadcrumbs.locator('[aria-current="location"]')).toHaveText('初阶课程');
    await expect(page.getByRole('button', { name: '跨页目标', exact: true })).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const [parent] = await Promise.all([
        page.waitForResponse('**/api/auth/library/folders/' + route.folder_id + '/path'),
        page.getByRole('button', { name: '返回上一级' }).click(),
    ]);

    expect(parent.status()).toBe(200);
    await expect(breadcrumbs.locator('[aria-current="location"]')).toHaveText('学习路线');
    await page.getByRole('button', { name: '初阶课程', exact: true }).click();
    await breadcrumbs.getByRole('button', { name: '课程资料', exact: true }).click();
    await expect(breadcrumbs.locator('[aria-current="location"]')).toHaveText('课程资料');
    await breadcrumbs.getByRole('button', { name: '资料云盘', exact: true }).click();
    await expect(breadcrumbs.locator('[aria-current="location"]')).toHaveText('资料云盘');
    expect(errors).toEqual([]);
});

test('搜索 A 到 B 再回 A，等待读取新 A 并忽略迟到的 B', async ({ page }) => {
    const slow = Promise.withResolvers<void>();
    const fresh = Promise.withResolvers<void>();
    const finishedSlow = Promise.withResolvers<void>();
    let readsA = 0;

    await page.route('**/api/auth/library/files?*', async (route) => {
        const query = new URL(route.request().url()).searchParams.get('q');

        if (query === 'B') {
            await slow.promise;
            try {
                await route.fulfill({ json: { items: [makeFile(2, '迟到 B')], next_offset: null } });
            } finally {
                finishedSlow.resolve();
            }
        } else if (query === 'A') {
            const isFirst = ++readsA === 1;

            if (!isFirst) await fresh.promise;
            await route.fulfill({ json: { items: [makeFile(1, isFirst ? '旧 A' : '新 A')], next_offset: null } });
        } else {
            await route.fulfill({ json: { items: [], next_offset: null } });
        }
    });
    try {
        await page.goto('/documents');
        const search = page.getByLabel('跨目录搜索文件');

        await search.fill('A');
        await expect(page.getByRole('button', { name: '旧 A', exact: true })).toBeVisible();
        const sentB = page.waitForRequest((url) => new URL(url.url()).searchParams.get('q') === 'B');

        await search.fill('B');
        await sentB;
        await search.fill('A');
        await expect(page.getByText('正在读取文件…', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: '旧 A', exact: true })).toHaveCount(0);
        fresh.resolve();
        await expect(page.getByRole('button', { name: '新 A', exact: true })).toBeVisible();
        slow.resolve();
        await finishedSlow.promise;
        await expect(page.getByRole('button', { name: '迟到 B', exact: true })).toHaveCount(0);
    } finally {
        fresh.resolve();
        slow.resolve();
    }
});

test('资料详情分别显示课程使用记录和资料库登记', async ({ page }) => {
    const file = { ...handout, title: '隔离课程资料' };
    const usage = {
        course_id: 'test-course',
        course_name: '历史课程名称',
        source: 'published',
        course_version_id: 'version-1',
        course_version_number: 1,
        chapter_id: 'chapter-1',
        chapter_name: '历史章节',
        content_version: 1,
    };
    let courseUsages: (typeof usage)[] | null = [usage];

    await page.route('**/api/auth/library/files?*', (route) =>
        route.fulfill({ json: { items: [file], next_offset: null } }),
    );
    await page.route('**/api/auth/library/files/' + file['file_id'], (route) =>
        route.fulfill({
            json: {
                ...file,
                references: [{ kind: 'course', target_id: '登记对象' }],
                course_usages: courseUsages,
            },
        }),
    );
    await page.goto('/documents');
    await page.getByRole('button', { name: '详情', exact: true }).click();
    const summary = page.getByRole('dialog', { name: '资料详情', exact: true });
    await expect(summary).toContainText('demo.txt');
    await expect(summary.getByRole('textbox')).toHaveCount(0);
    await expect(summary.getByRole('button', { name: '下载文件' })).toBeVisible();
    await summary.getByRole('button', { name: '编辑资料' }).click();
    const details = page.getByRole('dialog', { name: '编辑资料', exact: true });
    await details.getByText('高级操作', { exact: true }).click();
    const refresh = details.getByRole('button', { name: '重新读取详情' });

    await expect(details.getByText('历史课程名称 · 发布版本 1 · 历史章节 · 内容 v1')).toBeVisible();
    await expect(details.getByText('课程 · 登记对象')).toBeVisible();
    courseUsages = [];
    await refresh.click();
    await expect(details.getByText('暂无课程资料使用记录。')).toBeVisible();
    courseUsages = null;
    await refresh.click();
    await expect(details.getByText('课程资料使用记录暂不可用。')).toBeVisible();
});

test('路线归档资料支持重试、分页和下载固定版本', async ({ page }, info) => {
    let fail = true;
    await page.route('**/api/auth/library/route-archives?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        expect(route.request().method()).toBe('GET');
        expect(params.get('limit')).toBe('20');
        if (fail) return route.fulfill({ status: 503, json: { detail: '暂不可用' } });
        const first = params.get('offset') === '0';
        return route.fulfill({
            json: {
                items: first
                    ? [
                          {
                              route_id: 'old-route',
                              route_name: '已归档路线',
                              file_id: 'file-1',
                              title: '课程讲义',
                              content_version: 2,
                              filename: 'original.txt',
                          },
                      ]
                    : [],
                next_offset: first ? 20 : null,
                partial: first,
            },
        });
    });
    await page.route('**/api/auth/library/files/file-1/content?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        expect(params.get('content_version')).toBe('2');
        expect(params.get('disposition')).toBe('download');
        return route.fulfill({
            contentType: 'application/octet-stream',
            headers: { 'Content-Disposition': "attachment; filename*=UTF-8''original.txt" },
            body: 'historical contents',
        });
    });
    await page.goto('/documents');
    const open = page.getByRole('button', { name: '路线归档资料', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog', { name: '路线归档资料' });
    await expect(dialog.getByRole('alert')).toContainText('读取失败');
    fail = false;
    await dialog.getByRole('button', { name: '重试' }).click();
    const row = dialog.getByRole('row', { name: /已归档路线.*课程讲义/ });
    await expect(row).toContainText('v2');
    await expect(dialog.getByText(/部分归档路线/)).toBeVisible();
    await dialog.screenshot({ path: info.outputPath('figure-3-35-route-archive.png'), animations: 'disabled' });
    const download = page.waitForEvent('download');
    await row.getByRole('button', { name: '下载此版本' }).click();
    expect((await download).suggestedFilename()).toBe('original.txt');
    await dialog.getByRole('button', { name: '下一页' }).click();
    await expect(dialog.getByText('当前页暂无路线归档资料。')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await open.click();
    await expect(row).toBeVisible();
});

const handout = {
    file_id: 'c0a80101-0000-4000-8000-000000000001',
    folder_id: null,
    title: '课程讲义',
    filename: 'demo.txt',
    purpose: 'general',
    description: null,
    category: null,
    media_type: 'application/octet-stream',
    size_bytes: 14,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    version: 7,
    content_version: 2,
    references: [],
    course_usages: [],
};
const filePath = '**/api/auth/library/files';
const otherFile = 'c0a80101-0000-4000-8000-000000000002';
const newFile = { ...handout, file_id: otherFile, version: 1, content_version: 1 };
const selected = {
    course_id: 'course-a',
    name: '路线内课程',
    description: null,
    status: 'draft',
    updated_at: '2026-01-01T00:00:00Z',
    chapter_count: 0,
};

// #16 和 #58a 必须返回同一课程及其固定版本附件，元数据版本不能替代内容版本。
function makeDraft(revision: string, version?: number) {
    const material = {
        name: handout['title'],
        oss_key: null,
        url: null,
        library_file_id: newFile['file_id'],
        library_content_version: version,
    };

    return {
        ...selected,
        draft_revision: revision.repeat(64),
        level: null,
        periods: [],
        chapters: [],
        material_notes: null,
        materials: version ? [material] : [],
    };
}

test('路线筛选课程，绑定冲突后复用已上传内容版本', async ({ page }, info) => {
    const file = newFile;
    let uploads = 0;
    let writes = 0;
    await page.route('**/api/auth/learning/routes?*', (route) =>
        route.fulfill({
            json: { items: [{ route_id: 'r1', name: '示例路线', status: 'draft' }], next_offset: null },
        }),
    );
    await page.route('**/api/auth/learning/routes/r1', (route) =>
        route.fulfill({
            json: { stages: [{ courses: [selected] }, { courses: [selected] }] },
        }),
    );
    await page.route('**/api/auth/learning/courses?*', (route) =>
        route.fulfill({
            json: { items: [selected, { course_id: 'course-b', name: '其他课程' }], next_offset: null },
        }),
    );
    await page.route('**/api/auth/library/files', (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postData()).not.toContain('course-a');
        uploads++;
        return route.fulfill({ status: 201, json: file });
    });
    await page.route('**/api/auth/library/files/' + file['file_id'], (route) =>
        route.fulfill({
            json: {
                ...file,
                references: [],
                course_usages: [],
            },
        }),
    );
    await page.route('**/api/auth/learning/courses/course-a', (route) =>
        route.fulfill({
            json: makeDraft(writes ? 'b' : 'a'),
        }),
    );
    await page.route('**/api/auth/learning/courses/course-a/draft/materials', (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({
            expected_revision: (writes ? 'b' : 'a').repeat(64),
            name: '课程讲义',
            library_file_id: file['file_id'],
            library_content_version: 1,
        });
        if (++writes === 1) return route.fulfill({ status: 409, json: { detail: '课程草稿已更新' } });
        return route.fulfill({ json: makeDraft('c', 1) });
    });
    await page.goto('/documents');
    await page.getByRole('button', { name: '上传到目录' }).click();
    const modal = page.getByRole('dialog', { name: '新建资料' });
    await modal.getByLabel(/本机文件/).setInputFiles({
        name: 'demo.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('course handout'),
    });
    await modal.getByPlaceholder('选择文件后自动填写，可重命名').fill(file['title']);
    await modal.getByRole('button', { name: '选择课程草稿（选填）' }).click();
    await modal.getByRole('combobox', { name: '学习路线筛选' }).selectOption('r1');
    const courses = modal.getByRole('combobox', { name: '关联课程草稿' });
    await expect(courses.locator('option')).toHaveText(['仅上传到资料库', '路线内课程']);
    await courses.selectOption('course-a');
    await modal.screenshot({ path: info.outputPath('figure-3-36-course-binding.png'), animations: 'disabled' });
    await modal.getByRole('button', { name: '保存资料' }).click();
    const result = page.getByRole('region', { name: '课程草稿绑定结果' });
    await expect(result.getByRole('alert')).toContainText('资料已上传，课程绑定未确认');
    await result.getByRole('button', { name: '重试绑定' }).click();
    await expect(page.getByText('上传成功，已绑定到课程草稿。')).toBeVisible();
    expect(uploads).toBe(1);
    expect(writes).toBe(2);
});

// 用同一入口核对筛选、文件上传、草稿追加三步的真实请求边界。
async function startUpload(page: Page) {
    const routes = [
        { route_id: 'r1', name: '第一路线', status: 'draft' },
        { route_id: 'r2', name: '第二路线', status: 'draft' },
    ];
    await page.route('**/api/auth/learning/routes?*', (route) =>
        route.fulfill({ json: { items: routes, next_offset: null } }),
    );
    await page.route('**/api/auth/learning/courses?*', (route) =>
        route.fulfill({ json: { items: [selected], next_offset: null } }),
    );
    await page.goto('/documents');
    const open = page.getByRole('button', { name: '上传到目录' });
    await expect(open).toBeVisible({ timeout: 15_000 });
    await open.click();
    const modal = page.getByRole('dialog', { name: '新建资料' });
    await modal.getByLabel(/本机文件/).setInputFiles({
        name: handout['filename'],
        mimeType: 'text/plain',
        buffer: Buffer.from('course handout'),
    });
    await modal.getByPlaceholder('选择文件后自动填写，可重命名').fill(handout['title']);
    await modal.getByRole('button', { name: '选择课程草稿（选填）' }).click();
    const courses = modal.getByRole('combobox', { name: '关联课程草稿' });
    await courses.selectOption('course-a');

    return { modal, courses, save: modal.getByRole('button', { name: '保存资料' }) };
}

test('资料切回原路线时清除选中值，取消途中路线和收起后的读取', async ({ page }) => {
    const pending = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const another = { ...selected, course_id: 'course-b', name: '新课程' };
    let reads = 0;
    const writes: string[] = [];
    page.on('request', (request) => {
        if (request.method() !== 'GET') writes.push(request.url());
    });
    await page.route('**/api/auth/learning/routes/r1', async (route) => {
        if (++reads === 2) await second.promise;
        const courses = [reads === 1 ? selected : another];

        return route.fulfill({ json: { stages: [{ courses }] } });
    });
    const otherRoute = '**/api/auth/learning/routes/r2';
    await page.route(otherRoute, async (route) => {
        await pending.promise;
        return route.fulfill({ json: { stages: [{ courses: [selected] }] } });
    });
    try {
        const { modal, courses } = await startUpload(page);
        const routes = modal.getByRole('combobox', { name: '学习路线筛选' });
        await routes.selectOption('r1');
        await expect(courses).toHaveValue('');
        await courses.selectOption('course-a');
        const loading = page.waitForRequest(otherRoute);
        await routes.selectOption('r2');
        const previous = await loading;
        await expect(courses).toBeDisabled();
        await routes.selectOption('r1');
        await expect.poll(() => previous.failure()?.errorText).toContain('ERR_ABORTED');
        await expect(courses).toBeDisabled();
        await expect(courses.locator('option')).toHaveText(['课程暂不可选']);
        second.resolve();
        await expect(courses.locator('option')).toHaveText(['仅上传到资料库', '新课程']);
        await expect(courses).toHaveValue('');
        const closing = page.waitForRequest(otherRoute);
        await routes.selectOption('r2');
        const last = await closing;
        await modal.getByRole('button', { name: '收起课程关联' }).click();
        await expect.poll(() => last.failure()?.errorText).toContain('ERR_ABORTED');
        await expect(courses).toHaveCount(0);
        expect(writes).toEqual([]);
    } finally {
        pending.resolve();
        second.resolve();
    }
});

for (const scenario of ['中断已提交', '空回执', '错误课程', '错误内容版本', '非约定成功码', '服务异常且回读失败']) {
    test('课程绑定核实回执并避免重复上传 · ' + scenario, async ({ page }) => {
        let uploads = 0;
        let reads = 0;
        let writes = 0;
        let hasBinding = false;
        const path = '**/api/auth/learning/courses/course-a';
        await page.route('**/api/auth/library/files', (route) => {
            expect(route.request().method()).toBe('POST');
            expect(route.request().postData()).not.toContain('course-a');
            uploads++;
            return route.fulfill({ status: 201, json: newFile });
        });
        await page.route(filePath + '/' + newFile['file_id'], (route) => route.fulfill({ json: newFile }));
        await page.route(path, (route) => {
            expect(route.request().method()).toBe('GET');
            if (++reads === 2 && scenario === '服务异常且回读失败') {
                return route.fulfill({ status: 503, json: { detail: '暂时无法读取' } });
            }
            return route.fulfill({ json: makeDraft(reads === 1 ? 'a' : 'b', hasBinding ? 1 : 2) });
        });
        await page.route(path + '/draft/materials', (route) => {
            expect(route.request().method()).toBe('POST');
            expect(route.request().postDataJSON()).toEqual({
                expected_revision: 'a'.repeat(64),
                name: handout['title'],
                library_file_id: newFile['file_id'],
                library_content_version: 1,
            });
            writes++;
            if (scenario === '中断已提交') {
                hasBinding = true;
                return route.abort('connectionreset');
            }
            if (scenario === '空回执') return route.fulfill({ json: {} });
            if (scenario === '错误课程') {
                return route.fulfill({ json: { ...makeDraft('b', 1), course_id: 'course-b' } });
            }
            if (scenario === '错误内容版本') return route.fulfill({ json: makeDraft('b', 2) });
            if (scenario === '非约定成功码') return route.fulfill({ status: 201, json: makeDraft('b', 1) });
            return route.fulfill({ status: 503, json: { detail: '暂时不可用' } });
        });
        const { save } = await startUpload(page);
        await save.dblclick();
        const result = page.getByRole('region', { name: '课程草稿绑定结果' });
        const success = page.getByText('上传成功，已绑定到课程草稿。', { exact: true });
        if (scenario !== '中断已提交') {
            await expect(result.getByRole('alert')).toContainText('资料已上传，课程绑定未确认');
            await expect(success).toHaveCount(0);
            expect(reads).toBe(2);
            expect(writes).toBe(1);
            // 模拟附件稍后可见，手动核对只读草稿，不能再追加同版附件。
            hasBinding = true;
            await result.getByRole('button', { name: '重试绑定' }).click();
        }
        await expect(success).toBeAttached();
        await expect(result).toHaveCount(0);
        expect({ uploads, writes, reads }).toEqual({ uploads: 1, writes: 1, reads: scenario === '中断已提交' ? 2 : 3 });
    });
}

// 同名文件早已存在，列表刷新后不能据此认定新文件上传成功。
for (const scenario of ['中断', '服务异常', '缺少标识', '错误版本', '错误目录', '错误大小', '非约定成功码']) {
    test('资料新建未确认时保留草稿并停止绑定 · ' + scenario, async ({ page }) => {
        let uploads = 0;
        let lists = 0;
        const unexpected: string[] = [];

        await page.route(filePath + '?*', (route) => {
            lists++;
            return route.fulfill({ json: { items: [handout], next_offset: null } });
        });
        await page.route(filePath, (route) => {
            expect(route.request().method()).toBe('POST');
            expect(route.request().postData()).not.toContain('replace_file_id');
            uploads++;
            if (scenario === '中断') return route.abort('failed');
            if (scenario === '服务异常') return route.fulfill({ status: 503, json: { detail: '服务暂不可用' } });
            const json = { ...newFile, folder_id: null as string | null };

            if (scenario === '缺少标识') json['file_id'] = '';
            if (scenario === '错误版本') json['content_version'] = 0;
            if (scenario === '错误目录') json['folder_id'] = otherFile;
            if (scenario === '错误大小') json['size_bytes']++;
            return route.fulfill({ status: scenario === '非约定成功码' ? 200 : 201, json });
        });
        const { modal, courses, save } = await startUpload(page);
        const before = lists;

        page.on('request', (request) => {
            const path = new URL(request.url()).pathname;

            if (/\/(learning\/courses|library\/files)\//.test(path)) unexpected.push(request.method() + ' ' + path);
        });
        await save.dblclick();
        await expect(modal.getByRole('status')).toContainText('上传结果未确认');
        await expect(save).toBeDisabled();
        await expect(modal.getByLabel(/本机文件/)).toHaveValue(/demo\.txt$/);
        await expect(modal.getByPlaceholder('选择文件后自动填写，可重命名')).toHaveValue(handout['title']);
        await expect(courses).toHaveValue('course-a');
        await expect.poll(() => lists).toBe(before + 1);
        expect({ uploads, unexpected }).toEqual({ uploads: 1, unexpected: [] });
    });
}

test('资料新建明确拒绝后允许修正再次保存，回读失败仍保留成功结果', async ({ page }) => {
    let uploads = 0;
    let reads = 0;

    await page.route(filePath, (route) => {
        if (++uploads === 1) return route.fulfill({ status: 422, json: { detail: '标题无效' } });
        expect(route.request().postData()).toContain('修正标题');
        return route.fulfill({ status: 201, json: { ...newFile, title: '修正标题' } });
    });
    await page.route(filePath + '/' + otherFile, (route) => {
        reads++;
        return route.fulfill({ status: 503, json: { detail: '读取不可用' } });
    });
    const { modal, save, courses } = await startUpload(page);

    await courses.selectOption('');
    await save.click();
    await expect(modal.getByRole('status')).toContainText('422');
    await expect(save).toBeEnabled();
    await modal.getByPlaceholder('选择文件后自动填写，可重命名').fill('修正标题');
    await save.dblclick();
    await expect(modal).toBeHidden();
    await expect(page.getByText(/上传成功，详情读取失败/)).toBeVisible();
    expect({ uploads, reads }).toEqual({ uploads: 2, reads: 1 });
});

// 元数据和正文有各自的版本序列，替换时只传元数据预期版本。
const changedFile = { ...handout, version: 8, content_version: 3, filename: '新版讲义.txt', size_bytes: 6 };
const scenarios = [
    '成功',
    '中断',
    '错误标识',
    '版本未变',
    '元数据未变',
    '冲突',
    '明确拒绝',
    '未确认且回读失败',
    '成功但回读失败',
    '成功但回读旧版本',
    '成功但回读其他文件',
];

for (const scenario of scenarios) {
    test('资料替换核实版本且不重复写入 · ' + scenario, async ({ page }) => {
        let reads = 0;
        let writes = 0;

        await page.route(filePath + '?*', (route) => route.fulfill({ json: { items: [handout], next_offset: null } }));
        await page.route(filePath + '/' + handout['file_id'], (route) => {
            expect(route.request().method()).toBe('GET');
            if (++reads === 1) return route.fulfill({ json: handout });
            if (reads === 2 && scenario.endsWith('回读失败')) return route.abort('failed');
            if (scenario === '成功但回读旧版本') return route.fulfill({ json: handout });
            if (scenario === '成功但回读其他文件') {
                return route.fulfill({ json: { ...changedFile, file_id: otherFile, version: 9 } });
            }

            return route.fulfill({ json: changedFile });
        });
        await page.route(filePath, (route) => {
            const request = route.request();
            const data = request.postData();

            writes++;
            expect(request.method()).toBe('POST');
            expect(data).toContain('name="replace_file_id"\r\n\r\n' + handout['file_id']);
            expect(data).toContain('name="expected_version"\r\n\r\n7');
            expect(data).toContain('name="purpose"\r\n\r\ngeneral');
            expect(data).not.toMatch(/name="(title|description|folder_id)"/);
            if (scenario === '中断') return route.abort('failed');
            if (scenario === '冲突') return route.fulfill({ status: 409, json: { detail: '版本变化' } });
            if (scenario === '明确拒绝') return route.fulfill({ status: 415, json: { detail: '格式不支持' } });
            if (scenario === '未确认且回读失败') return route.fulfill({ status: 503, json: { detail: '稍后核对' } });
            const json = { ...changedFile };

            if (scenario === '错误标识') json['file_id'] = otherFile;
            if (scenario === '版本未变') json['content_version'] = 2;
            if (scenario === '元数据未变') json['version'] = 7;
            return route.fulfill({ status: 201, json });
        });
        await page.goto('/documents');
        await page.getByRole('button', { name: handout['title'], exact: true }).click();
        await page.getByRole('button', { name: '编辑资料' }).click();
        const dialog = page.getByRole('dialog', { name: '编辑资料' });
        const title = dialog.getByLabel('文件标题');
        const input = dialog.getByLabel('替换内容');
        const submit = dialog.getByRole('button', { name: '确认替换' });
        const alert = dialog.getByRole('alert');

        await title.fill('尚未保存的标题');
        await dialog.getByText('高级操作', { exact: true }).click();
        await input.setInputFiles({
            name: changedFile['filename'],
            mimeType: 'text/plain',
            buffer: Buffer.from('second'),
        });
        await submit.dblclick();
        if (scenario === '明确拒绝') {
            await expect(alert).toContainText('415');
            await expect(input).toHaveValue(/新版讲义\.txt$/);
            await expect(submit).toBeEnabled();
            expect({ reads, writes }).toEqual({ reads: 1, writes: 1 });
        } else {
            if (scenario === '成功') {
                await expect(dialog.getByRole('status')).toContainText('文件内容已替换');
            } else if (scenario.startsWith('成功但')) {
                await expect(alert).toContainText('文件内容已替换，详情读取失败');
            } else {
                await expect(alert).toContainText(scenario === '冲突' ? '409' : '替换结果未确认');
                await expect(dialog.getByText(/文件内容已替换/)).toHaveCount(0);
            }

            await expect(submit).toBeDisabled();
            expect({ reads, writes }).toEqual({ reads: 2, writes: 1 });
            if (scenario === '未确认且回读失败') {
                await expect(alert).toContainText('详情读取失败');
                await expect(dialog.getByText('元数据 v7 · 内容 v2')).toBeVisible();
                await dialog.getByRole('button', { name: '重新读取详情' }).click();
                await expect(dialog.getByText('资料已重新读取')).toBeVisible();
                expect({ reads, writes }).toEqual({ reads: 3, writes: 1 });
            }

            await expect(dialog.getByText('元数据 v8 · 内容 v3')).toBeVisible();
            await expect(input).toHaveValue('');
        }

        await expect(title).toHaveValue('尚未保存的标题');
        if (scenario === '成功但回读失败') {
            const patches: unknown[] = [];
            const saved = { ...changedFile, title: '尚未保存的标题', version: 9 };

            await page.route(filePath + '/' + handout['file_id'], (route) => {
                const request = route.request();

                if (request.method() === 'PATCH') patches.push(request.postDataJSON());
                else expect(request.method()).toBe('GET');
                return route.fulfill({ json: saved });
            });
            await dialog.getByRole('button', { name: '保存文件资料' }).click();
            await expect(dialog.getByText('资料信息已保存')).toBeVisible();
            expect(patches).toEqual([{ expected_version: 8, title: saved['title'] }]);
            expect(writes).toBe(1);
        }
    });
}
