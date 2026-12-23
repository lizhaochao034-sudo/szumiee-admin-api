// 在独立 PostgreSQL 和真实管理 API 上验收两个后台页面。
import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const serverScript = `import os,socket,sys
sys.path.insert(0,'tests')
import uvicorn
from test_notifications_badges import EngagementPostgresTests as Fixture
from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.library.router import router as files
from app.library.folder_router import router as folders
Fixture.setUpClass()
f=Fixture('test_send_and_retry')
try:
    f.setUp()
    assert 'host=/tmp/admin-awards-' in f.url
    for module in ['notifications','library_folders','library','badges','badge_icons']:
        f.install(module)
    os.environ.update(ADMIN_LIBRARY_WRITE_ENABLED='true',ADMIN_LIBRARY_WRITE_DATABASE_URL=f.url)
    identity=Identity(id='admin_A',name='隔离管理员',role='super_admin')
    f.app.dependency_overrides[current_admin]=lambda: identity
    @f.app.get('/api/auth/me')
    def fixture_identity():
        return {
            **identity.model_dump(),
            'write_capabilities': { 'business_admin': True, 
                'notification_write': True, 'badge_write': True,
                'library_file_write': True, 'library_folder_write': True,
            },
        }
    # 用例控制路由只存在于随机回环端口上的一次性应用。
    @f.app.post('/fixture/remove-u2')
    def remove_recipient():
        with f.engine.begin() as connection:
            connection.exec_driver_sql("DELETE FROM zg.account WHERE account_id='u2'")
        return {'removed': True}
    @f.app.post('/fixture/history-pages')
    def seed_history_pages():
        with f.engine.begin() as db:
            db.exec_driver_sql(
                "INSERT INTO zg.message(id,title,content,sender_id,sent_at) "
                "SELECT 'msg_page_'||n,'分页通知 '||n,'隔离正文','admin_A',2000+n "
                "FROM generate_series(1,21) n")
            db.exec_driver_sql(
                "INSERT INTO zg.received_message(account_id,message_id,is_read,is_deleted) "
                "SELECT 'u1','msg_page_'||n,false,false FROM generate_series(1,21) n")
        return {'inserted': 21}
    from app.members.router import router as members
    with f.engine.begin() as db:
        db.exec_driver_sql("ALTER TABLE zg.admin_account ADD COLUMN name text")
        db.exec_driver_sql("UPDATE zg.admin_account SET name = '隔离管理员'")
        db.exec_driver_sql("""ALTER TABLE zg.account ADD COLUMN personal jsonb, ADD COLUMN camp_periods int[] DEFAULT '{}';
        CREATE TABLE zg.admin_association_membership(account_id text primary key,status text);
        CREATE TABLE zg.admin_camp_group(group_id text,leader_account_id text,camp_year int);
        CREATE TABLE zg.admin_camp_group_member(group_id text,account_id text,camp_year int);""")
        db.exec_driver_sql(
            "CREATE OR REPLACE VIEW zg.member_identity AS SELECT account_id,'工程'::text "
            "department,'学校'::text school FROM zg.account")
        db.exec_driver_sql(
            "INSERT INTO zg.account(account_id,name,username) SELECT 'p'||n,'分页成员'||n,'zz'||n "
            "FROM generate_series(1,23) n")
        db.exec_driver_sql(
            "INSERT INTO zg.account(account_id,name,username) "
            "SELECT 'same'||n,CASE WHEN n IN (0,101) THEN '同名人员' ELSE '同名人员'||n END, "
            "'zzsame'||lpad(n::text,3,'0') FROM generate_series(0,101) n")
    f.app.include_router(members)
    f.app.include_router(files)
    f.app.include_router(folders)
    sock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen(128)
    print('BATCH6_PORT='+str(sock.getsockname()[1]),flush=True)
    uvicorn.Server(uvicorn.Config(f.app,log_level='error')).run(sockets=[sock])
finally:
    f.doCleanups();Fixture.doClassCleanups()
`;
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
            headers: { ...route.request().headers(), origin: 'http://localhost:5173' },
            maxRedirects: 0,
        });
        await route.fulfill({ response });
    });
});

// 等待最后一次列表回读完成，再关闭页面和隔离接口。
test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
});

test('真实预览、修改失效、零人阻止、任务发送与历史回读', async ({ page }) => {
    await page.goto('/notices');
    await page.getByLabel('通知标题').fill('隔离助教任务');
    await page.getByLabel('通知正文').fill('检查仅用于隔离回归的课程材料');
    await page.getByLabel('消息类型').selectOption('ta_task');
    await page.getByLabel('截止时间').fill('2030-12-09T10:00');
    const compose = page.getByRole('region', { name: '编辑通知' });
    const send = compose.getByRole('button', { name: '发送通知' });
    const card = compose.getByRole('article', { name: '学员端消息卡' });
    const noticeWrites: string[] = [];

    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST' && path === '/api/auth/notifications') noticeWrites.push(path);
    });
    await expect(send).toBeDisabled();
    await expect(card).toContainText('隔离助教任务');
    await expect(card).toContainText('隔离管理员 · 通知预览');
    await compose.getByRole('button', { name: '预览通知' }).click();
    const display = page.getByRole('dialog', { name: '消息展示' });
    await expect(display).toContainText('检查仅用于隔离回归的课程材料');
    await page.keyboard.press('Escape');
    await expect(display).toBeHidden();
    // 目录单独模拟，试算、发送和历史走隔离服务。跨页使用与临时库一致的账号。
    const directory = [
        { account_id: 'u1', username: 'user1', name: '成员一' },
        ...Array.from({ length: 101 }, (_, i) => ({
            account_id: 'same' + i,
            username: 'zzsame' + String(i).padStart(3, '0'),
            name: '同名人员' + i,
        })),
    ].map((m) => ({ ...m, association_status: 'in_association', roles: ['student'] }));
    await page.route('**/api/auth/members?*', (route) => {
        const params = new URL(route.request().url()).searchParams;
        const off = Number(params.get('offset')),
            end = off + Number(params.get('limit'));
        return route.fulfill({
            json: {
                items: directory.slice(off, end),
                matched_count: directory.length,
                next_offset: end < directory.length ? end : null,
            },
        });
    });
    await compose.getByRole('button', { name: '选择对象' }).click();
    const picker = page.getByRole('dialog', { name: '选择通知接收对象' });
    const input = picker.getByPlaceholder('输入姓名或账号');
    await input.fill('不存在部门');
    await expect(picker.getByText(/未找到完全匹配/)).toBeVisible();
    await expect(picker.getByRole('button', { name: '确认选择' })).toBeDisabled();
    await input.fill('');
    await picker.getByRole('button', { name: '从成员名单选择' }).click();
    const list = page.getByRole('dialog', { name: /选择人员/ });
    await list.getByRole('checkbox', { name: /成员一/ }).check();
    await list.getByRole('checkbox', { name: /zzsame100/ }).check();
    await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await list.getByRole('checkbox', { name: /zzsame100/ }).uncheck();
    await list.getByPlaceholder('搜索姓名或账号').fill('user1');
    await expect(list.getByRole('checkbox', { name: /成员一/ })).toBeChecked();
    await list.getByRole('button', { name: '确认选择' }).click();
    await picker.getByRole('button', { name: '确认选择' }).click();
    await compose.getByRole('button', { name: '选择对象' }).click();
    await picker.getByRole('checkbox', { name: '指定个人' }).uncheck();
    await picker.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(page.getByRole('button', { name: '确认发送' })).toHaveCount(0);
    await page.getByRole('region', { name: '编辑通知' }).getByRole('button', { name: '发送通知' }).click();
    await expect(page.getByRole('heading', { name: '确认接收人 · 1 人' })).toBeVisible();
    await page.route('**/notifications/recipients/preview', (route) => route.abort('failed'), {
        times: 1,
    });
    await page.getByRole('region', { name: '编辑通知' }).getByRole('button', { name: '发送通知' }).click();
    await expect(page.getByRole('status')).toContainText('Failed');
    await expect(page.getByRole('heading', { name: '确认接收人 · 1 人' })).toBeVisible();
    await expect(page.getByRole('button', { name: '确认发送' })).toBeDisabled();
    await page.getByRole('button', { name: '取消确认' }).click();
    await page.getByRole('region', { name: '编辑通知' }).getByRole('button', { name: '发送通知' }).click();
    expect(noticeWrites).toHaveLength(0);
    await page.getByRole('button', { name: '确认发送' }).click();
    await expect(page.getByRole('row', { name: /隔离助教任务.*已发送/ })).toBeVisible();
    expect(noticeWrites).toHaveLength(1);
    await page.reload();
    await page.getByRole('button', { name: '通知历史', exact: true }).click();
    await page
        .getByRole('row', { name: /隔离助教任务/ })
        .getByRole('button', { name: '查看详情' })
        .click();
    const detail = page.getByRole('dialog', { name: '通知详情' });
    await expect(detail).toContainText('收件 1 人');
    await expect(detail).toContainText('发送人 隔离管理员');
    await expect(detail.getByRole('region', { name: '实际收件回执' })).toContainText('成员一（u1） · 未读');
});

test('真实目录、上传、编辑、引用冲突、替换、下载及归档', async ({ page }, info) => {
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto('/documents');
    await page.getByRole('button', { name: '新建文件夹' }).click();
    await page.getByLabel('目录名称').fill('隔离目录');
    await page.getByRole('button', { name: '新建目录' }).click();
    await page.getByRole('button', { name: '维护 隔离目录' }).click();
    await page.getByLabel('目录名称').fill('资料试验');
    await page.getByRole('button', { name: '保存目录名称' }).click();
    await page.getByRole('button', { name: '资料试验', exact: true }).click();
    const upload = { name: 'demo.txt', mimeType: 'text/plain', buffer: Buffer.from('first') };
    await page.getByRole('button', { name: '上传到目录' }).click();
    const uploadModal = page.getByRole('dialog', { name: '新建资料' });
    const fileInput = uploadModal.getByLabel(/本机文件/);
    const saveUpload = uploadModal.getByRole('button', { name: '保存资料' });
    let uploads = 0;

    page.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/library/files') uploads++;
    });
    await fileInput.setInputFiles({ ...upload, buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
    await expect(uploadModal.getByRole('alert')).toHaveText('文件超过 10 MiB，请重新选择。');
    await expect(saveUpload).toBeDisabled();
    await uploadModal.getByRole('button', { name: '取消', exact: true }).click();
    await expect(uploadModal).toBeHidden();
    expect(uploads).toBe(0);
    await page.getByRole('button', { name: '上传到目录' }).click();
    await expect(uploadModal.getByLabel('名称', { exact: true })).toHaveValue('');
    await fileInput.setInputFiles(upload);
    await expect(saveUpload).toBeEnabled();
    await expect(uploadModal.getByLabel('名称', { exact: true })).toHaveValue('demo.txt');
    await uploadModal.getByLabel('资料说明（选填）').fill('上传时保存的说明');
    await expect(
        uploadModal.getByRole('combobox', { name: '母菜单', exact: true }).locator('option:checked'),
    ).toHaveText('资料试验');
    await expect(uploadModal.getByLabel(/保存位置/)).toBeVisible();
    await uploadModal.screenshot({ path: info.outputPath('figure-3-36-upload.png'), animations: 'disabled' });
    await uploadModal.getByRole('button', { name: '保存资料' }).click();
    await page.getByRole('dialog', { name: '资料详情' }).getByRole('button', { name: '编辑资料' }).click();
    await expect(page.getByRole('textbox', { name: '描述', exact: true })).toHaveValue('上传时保存的说明');
    await page.getByLabel('文件标题').fill('回读标题');
    await page.getByRole('textbox', { name: '描述', exact: true }).fill('隔离说明');
    await page.getByRole('button', { name: '保存文件资料' }).click();
    await expect(page.getByRole('dialog').getByText('资料信息已保存')).toBeVisible();
    await page.getByText('高级操作', { exact: true }).click();
    await page.getByLabel('引用对象 ID').fill('demo-course');
    await page.getByRole('button', { name: '添加引用' }).click();
    await expect(page.getByRole('row', { name: /回读标题/ })).toContainText('1 项可见引用');
    const detail = page.getByRole('dialog', { name: '编辑资料' });

    await expect(detail.getByRole('heading', { name: '资料库引用登记' })).toBeVisible();
    await expect(detail.getByText('课程 · demo-course')).toBeVisible();
    await page.getByRole('button', { name: '归档文件' }).click();
    await expect(detail.getByRole('alert')).toContainText('409');
    await page.getByRole('button', { name: '解除引用' }).click();
    await expect(page.getByText('暂无可见引用')).toBeVisible();
    await expect(page.getByRole('row', { name: /回读标题/ })).toContainText('0 项可见引用');
    await page.getByLabel('替换内容').setInputFiles({ ...upload, buffer: Buffer.from('second') });
    await page.getByRole('button', { name: '确认替换' }).click();
    await expect(page.getByText(/内容 v2/)).toBeVisible();
    const contentRequest = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith('/content'));
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载文件' }).click();
    const selectedContent = new URL((await contentRequest).url());
    expect(selectedContent.searchParams.get('content_version')).toBe('2');
    expect(await readFile((await (await downloading).path())!, 'utf8')).toBe('second');

    // 模拟另一位管理员换版，当前详情仍显示 v2。
    const fixtureFile = base + selectedContent.pathname.replace(/\/content$/, '');
    const current = await page.request.get(fixtureFile);
    expect(current.ok()).toBe(true);
    const { file_id, version, purpose } = await current.json();
    const swapped = await page.request.post(base + '/api/auth/library/files', {
        headers: { origin: 'http://localhost:5173' },
        multipart: {
            replace_file_id: file_id,
            expected_version: String(version),
            purpose,
            file: { name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('third') },
        },
    });
    expect(swapped.ok(), await swapped.text()).toBe(true);
    const staleDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载文件' }).click();
    expect(await readFile((await (await staleDownload).path())!, 'utf8')).toBe('second');
    await page.getByRole('button', { name: '重新读取详情' }).click();
    await expect(page.getByText(/内容 v3/)).toBeVisible();
    const latestDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载文件' }).click();
    expect(await readFile((await (await latestDownload).path())!, 'utf8')).toBe('third');
    await detail.getByRole('button', { name: '返回详情' }).click();
    await page
        .getByRole('dialog', { name: '资料详情' })
        .getByRole('button', { name: '关闭', exact: true })
        .last()
        .click();
    await page.getByRole('button', { name: '母菜单', exact: true }).click();
    await page.getByLabel('跨目录搜索文件').fill('回读');
    await page
        .getByRole('row', { name: /回读标题/ })
        .getByRole('button', { name: '定位' })
        .click();
    await expect(page.getByLabel('跨目录搜索文件')).toHaveValue('');
    await expect(page.getByRole('navigation', { name: '当前路径' })).toContainText('资料试验');
    const located = page.getByRole('row', { name: /回读标题/ });
    await located.getByRole('button', { name: '回读标题', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '资料详情' })).toContainText('回读标题');
    await page.getByRole('dialog', { name: '资料详情' }).getByRole('button', { name: '编辑资料' }).click();
    await page.getByText('高级操作', { exact: true }).click();
    await page.getByRole('button', { name: '归档文件' }).click();
    await expect(page.getByText('当前目录为空', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '母菜单', exact: true }).click();
    await page.getByRole('button', { name: '维护 资料试验' }).click();
    await page.getByRole('button', { name: '归档目录' }).click();
    await expect(page.getByRole('button', { name: '维护 资料试验' })).toHaveCount(0);
    // 目录按钮在重载时可能先消失，母菜单计数回显才表示回读完成。
    await expect(page.getByText('母菜单 0 个', { exact: true })).toBeVisible();
});

test('预览后收件人变化时显示部分发送并保留历史', async ({ page, request }) => {
    await page.goto('/notices');
    await page.getByLabel('通知标题').fill('部分发送验收');
    await page.getByLabel('通知正文').fill('核对收件人变更');
    await page.getByRole('button', { name: '选择对象' }).click();
    const picker = page.getByRole('dialog', { name: '选择通知接收对象' });
    await picker.getByRole('button', { name: '从成员名单选择' }).click();
    const list = page.getByRole('dialog', { name: /选择人员/ });
    await list.getByRole('checkbox', { name: /成员一/ }).check();
    await list.getByRole('checkbox', { name: /成员二/ }).check();
    await list.getByRole('button', { name: '确认选择' }).click();
    await expect(picker.getByRole('status')).toHaveText('2 人');
    await picker.getByRole('button', { name: '确认选择' }).click();
    await page.getByRole('button', { name: '发送通知', exact: true }).last().click();
    await expect(page.getByRole('heading', { name: '确认接收人 · 2 人' })).toBeVisible();
    const removal = await request.post(base + '/fixture/remove-u2');
    expect(removal.ok(), await removal.text()).toBeTruthy();
    await page.getByRole('button', { name: '确认发送' }).click();
    await expect(page.getByRole('status').filter({ hasText: '部分发送' })).toContainText(
        '部分发送 · 站内收件 1 人。不可达：u2',
    );
    await page.reload();
    await page.getByRole('button', { name: '通知历史', exact: true }).click();
    await page
        .getByRole('row', { name: /部分发送验收/ })
        .getByRole('button', { name: '查看详情' })
        .click();
    const detail = page.getByRole('dialog', { name: '通知详情' });
    await expect(detail).toContainText('收件 1 人');
    await expect(detail).toContainText('发送人 隔离管理员');
    await expect(detail.getByRole('region', { name: '实际收件回执' })).toContainText('成员一（u1） · 未读');
});

test('图 3-35 目录跨层移动与上传后显示直属文件夹和文件数', async ({ page }, testInfo) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const row = (name: string) => page.getByRole('row').filter({ has: button(name) });
    const rootTab = (name: string) =>
        page
            .getByRole('navigation', { name: '资料目录' })
            .getByRole('button', { name: '进入母菜单 ' + name, exact: true });
    const counts = (folders: number, files: number) => `${folders} 个文件夹 · ${files} 份文件`;
    const summary = (folders: number, files: number) =>
        page.getByText('当前目录 ' + counts(folders, files), { exact: true });
    const rowCounts = (name: string, folders: number, files: number) =>
        row(name).getByRole('cell', { name: counts(folders, files), exact: true });
    const createFolder = async (name: string) => {
        await button('新建文件夹').click();
        await page.getByLabel('目录名称').fill(name);
        await button('新建目录').click();
        await expect(row(name)).toBeVisible();
    };

    await page.goto('/documents');
    await createFolder('原父目录');
    await createFolder('新祖目录');
    await rootTab('新祖目录').click();
    await createFolder('新父目录');
    await expect(rowCounts('新父目录', 0, 0)).toBeVisible();
    await button('维护 新父目录').click();
    const label = await page.getByText(/^目录 ID：/).textContent();
    const parentId = label!.replace('目录 ID：', '').trim();
    expect(parentId).not.toBe('');
    await rootTab('原父目录').click();
    await createFolder('移动子目录');
    await expect(summary(1, 0)).toBeVisible();
    await button('维护 移动子目录').click();
    await page.getByLabel('目标父目录 ID（留空移至根）').fill(parentId);
    await button('移动目录').click();
    await expect(summary(0, 0)).toBeVisible();
    await expect(page.getByText('当前目录为空', { exact: true })).toBeVisible();
    await page.reload();
    await rootTab('原父目录').click();
    await expect(summary(0, 0)).toBeVisible();
    await expect(row('移动子目录')).toHaveCount(0);
    await expect(page.getByText('当前目录为空', { exact: true })).toBeVisible();
    await rootTab('新祖目录').click();
    await expect(rowCounts('新父目录', 1, 0)).toBeVisible();
    await row('新父目录').getByRole('button', { name: '新父目录', exact: true }).click();
    await expect(row('移动子目录')).toBeVisible();
    await expect(summary(1, 0)).toBeVisible();

    const uploadModal = page.getByRole('dialog', { name: '新建资料' });

    await button('上传到目录').click();
    await uploadModal.getByLabel(/本机文件/).setInputFiles({
        name: '目录计数示例.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('figure 3-35'),
    });
    await uploadModal.getByRole('button', { name: '保存资料' }).click();
    await expect(uploadModal).toBeHidden();
    const uploaded = page.getByRole('dialog', { name: '资料详情' });
    await expect(uploaded).toContainText('目录计数示例.txt');
    await uploaded.getByRole('button', { name: '关闭', exact: true }).last().click();
    await expect(summary(1, 1)).toBeVisible();

    await rootTab('新祖目录').click();
    await expect(summary(1, 0)).toBeVisible();
    await expect(rootTab('新祖目录').getByTitle('目录及子目录文件数')).toHaveText('1');
    await expect(rootTab('原父目录').getByTitle('目录及子目录文件数')).toHaveText('0');
    await expect(rowCounts('新父目录', 1, 1)).toBeVisible();
    await row('新父目录').getByRole('button', { name: '新父目录', exact: true }).click();
    await expect(summary(1, 1)).toBeVisible();
    await expect(rowCounts('移动子目录', 0, 0)).toBeVisible();
    await expect(row('目录计数示例.txt')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('figure-3-35-library.png'), animations: 'disabled' });
});

test('图 3-31 徽章目录与颁发记录独立搜索并保留全局统计', async ({ page }, testInfo) => {
    await page.goto('/badges');
    const totals = page.getByText(/^\d+ 枚徽章 · \d+ 条颁发记录$/);
    const expectedTotals = '1 枚徽章 · 1 条颁发记录';
    const catalogTab = page.getByRole('tab', { name: '徽章管理', exact: true });
    const ledgerTab = page.getByRole('tab', { name: /^颁发记录/ });
    const catalogSearch = page.getByPlaceholder('搜索徽章名称、介绍');
    const badgeCard = page.getByRole('article').filter({ hasText: '存量徽章' });
    const emptyResults = page.getByText('暂无匹配记录', { exact: true });

    await expect(totals).toBeVisible();
    await expect(totals).toHaveText(expectedTotals);
    await expect(badgeCard.getByText('已颁发给 1 位成员', { exact: true })).toBeVisible();
    await expect(catalogSearch).toBeVisible();
    const [tabBox, searchBox] = await Promise.all([ledgerTab.boundingBox(), catalogSearch.boundingBox()]);
    expect(tabBox).not.toBeNull();
    expect(searchBox).not.toBeNull();
    expect(tabBox!.x).toBeGreaterThanOrEqual(searchBox!.x + searchBox!.width);
    const sharedHeight =
        Math.min(searchBox!.y + searchBox!.height, tabBox!.y + tabBox!.height) - Math.max(searchBox!.y, tabBox!.y);
    expect(sharedHeight).toBeGreaterThanOrEqual(tabBox!.height / 2);
    await page.screenshot({ path: testInfo.outputPath('figure-3-31-badge-catalog.png') });

    await catalogSearch.fill('找不到的徽章');
    await expect(emptyResults).toBeVisible();
    await expect(badgeCard).toBeHidden();
    await expect(totals).toHaveText(expectedTotals);
    await catalogSearch.fill('历史');
    await expect(badgeCard).toBeVisible();

    await ledgerTab.click();
    const ledgerSearch = page.getByPlaceholder('搜索成员姓名、账号或徽章');
    const awardRow = page.getByRole('row', { name: /存量徽章.*成员一.*user1/ });

    await expect(ledgerSearch).toHaveValue('');
    await expect(awardRow).toBeVisible();
    await ledgerSearch.fill('找不到的成员');
    await expect(emptyResults).toBeVisible();
    await expect(awardRow).toBeHidden();
    await expect(totals).toHaveText(expectedTotals);
    await ledgerSearch.fill('user1');
    await expect(awardRow).toBeVisible();

    await catalogTab.click();
    await expect(catalogSearch).toHaveValue('历史');
    await expect(badgeCard).toBeVisible();
    await ledgerTab.click();
    await expect(ledgerSearch).toHaveValue('user1');
});

test('图 3-32 徽章名称和介绍限制、图片校验、取消与保存回读', async ({ page }, testInfo) => {
    const createBadge = page.getByRole('button', { name: /新建徽章/ });
    const editor = page.getByRole('dialog', { name: '新建徽章' });
    const name = editor.getByLabel('徽章名称（必填）', { exact: true });
    const intro = editor.getByLabel('徽章介绍', { exact: true });
    const image = editor.getByLabel('徽章图片（必填）', { exact: true });
    const preview = editor.getByRole('img', { name: '徽章图标', exact: true });
    const imageError = editor.getByRole('alert');
    const save = editor.getByRole('button', { name: '保存徽章', exact: true });
    const badgeName = '隔离学习之星';
    const badgeIntro = '表彰按时完成学习任务并主动分享经验的成员。';
    const card = page.getByRole('article').filter({ hasText: badgeName });
    const savedIcon = card.getByRole('img', { name: badgeName + '图标', exact: true });
    const uploadPath = '/api/auth/library/files';
    const createPath = '/api/auth/badges';
    const writes: string[] = [];
    const png = {
        name: 'learning-star.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAr0lEQVR4nNXVwQ2AIAyFYcdxBs/u4SJu4FAO4' +
                'jCYeKalfX1QMelR/i+iuCyzXdtxF21Sol0xaDyM0BZd96s6NIgn6sEMi4cQrLiEoMbLc35DQaBxGiISRxAwQI' +
                'pbECLA+vhb8RZC3AZm3IMwA7xxDeEGoHEJMR8gfQuGv4Qpn2H6QfS7ozjlZxRBUOIoghqvASKI2lpNAAsBxzV' +
                'EC6Pd44pbIZaBwwwEJe7FdIn2vF7O3Kdf52Nc0QAAAABJRU5ErkJggg==',
            'base64',
        ),
    };

    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;

        if (request.method() === 'POST' && (path === uploadPath || path === createPath)) writes.push(path);
    });
    await page.goto('/badges');
    await createBadge.click();
    await expect(name).toHaveAttribute('maxlength', '40');
    await expect(intro).toHaveAttribute('maxlength', '500');
    await name.fill('章'.repeat(41));
    await intro.fill('介'.repeat(501));
    await expect(name).toHaveValue('章'.repeat(40));
    await expect(intro).toHaveValue('介'.repeat(500));

    await name.fill(badgeName);
    await intro.fill(badgeIntro);
    await expect(save).toBeDisabled();
    await image.setInputFiles({ name: 'not-an-image.txt', mimeType: 'text/plain', buffer: Buffer.from('text') });
    await expect(imageError).toBeVisible();
    await expect(save).toBeDisabled();
    await image.setInputFiles(png);
    await expect(imageError).toBeHidden();
    await expect(preview).toBeVisible();
    await expect(preview).toHaveJSProperty('naturalWidth', 32);
    await expect(save).toBeEnabled();

    await image.setInputFiles({ ...png, name: 'empty.png', buffer: Buffer.alloc(0) });
    await expect(imageError).toBeVisible();
    await expect(save).toBeDisabled();
    await image.setInputFiles(png);
    await expect(save).toBeEnabled();
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(card).toHaveCount(0);
    expect(writes).toEqual([]);

    await createBadge.click();
    await expect(name).toHaveValue('');
    await expect(intro).toHaveValue('');
    await expect(image).toHaveValue('');
    await expect(save).toBeDisabled();
    await name.fill(badgeName);
    await intro.fill(badgeIntro);
    await image.setInputFiles(png);
    await expect(preview).toBeVisible();
    await expect(preview).toHaveJSProperty('naturalWidth', 32);
    await expect(save).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('figure-3-32-badge-editor.png'), animations: 'disabled' });

    await save.click();
    await expect(editor).toBeHidden();
    await expect(card).toBeVisible();
    expect(writes).toEqual([uploadPath, createPath]);
    await page.reload();
    await expect(card).toBeVisible();
    await expect(card).toContainText(badgeIntro);
    await expect(savedIcon).toBeVisible();
    await expect(savedIcon).toHaveJSProperty('naturalWidth', 32);
});

test('手输姓名或账号逐页核对，区分未知和重名并与勾选去重', async ({ page }) => {
    await page.goto('/notices');
    const secondPage = page.waitForResponse(
        (r) => r.url().includes('/members?') && new URL(r.url()).searchParams.get('offset') === '100',
    );
    await page.getByRole('button', { name: '选择对象' }).click();
    expect((await secondPage).ok()).toBeTruthy();
    const picker = page.getByRole('dialog', { name: '选择通知接收对象' });
    const typed = picker.getByPlaceholder('输入姓名或账号');
    const confirm = picker.getByRole('button', { name: '确认选择' });
    await picker.getByRole('button', { name: '从成员名单选择' }).click();
    const list = page.getByRole('dialog', { name: /选择人员/ });
    await list.getByRole('checkbox', { name: /成员一/ }).check();
    await list.getByRole('button', { name: '确认选择' }).click();
    for (const [value, message] of [
        ['不存在的账号', '未找到完全匹配'],
        ['同名人员', '姓名重复'],
        ['过宽'.repeat(61), '最多输入25个'],
    ] as const) {
        await typed.fill(value);
        await expect(picker.getByText(new RegExp(message))).toBeVisible();
        await expect(confirm).toBeDisabled();
    }
    const mixed = 'USER1、成员一\n分页成员1；zzsame101';
    const impact = picker.getByRole('status');
    await typed.fill(mixed);
    await expect(impact).toHaveText('3 人');
    await page.route(
        '**/notifications/recipients/preview',
        (route) => route.fulfill({ status: 503, json: { detail: '隔离试算失败' } }),
        { times: 1 },
    );
    await typed.fill('USER1');
    await expect(picker.getByText(/隔离试算失败/)).toBeVisible();
    await expect(confirm).toBeDisabled();
    await typed.fill('');
    await typed.fill('成员一');
    const previewRequest = page.waitForRequest('**/api/auth/notifications/recipients/preview');
    await typed.fill(mixed);
    await expect(impact).toHaveText('3 人');
    expect((await previewRequest).postDataJSON().account_ids.sort()).toEqual(['p1', 'same101', 'u1']);
    await confirm.click();
    await expect(picker).toBeHidden();
});

test('周报样例显示三项演示统计、消息预览并保留通知草稿', async ({ page }) => {
    const writes: string[] = [];

    page.on('request', (request) => {
        if (new URL(request.url()).pathname.startsWith('/api/auth/notifications') && request.method() !== 'GET') {
            writes.push(request.method());
        }
    });
    await page.goto('/notices');
    await page.getByLabel('通知标题').fill('保留通知草稿');
    await page.getByLabel('通知正文').fill('保留通知正文');
    await page.getByRole('button', { name: '周报样例' }).click();
    const sample = page.getByRole('article', { name: '协会学习周报样例' });

    await expect(page.getByRole('heading', { name: '周报样例' })).toBeVisible();
    await expect(sample).toContainText('演示数据');
    for (const value of [31, 6, 86]) {
        await expect(sample.getByText(String(value), { exact: true })).toBeVisible();
    }

    await expect(sample).toContainText('等待管理员最终确认');
    await sample.getByRole('button', { name: '查看消息展示' }).click();
    const preview = page.getByRole('dialog', { name: '周报消息样例' });

    await expect(preview).toContainText('31 位学员完成 51 单片机课程');
    await expect(preview).toContainText('仅作样例 · 内容待确认');
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await page.getByRole('button', { name: '返回通知' }).click();
    await expect(page.getByLabel('通知标题')).toHaveValue('保留通知草稿');
    await expect(page.getByLabel('通知正文')).toHaveValue('保留通知正文');
    const history = page
        .getByRole('navigation', { name: '消息通知视图' })
        .getByRole('button', { name: '通知历史', exact: true });
    await history.click();
    await page.getByRole('button', { name: '周报样例' }).click();
    await page.getByRole('button', { name: '返回通知' }).click();
    await expect(history).toHaveAttribute('aria-pressed', 'true');
    expect(writes).toEqual([]);
});

test('通知历史按二十条翻页、保留详情并区分筛选零结果', async ({ page, request }) => {
    expect((await request.post(base + '/fixture/history-pages')).ok()).toBe(true);
    await page.goto('/notices');
    await page.getByRole('button', { name: '通知历史', exact: true }).click();
    const region = page.getByRole('region', { name: '通知历史' });
    const navigation = region.getByRole('navigation', { name: '通知历史分页' });
    await expect(region.getByText('本页显示 20 条记录')).toBeVisible();
    await expect(navigation.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page');
    await expect(navigation.getByRole('button', { name: '上一页' })).toBeDisabled();
    await navigation.getByRole('button', { name: '下一页' }).click();
    const legacy = region.getByRole('row', { name: /存量.*实发/ });
    await expect(legacy).toBeVisible();
    await expect(navigation.getByRole('button', { name: '第 2 页' })).toHaveAttribute('aria-current', 'page');
    await expect(navigation.getByRole('button', { name: '下一页' })).toBeDisabled();
    await legacy.getByRole('button', { name: '查看详情' }).click();
    await expect(page.getByRole('dialog', { name: '通知详情' })).toContainText('历史消息');
    await page.keyboard.press('Escape');
    await region.getByRole('button', { name: '状态筛选' }).click();
    await page.getByLabel('发送状态').click();
    await page.locator('.ant-select-item-option-content').filter({ hasText: '无接收人' }).click();
    await expect(region.getByText('暂无记录')).toBeVisible();
    await expect(region.getByText('本页显示 0 条记录')).toBeVisible();
    await expect(navigation.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('tooltip').locator('.ant-select').hover();
    await page.getByRole('tooltip').locator('.ant-select-clear').click();
    await expect(region.getByText('本页显示 20 条记录')).toBeVisible();
});
