// 在独立 PostgreSQL 和真实管理 API 上验收两个后台页面。
import { test, expect } from './isolatedTest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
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
    db.execute("INSERT INTO zg.chapter VALUES ('c','one',1,'示例章节','01')")
    db.execute("INSERT INTO zg.chapter VALUES ('c','tail',2,'将移除的章节','02')")
    db.execute((ROOT/'migrations/shared/admin_chapter_description.sql').read_text())
    db.execute((ROOT/'migrations/shared/admin_chapter_reference_links.sql').read_text())
    db.execute("UPDATE zg.chapter SET description='保留的本章要点' WHERE chapter_id='one'")
    db.execute('UPDATE zg.chapter SET reference_links=%s::jsonb WHERE chapter_id=%s', (
        json.dumps([{'name':'参考','url':'https://example.test/reference'}]),'one'))
    db.execute("INSERT INTO zg.task VALUES ('c','one','same','阅读章节材料','01',1,NULL,35,true,'required')")
    db.execute("INSERT INTO zg.task VALUES ('c','one','changed','旧任务','02',2,NULL,45,true,'required')")
    migrate_auth()
    identifier=str(uuid.uuid4())
    db.execute(
        'INSERT INTO admin_auth.admin_account '
        '(admin_account_id,name,account,password_hash,role) VALUES '
        '(%s,%s,%s,%s,%s)',(identifier,'课程管理员','course-test',password_hasher.hash('test-only-password'),'super_admin'))
    os.environ.update(LEARNING_COURSE_CREATOR_MAP=json.dumps({identifier:'mapped'}),
        LEARNING_ASSIGNMENT_WRITE_ENABLED='true',LEARNING_DATABASE_URL=os.environ['DATABASE_URL'],
        LEARNING_COURSE_VERSION_WRITE_ENABLED='true',
        LEARNING_COURSE_VERSION_WRITE_DATABASE_URL=os.environ['DATABASE_URL'])
    from app.main import app
    sock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen(128)
    print('BATCH6_PORT='+str(sock.getsockname()[1]),flush=True)
    uvicorn.Server(uvicorn.Config(app,log_level='error')).run(sockets=[sock])
run_isolated(run)`;
let backend: ChildProcess;
let base: string;

// 后端只能来自本用例即时创建的 loopback 进程，避免写入外部服务。
test.beforeAll(async () => {
    const cwd = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    backend = spawn(resolve(cwd, '.venv/bin/python'), ['-u', '-c', serverScript], { cwd, stdio: 'pipe' });
    const lines = createInterface({ input: backend.stdout! });
    let diagnostic = '';
    backend.stderr!.on('data', (part) => {
        diagnostic += part.toString();
    });
    base = await new Promise<string>((done, fail) => {
        lines.on('line', (value) => {
            if (/^BATCH6_PORT=\d+$/.test(value)) done('http://127.0.0.1:' + value.split('=')[1]);
        });
        backend.once('error', fail);
        backend.once('exit', (code) => fail(new Error('隔离 API 退出 ' + code + ': ' + diagnostic)));
    });
});

test.afterAll(async () => {
    if (backend?.pid && backend.exitCode === null && backend.signalCode === null) {
        const closed = once(backend, 'close');
        backend.kill('SIGTERM');
        await closed;
    }
});

test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth/**', async (route) => {
        const target = new URL(route.request().url());
        const response = await route.fetch({
            url: base + target.pathname + target.search,
            headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5173' },
            maxRedirects: 0,
        });
        await route.fulfill({ response });
    });
});

test('独立课程草稿、发布快照与大作业附件生命周期', async ({ page }) => {
    test.setTimeout(90000);
    page.setDefaultTimeout(12000);
    await page.goto('/login');
    const logged = await page.evaluate(
        async () =>
            (
                await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ account: 'course-test', password: 'test-only-password' }),
                })
            ).status,
    );
    expect(logged).toBe(200);
    await page.goto('/learning/routes?view=courses&course=c');
    await page.getByRole('button', { name: '编辑课程', exact: true }).click();
    await page.getByLabel('课程名称').fill('已发布课程');
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await page.getByRole('button', { name: '发布当前已保存草稿' }).click();
    await expect(page.getByText('当前已保存草稿有对应发布版本')).toBeVisible();
    await page.getByLabel('课程名称').fill('后续草稿');
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByText('当前已保存草稿尚未发布')).toBeVisible();
    await page.getByLabel('查看历史版本').selectOption({ label: 'v1 · 已发布课程' });
    await expect(page.getByLabel('只读历史快照').getByRole('heading', { name: '已发布课程' })).toBeVisible();
    await page.getByRole('button', { name: '退出课程编辑' }).click();
    await page.getByRole('button', { name: '新增大作业' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('作业名称').fill('实联作业');
    await dialog.getByLabel('文字要求').fill('初始说明');
    const bytes = Buffer.from('%PDF-1.5\nTest document');
    await dialog.getByLabel('要求 PDF').setInputFiles({ name: '要求.pdf', mimeType: 'application/pdf', buffer: bytes });
    await dialog
        .getByLabel('配套资料')
        .setInputFiles({ name: '资料.txt', mimeType: 'text/plain', buffer: Buffer.from('abc') });
    await dialog.getByRole('button', { name: /^保\s*存$/ }).click();
    const panel = page.getByRole('region', { name: '课程大作业' });
    await expect(panel.getByText('初始说明')).toBeVisible();
    await panel.getByRole('button', { name: /^编\s*辑$/ }).click();
    await dialog.getByLabel('文字要求').fill('新说明');
    await dialog.getByRole('button', { name: /^保\s*存$/ }).click();
    await expect(panel.getByText('新说明')).toBeVisible();
    await page.reload();
    await expect(panel.getByText('新说明')).toBeVisible();
    for (const [name, expected] of [
        ['要求.pdf', bytes],
        ['资料.txt', Buffer.from('abc')],
    ] as const) {
        const downloaded = page.waitForEvent('download');
        await panel.getByRole('link', { name }).click();
        expect(await readFile((await (await downloaded).path())!)).toEqual(expected);
    }
});

test('图 3-6 单课 Excel 预检、取消、替换与隔离回读', async ({ page }) => {
    test.setTimeout(90000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/login');
    const logged = await page.evaluate(
        async () =>
            (
                await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ account: 'course-test', password: 'test-only-password' }),
                })
            ).status,
    );
    expect(logged).toBe(200);
    const path = '/api/auth/learning/courses/c';
    const readCourse = () => page.evaluate(async (url) => (await fetch(url, { cache: 'no-store' })).json(), path);
    const readBack = (url: string) =>
        page.waitForResponse(
            (response) => response.request().method() === 'GET' && new URL(response.url()).pathname === url,
        );

    await page.goto('/learning/routes?view=courses&course=c');
    const [initial, initialVersions] = await Promise.all([
        readBack(path),
        readBack(path + '/versions'),
        page.getByRole('button', { name: '编辑课程', exact: true }).click(),
    ]);

    expect([initial.status(), initialVersions.status()]).toEqual([200, 200]);
    const before = await initial.json();
    const history = await initialVersions.json();

    expect(history).toMatchObject({ items: expect.any(Array), next_offset: null });
    const importer = page.getByRole('button', { name: 'Excel单课导入', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Excel单课导入' });
    const input = dialog.getByLabel('选择单课 Excel');
    const replace = dialog.getByRole('button', { name: '替换当前课程章节' });
    await importer.click();
    await expect(replace).toBeDisabled();
    await input.setInputFiles({ name: '无效.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.alloc(30) });
    await expect(dialog.getByText(/Excel格式错误/)).toBeVisible();
    await expect(replace).toBeDisabled();
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('link', { name: '下载 Excel 模板' }).click();
    const template = await downloading;
    expect(template.suggestedFilename()).toBe('单课章节导入模板.xlsx');
    const workbook = {
        name: template.suggestedFilename(),
        mimeType: 'application/octet-stream',
        buffer: await readFile((await template.path())!),
    };
    await input.setInputFiles(workbook);
    await expect(dialog.getByText('示例章节', { exact: true })).toBeVisible();
    await expect(dialog.getByText('保存后将移除末尾 1 章及其任务、要点和资料关联。')).toBeVisible();
    await expect(dialog.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '取消导入' }).click();
    expect(await readCourse()).toEqual(before);
    await importer.click();
    await input.setInputFiles(workbook);
    await replace.click();
    await expect(page.getByText('已替换编辑中的章节，请保存草稿。')).toBeVisible();
    expect(await readCourse()).toEqual(before);
    await expect(page.getByLabel('课程名称')).toHaveValue(before.name);
    // 保存后核查页面自身触发的两次回读，不能用额外查询替代。
    const [saved, detail, versions] = await Promise.all([
        page.waitForResponse(
            (response) => response.url().endsWith(path + '/draft') && response.request().method() === 'PUT',
        ),
        readBack(path),
        readBack(path + '/versions'),
        page.getByRole('button', { name: '保存草稿', exact: true }).click(),
    ]);

    expect([saved.status(), detail.status(), versions.status()]).toEqual([200, 200, 200]);
    expect(await versions.json()).toEqual(history);
    await expect(page.getByText('课程草稿已保存。')).toBeVisible();
    const after = await detail.json();
    expect(after.name).toBe(before.name);
    expect(after.chapters).toHaveLength(1);
    expect(after.chapters[0].description).toBe('保留的本章要点');
    expect(after.chapters[0].reference_links).toEqual(before.chapters[0].reference_links);
    expect(after.chapters[0].reference_links).toHaveLength(1);
    expect(after.chapters[0]).toMatchObject({
        chapter_id: 'one',
        name: '示例章节',
        tasks: [
            { task_id: 'same', name: '阅读章节材料', estimated_minutes: 35 },
            { task_id: 'changed', name: '完成本章练习', estimated_minutes: 0 },
        ],
    });
    await page.reload();
    await page.getByRole('button', { name: '编辑课程', exact: true }).click();
    await expect(page.getByPlaceholder('章节名称', { exact: true })).toHaveValue('示例章节');
    await expect(page.getByText('当前已保存草稿尚未发布', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
});
