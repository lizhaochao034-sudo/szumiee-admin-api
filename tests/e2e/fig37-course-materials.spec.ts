// 用独占 PostgreSQL 和真实管理 API 回归课程资源的草稿和发布流程。
import { test, expect, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const serverScript = `import json,os,socket,sys,uuid
sys.path.insert(0,'tests')
from postgres_fixture import run_isolated,migrate_auth,ROOT
from shared_course_create import SCHEMA,password_hasher
from shared_assignment_write import ASSIGNMENTS
import uvicorn

def run(db):
    db.execute(SCHEMA + ASSIGNMENTS)
    db.execute(
        'CREATE TABLE zg.todo(task_id text); CREATE TABLE zg.task_progress(course_id '
        'text,chapter_id text,task_id text);')
    db.execute((ROOT/'migrations/shared/assignment_files.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_course_versions.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_library_folders.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_library.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_course_library_material.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_chapter_description.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_chapter_reference_links.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_chapter_library_material.sql').read_text())
    db.execute("INSERT INTO zg.chapter VALUES ('c','one',1,'示例章节','01')")
    db.execute("INSERT INTO zg.task VALUES ('c','one','same','阅读章节材料','01',1,NULL,35,true,'required')")
    db.execute("INSERT INTO zg.task VALUES ('c','one','changed','旧任务','02',2,NULL,45,true,'required')")
    db.execute("INSERT INTO zg.course_material VALUES ('c',1,'原有文件','manual.pdf',NULL)")
    migrate_auth()
    identifier=str(uuid.uuid4())
    db.execute(
        'INSERT INTO admin_auth.admin_account '
        '(admin_account_id,name,account,password_hash,role) VALUES '
        '(%s,%s,%s,%s,%s)',(identifier,'课程管理员','course-test',password_hasher.hash('test-only-password'),'super_admin'))
    db.execute("INSERT INTO zg.admin_library_folder (folder_id,parent_id,kind,name) VALUES "
               "('32323232-3232-4232-8232-323232323232',NULL,'general','课程资料'),"
               "('33333333-3333-4333-8333-333333333333','32323232-3232-4232-8232-323232323232',"
               "'general','讲义目录')")
    db.execute("INSERT INTO zg.admin_library_file (file_id,folder_id,owner_id,title,purpose) "
               "VALUES ('31313131-3131-4131-8131-313131313131','33333333-3333-4333-8333-333333333333',"
               "'fixture','隔离课程讲义','general'); "
               "INSERT INTO zg.admin_library_file_version "
               "(file_id,content_version,filename,media_type,size_bytes,content,actor_id) "
               "VALUES ('31313131-3131-4131-8131-313131313131',1,'lesson.txt','application/octet-stream',3,"
               "decode('616263','hex'),'fixture')")
    os.environ.update(LEARNING_COURSE_CREATOR_MAP=json.dumps({identifier:'mapped'}),
        ADMIN_LIBRARY_WRITE_ENABLED='true', ADMIN_LIBRARY_WRITE_DATABASE_URL=os.environ['DATABASE_URL'],
        LEARNING_ASSIGNMENT_WRITE_ENABLED='true',LEARNING_DATABASE_URL=os.environ['DATABASE_URL'],
        LEARNING_COURSE_VERSION_WRITE_ENABLED='true',
        LEARNING_COURSE_VERSION_WRITE_DATABASE_URL=os.environ['DATABASE_URL'])
    from app.main import app
    sock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen(128)
    print('FIG37_PORT='+str(sock.getsockname()[1]),flush=True)
    uvicorn.Server(uvicorn.Config(app,log_level='error')).run(sockets=[sock])
run_isolated(run)`;
let backend: ChildProcess;
let base: string;

// 后端只能来自本用例即时创建的 loopback 进程，避免写入外部服务。
test.beforeEach(async () => {
    const cwd = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    backend = spawn(resolve(cwd, '.venv/bin/python'), ['-u', '-c', serverScript], { cwd, stdio: 'pipe' });
    const lines = createInterface({ input: backend.stdout! });
    let diagnostic = '';
    backend.stderr!.on('data', (part) => {
        diagnostic += part.toString();
    });
    base = await new Promise<string>((done, fail) => {
        lines.on('line', (value) => {
            if (/^FIG37_PORT=\d+$/.test(value)) done('http://127.0.0.1:' + value.split('=')[1]);
        });
        backend.once('error', fail);
        backend.once('exit', (code) => fail(new Error('隔离 API 退出 ' + code + ': ' + diagnostic)));
    });
});

test.afterEach(async () => {
    if (backend?.pid && backend.exitCode === null && backend.signalCode === null) {
        const closed = once(backend, 'close');
        backend.kill('SIGTERM');
        await closed;
    }
});

function fetchIsolatedApi(route: Route) {
    const target = new URL(route.request().url());

    return route.fetch({
        url: base + target.pathname + target.search,
        headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5173' },
        maxRedirects: 0,
    });
}

test.beforeEach(async ({ context }) => {
    await context.route('**/api/auth/**', async (route) => {
        await route.fulfill({ response: await fetchIsolatedApi(route) });
    });
});

async function loginCourseAdmin(page: Page) {
    await page.goto('/login');
    const login = await page.evaluate(
        async () =>
            (
                await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ account: 'course-test', password: 'test-only-password' }),
                })
            ).status,
    );

    expect(login).toBe(200);
}

test('图 3-38 个人设置保存头像和联系方式，刷新后回读', async ({ page }, info) => {
    await loginCourseAdmin(page);
    await page.goto('/settings');
    const name = page.getByRole('textbox', { name: /姓名/ });
    const contact = page.getByPlaceholder('手机、邮箱或其他联系信息（选填）');
    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR7sAAAAASUVORK5CYII=',
        'base64',
    );

    await expect(name).toHaveValue('课程管理员');
    await name.fill('隔离设置管理员');
    await contact.fill('profile@example.test');
    await page.getByLabel('头像图片').setInputFiles({ name: 'profile.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByAltText('待保存头像')).toBeVisible();
    const saved = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/auth/me' && response.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: '保存资料' }).click();
    const patch = await saved;

    expect(patch.status()).toBe(200);
    const profile = await patch.json();
    expect(profile).toMatchObject({ name: '隔离设置管理员', contact: 'profile@example.test' });
    expect(profile.avatar_file_id).toMatch(/^[a-f0-9-]{36}$/);
    await expect(page.getByText('资料已保存')).toBeVisible();
    const avatarPath = '/api/auth/library/files/' + profile.avatar_file_id + '/content';
    const image = page.waitForResponse((response) => new URL(response.url()).pathname === avatarPath);
    await page.reload();
    const avatar = await image;
    expect(avatar.status()).toBe(200);
    expect(await avatar.body()).toEqual(png);
    await expect(name).toHaveValue('隔离设置管理员');
    await expect(contact).toHaveValue('profile@example.test');
    await expect(page.getByText('资料已保存')).toBeVisible();
    await page.screenshot({ path: info.outputPath('figure-3-38-live.png'), animations: 'disabled' });
});

test('图 3-36 从资料库上传并回读正式课程草稿附件', async ({ page }, info) => {
    await loginCourseAdmin(page);
    await page.goto('/documents');
    await page.getByRole('button', { name: '上传到目录' }).click();
    const dialog = page.getByRole('dialog', { name: '新建资料' });
    await dialog.getByLabel(/本机文件/).setInputFiles({
        name: 'library-course-binding.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('isolated handout'),
    });
    await dialog.getByRole('button', { name: '选择课程草稿（选填）' }).click();
    await dialog.getByRole('combobox', { name: '关联课程草稿' }).selectOption('c');
    await dialog.getByRole('button', { name: '保存资料' }).click();
    await expect(page.getByText('上传成功，已绑定到课程草稿。')).toBeVisible();

    await page.reload();
    const row = page.getByRole('row').filter({ hasText: 'library-course-binding' });
    await row.getByRole('button', { name: '详情', exact: true }).click();
    await page.getByRole('dialog', { name: '资料详情' }).getByRole('button', { name: '编辑资料' }).click();
    const detail = page.getByRole('dialog', { name: '编辑资料' });
    await page.getByText('高级操作', { exact: true }).click();

    await expect(detail.getByText(/草稿 · 课程附件 · 内容 v1/)).toBeVisible();
    await expect(detail.getByText('暂无可见引用')).toBeVisible();
    await detail.getByRole('heading', { name: '课程资料使用记录' }).evaluate((heading) => {
        heading.scrollIntoView({ block: 'center' });
    });
    await page.screenshot({ path: info.outputPath('figure-3-36-binding-readback.png'), animations: 'disabled' });

    await page.goto('/learning/routes?view=courses&course=c');
    await page.getByRole('button', { name: '编辑课程', exact: true }).click();
    await page.getByText('课程资源设置', { exact: true }).click();
    await expect(page.getByRole('link', { name: /library-course-binding/ })).toHaveAttribute(
        'href',
        /content_version=1$/,
    );
    await expect(page.getByText('原有文件 · 暂无可打开的链接')).toBeVisible();
});

test('图 3-7 正式链接保存、刷新、发布与历史快照', async ({ page }) => {
    test.setTimeout(90000);
    await loginCourseAdmin(page);
    await page.goto('/learning/routes?view=courses&course=c');
    const openEditor = async () => {
        await page.getByRole('button', { name: '编辑课程', exact: true }).click();
        await page.getByText('课程资源设置', { exact: true }).click();
    };
    await openEditor();
    const web = page.getByLabel('网课链接', { exact: true });
    const disk = page.getByLabel('网盘链接', { exact: true });
    const save = page.getByRole('button', { name: '保存草稿', exact: true });
    const publish = page.getByRole('button', { name: '发布当前已保存草稿' });
    const library = page.getByRole('region', { name: '查找资料库文件' });
    await library.getByLabel('资料关键词').fill('隔离课程讲义');
    await library.getByRole('button', { name: '搜索资料' }).click();
    await expect(library).toContainText('内容 v1');
    const bind = library.getByRole('button', { name: '绑定 隔离课程讲义', exact: true });
    await bind.click();
    await expect(bind).toBeDisabled();
    await expect(save).toBeEnabled();
    await expect(publish).toBeDisabled();
    await page.getByRole('button', { name: '解除绑定 隔离课程讲义 v1', exact: true }).click();
    await expect(bind).toBeEnabled();
    await expect(save).toBeDisabled();
    await web.fill('https://example.test/unsaved');
    await library.getByRole('button', { name: '定位 隔离课程讲义' }).click();
    const location = page.getByRole('dialog', { name: '资料位置' });
    await expect(location).toContainText('资料库 / 课程资料 / 讲义目录');
    await page.keyboard.press('Escape');
    await expect(location).toBeHidden();
    await expect(web).toHaveValue('https://example.test/unsaved');
    await bind.click();
    const request = page.waitForRequest((item) => new URL(item.url()).pathname.endsWith('/content'));
    const download = page.waitForEvent('download');
    await library.getByRole('button', { name: '下载 隔离课程讲义' }).click();
    expect(new URL((await request).url()).searchParams.get('content_version')).toBe('1');
    expect((await download).suggestedFilename()).toBe('lesson.txt');
    expect(await readFile((await (await download).path())!, 'utf8')).toBe('abc');
    await library.getByLabel('资料关键词').fill('不存在');
    await library.getByRole('button', { name: '搜索资料' }).click();
    await expect(library).toContainText('没有符合条件的资料');
    await web.fill('ftp://example.test/lesson');
    await expect(web).toHaveAttribute('aria-invalid', 'true');
    await expect(save).toBeDisabled();
    await web.fill('https://user:password@example.test/lesson');
    await expect(save).toBeDisabled();
    const upload = page.getByRole('region', { name: '上传本机 PDF' });
    const choosePdf = upload.getByLabel('本机 PDF', { exact: true });
    const uploadButton = upload.getByRole('button', { name: '上传到资料库' });
    await choosePdf.setInputFiles({ name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('invalid') });
    await uploadButton.click();
    await expect(upload.getByRole('alert')).toContainText('请选择 PDF 文件');
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    await choosePdf.setInputFiles({ name: '课程讲义.pdf', mimeType: 'application/pdf', buffer: pdf });
    await uploadButton.click();
    await expect(upload.getByRole('status')).toContainText('已上传 课程讲义.pdf · 内容 v1');
    await upload.getByRole('button', { name: '绑定此 PDF' }).click();
    await web.fill('https://example.test/lesson');
    await disk.fill('http://example.test/folder');
    const points = page.getByRole('textbox', { name: '第 1 章要点' });
    await points.fill('先配置编译器，再运行示例。');
    const references = page.getByRole('region', { name: '本章参考资料' });
    await references.getByRole('button', { name: '添加参考链接' }).click();
    const addLink = page.getByRole('dialog', { name: '添加参考链接' });
    await addLink.getByLabel('资料名称').fill('编译器手册');
    await addLink.getByLabel('资料简介（选填）').fill('工具链安装步骤');
    await addLink.getByLabel('链接地址').fill('ftp://example.test/manual');
    await addLink.getByRole('button', { name: '确认链接' }).click();
    await expect(addLink.getByRole('alert')).toContainText('HTTP 或 HTTPS');
    await addLink.getByLabel('链接地址').fill('https://example.test/manual');
    await addLink.getByRole('button', { name: '确认链接' }).click();
    await expect(references.getByRole('link', { name: '编译器手册' })).toBeVisible();
    await references.getByRole('button', { name: '修改 编译器手册' }).click();
    const editLink = page.getByRole('dialog', { name: '修改参考链接' });
    await editLink.getByLabel('资料名称').fill('编译器安装手册');
    await editLink.getByRole('button', { name: '确认链接' }).click();
    await expect(publish).toBeDisabled();
    await save.click();
    await expect(page.getByText('课程草稿已保存。')).toBeVisible();
    await expect(publish).toBeEnabled();
    await page.reload();
    await openEditor();
    await expect(web).toHaveValue('https://example.test/lesson');
    await expect(disk).toHaveValue('http://example.test/folder');
    await expect(points).toHaveValue('先配置编译器，再运行示例。');
    await expect(references.getByRole('link', { name: '编译器安装手册' })).toHaveAttribute(
        'href',
        'https://example.test/manual',
    );
    await expect(page.getByRole('link', { name: '隔离课程讲义' })).toHaveAttribute('href', /content_version=1$/);
    await expect(page.getByText('原有文件 · 暂无可打开的链接')).toBeVisible();
    const archive = () =>
        page.evaluate(async () => {
            const path = '/api/auth/library/files/31313131-3131-4131-8131-313131313131?expected_version=1';
            const response = await fetch(path, { method: 'DELETE' });
            return { status: response.status, detail: (await response.json()).detail };
        });
    expect(await archive()).toEqual({ status: 409, detail: '资料仍被课程草稿引用' });
    await publish.click();
    await expect(page.getByText('当前已保存草稿有对应发布版本')).toBeVisible();
    const settings = page.locator('details').filter({ has: page.getByText('课程资源设置', { exact: true }) });
    if (!(await web.isVisible())) await settings.locator('summary').click();
    await web.fill('https://example.test/replacement');
    await disk.fill('');
    await points.fill('');
    await references.getByRole('button', { name: '移除 编译器安装手册' }).click();
    const removeLink = page.getByRole('dialog', { name: '移除本章参考资料' });
    await removeLink.getByRole('button', { name: '确认移除' }).click();
    await expect(references.getByRole('link', { name: '编译器安装手册' })).toHaveCount(0);
    await page.getByRole('button', { name: '解除绑定 隔离课程讲义 v1' }).click();
    await save.click();
    await expect(publish).toBeEnabled();
    expect(await archive()).toEqual({ status: 409, detail: '资料仍被课程发布版本引用' });
    const version = page.getByLabel('查看历史版本');
    await version.selectOption({ index: 1 });
    const snapshot = page.getByLabel('只读历史快照');
    await snapshot.getByText('示例章节', { exact: true }).click();
    await expect(snapshot.getByText('本章要点：先配置编译器，再运行示例。')).toBeVisible();
    await expect(snapshot.getByText('工具链安装步骤')).toBeVisible();
    await expect(snapshot.getByRole('link', { name: '编译器安装手册' })).toHaveAttribute(
        'href',
        'https://example.test/manual',
    );
    await expect(snapshot.getByRole('link', { name: '网课链接' })).toHaveAttribute(
        'href',
        'https://example.test/lesson',
    );
    await expect(snapshot.getByRole('link', { name: '网盘链接' })).toHaveAttribute(
        'href',
        'http://example.test/folder',
    );
    await expect(snapshot.getByRole('link', { name: '隔离课程讲义' })).toHaveAttribute('href', /content_version=1$/);
    const pdfDownload = page.waitForEvent('download');
    await snapshot.getByRole('link', { name: '课程讲义.pdf' }).click();
    const downloadedPdf = await pdfDownload;
    expect(downloadedPdf.suggestedFilename()).toBe('课程讲义.pdf');
    expect(await readFile((await downloadedPdf.path())!)).toEqual(pdf);
    await expect(snapshot.getByText('原有文件 · 暂无可打开的链接')).toBeVisible();
});

test('图 3-5 从资料库选取章节资料并去重', async ({ page }) => {
    // 旧版 API 不返回章节资料字段，迁移后仍验证这条兼容分支。
    await page.route('**/api/auth/learning/courses/c', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await fetchIsolatedApi(route);

        if (!response.ok()) return route.fulfill({ response });
        const draft = await response.json();
        for (const chapter of draft['chapters']) delete chapter['library_materials'];

        await route.fulfill({ status: response.status(), json: draft });
    });
    await loginCourseAdmin(page);
    await page.goto('/learning/routes?view=courses&course=c');
    await page.getByRole('button', { name: '编辑课程', exact: true }).click();
    const references = page.getByRole('region', { name: '本章参考资料' });
    const launch = references.getByRole('button', { name: '从资料库选取' });
    const picker = page.getByRole('dialog', { name: '从资料库选取' });
    const confirm = picker.getByRole('button', { name: '关联所选资料' });
    const file = picker.getByRole('checkbox', { name: /隔离课程讲义/ });
    const linked = references.getByRole('link', { name: 'lesson.txt', exact: true });
    const save = page.getByRole('button', { name: '保存草稿', exact: true });

    await launch.click();
    await expect(confirm).toBeDisabled();
    await picker.getByRole('textbox', { name: '搜索资料' }).fill('找不到的资料');
    await picker.getByRole('button', { name: '搜索资料' }).click();
    await expect(picker.getByText('没有符合条件的资料。')).toBeVisible();
    await picker.getByRole('textbox', { name: '搜索资料' }).fill('隔离课程讲义');
    await picker.getByRole('button', { name: '搜索资料' }).click();
    await file.check();
    await confirm.click();
    await expect(linked).toHaveAttribute('href', /content_version=1$/);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByText('当前服务暂不支持保存章节资料关联。')).toBeVisible();
    await launch.click();
    await expect(file).toBeChecked();
    await expect(file).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await references.getByRole('button', { name: '移除资料 lesson.txt' }).click();
    const removal = page.getByRole('dialog', { name: '移除本章参考资料' });

    await removal.getByRole('button', { name: '确认移除' }).click();
    await expect(linked).toHaveCount(0);
    await expect(save).toBeDisabled();
});

test('图 3-5 章节资料保存、刷新、发布与历史快照', async ({ page }) => {
    test.setTimeout(60000);
    await loginCourseAdmin(page);
    await page.goto('/learning/routes?view=courses&course=c');
    const openEditor = () => page.getByRole('button', { name: '编辑课程', exact: true }).click();
    const editor = page.getByRole('region', { name: '课程草稿编辑' });
    const references = editor.getByRole('region', { name: '本章参考资料' });
    const fileId = '31313131-3131-4131-8131-313131313131';
    const filesPath = '/api/auth/library/files';
    const filePath = filesPath + '/' + fileId;
    const pinnedUrl = filePath + '/content?content_version=1';
    const linked = references.getByRole('link', { name: 'lesson.txt', exact: true });
    const save = editor.getByRole('button', { name: '保存草稿', exact: true });
    const publish = editor.getByRole('button', { name: '发布当前已保存草稿' });

    await openEditor();
    await references.getByRole('button', { name: '从资料库选取' }).click();
    const picker = page.getByRole('dialog', { name: '从资料库选取' });

    await picker.getByRole('checkbox', { name: /隔离课程讲义/ }).check();
    await picker.getByRole('button', { name: '关联所选资料' }).click();
    await expect(linked).toHaveAttribute('href', pinnedUrl);
    await expect(publish).toBeDisabled();
    const saved = page.waitForResponse(
        (response) =>
            response.request().method() === 'PUT' &&
            new URL(response.url()).pathname === '/api/auth/learning/courses/c/draft',
    );

    await save.click();
    const saveResponse = await saved;

    expect(saveResponse.status()).toBe(200);
    expect(saveResponse.request().postDataJSON()['chapters'][0]['library_materials']).toEqual([
        { library_file_id: fileId, library_content_version: 1 },
    ]);
    await expect(editor.getByText('课程草稿已保存。')).toBeVisible();
    await page.reload();
    await openEditor();
    await expect(linked).toHaveAttribute('href', pinnedUrl);
    await expect(save).toBeDisabled();
    const archive = (version: number) =>
        page.evaluate(
            async (path) => {
                const response = await fetch(path, { method: 'DELETE' });

                return { status: response.status, detail: (await response.json()).detail };
            },
            filePath + '?expected_version=' + version,
        );

    expect(await archive(1)).toEqual({ status: 409, detail: '资料仍被课程章节草稿引用' });
    await publish.click();
    await expect(editor.getByText('当前已保存草稿有对应发布版本')).toBeVisible();

    // 替换库中的文件后，已发布版本仍下载关联时的内容版本。
    const replacement = await page.evaluate(
        async ({ filesPath, fileId }) => {
            const form = new FormData();

            form.set('file', new File(['updated'], 'lesson-v2.txt', { type: 'text/plain' }));
            form.set('purpose', 'general');
            form.set('replace_file_id', fileId);
            form.set('expected_version', '1');
            const response = await fetch(filesPath, { method: 'POST', body: form });

            return { status: response.status, body: await response.json() };
        },
        { filesPath, fileId },
    );

    expect(replacement).toMatchObject({ status: 201, body: { content_version: 2 } });
    await references.getByRole('button', { name: '移除资料 lesson.txt' }).click();
    const removal = page.getByRole('dialog', { name: '移除本章参考资料' });

    await removal.getByRole('button', { name: '确认移除' }).click();
    await expect(publish).toBeDisabled();
    await save.click();
    await expect(publish).toBeEnabled();
    await page.reload();
    await openEditor();
    await expect(references.getByText('本章暂无参考资料。')).toBeVisible();
    await expect(linked).toHaveCount(0);
    expect(await archive(2)).toEqual({ status: 409, detail: '资料仍被课程发布版本引用' });

    await editor.getByLabel('查看历史版本').selectOption({ index: 1 });
    const snapshot = editor.getByRole('region', { name: '只读历史快照' });

    await snapshot.getByText('示例章节', { exact: true }).click();
    const frozenFile = snapshot.getByRole('link', { name: 'lesson.txt', exact: true });

    await expect(frozenFile).toHaveAttribute('href', pinnedUrl);
    await expect(snapshot.getByText('内容 v1', { exact: true })).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), frozenFile.click()]);

    expect(download.suggestedFilename()).toBe('lesson.txt');
    expect(await readFile((await download.path())!, 'utf8')).toBe('abc');
});
