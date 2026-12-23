// 用真实管理 API 和临时 PostgreSQL 验证后台账号操作。
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';

// 仅在临时 PG 中创建数据，使用独占随机端口，关闭标准输入后清理数据库。
const fixture = `import os,sys,socket,threading,uuid
sys.path.insert(0,'tests')
from postgres_fixture import run_isolated,migrate_auth
from shared_course_create import password_hasher
import uvicorn
from fastapi import FastAPI
from app.core.config import Settings
from app.auth.router import router as auth
from app.members.router import router as members
from app.admin_accounts.router import router as admins
from app.admin_accounts.appointments import router as appointments

def start(db):
    db.execute("""CREATE SCHEMA admin_auth; CREATE ROLE admin_login; CREATE ROLE admin_appointment_writer;
        CREATE SCHEMA zg; CREATE TYPE zg.acct_personal AS (name text, avatar text, school text, major text,
        grade text, student_number text, training_status text, engineer_level text);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, username text, personal zg.acct_personal,
        name text GENERATED ALWAYS AS ((personal).name) STORED);
        CREATE TABLE zg.account_term(term_id text,account_id text,kind text,ended_at timestamptz,
            department_at_start text,title text);
        CREATE VIEW zg.member_identity AS SELECT account_id,(personal).school AS school,
        (personal).engineer_level AS engineer_level,'部门'::text AS department FROM zg.account;
        INSERT INTO zg.account VALUES ('m1','batch2member',ROW('验证成员',NULL,'甲校','工程','2026','001','培训中','初阶'));
        INSERT INTO zg.account VALUES ('m2','inactive-member',ROW('无任期成员',NULL,'甲校','工程','2026','002','培训中','初阶'));
        INSERT INTO zg.account_term(term_id,account_id,kind,ended_at) VALUES ('t','m1','student',NULL);""")
    from pathlib import Path
    db.execute("CREATE ROLE l NOLOGIN; ALTER TABLE zg.account ADD COLUMN IF NOT EXISTS camp_periods integer[] DEFAULT '{}'")
    for migration in ['admin_association_membership','admin_camp_groups']:
        db.execute(Path('migrations/shared/'+migration+'.sql').read_text())
    migrate_auth()
    db.execute(
        "INSERT INTO "
        "admin_auth.admin_account(admin_account_id,account,name,password_hash,role) "
        "VALUES(%s,'b2root','验证管理员',%s,'super_admin')",
        (uuid.uuid4(),password_hasher.hash('isolated-batch2-only')))
    os.environ.update(
        AUTH_ORIGINS=os.environ['BATCH2_ORIGIN'],ADMIN_MEMBER_WRITE_ENABLED='true',
        ADMIN_APPOINTMENT_WRITE_ENABLED='true')
    for k in ['LEARNING_DATABASE_URL','ADMIN_MEMBER_WRITE_DATABASE_URL',
        'ADMIN_APPOINTMENT_WRITE_DATABASE_URL']:
        os.environ[k]=os.environ['DATABASE_URL']
    app=FastAPI();app.state.settings=Settings(_env_file=None)
    for r in [auth,members,admins,appointments]:app.include_router(r)
    sock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen(64)
    server=uvicorn.Server(uvicorn.Config(app,log_level='error',access_log=False))
    threading.Thread(target=lambda: (sys.stdin.read(),setattr(server,'should_exit',True)),daemon=True).start()
    print('PORT='+str(sock.getsockname()[1]),flush=True);server.run(sockets=[sock])
run_isolated(start)
`;

test('真实 API：保存资料、刷新、成员编辑与培训、任命及撤任', async ({ page, baseURL }) => {
    test.setTimeout(90000);
    page.setDefaultTimeout(8000);
    const api = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    const proc = spawn(api + '/.venv/bin/python', ['-u', '-c', fixture], {
        cwd: api,
        env: { ...process.env, BATCH2_ORIGIN: baseURL! },
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = new Promise<void>((done) => proc.once('exit', () => done()));
    try {
        const port = await new Promise<string>((done, fail) => {
            proc.once('exit', (code) => fail(new Error('临时 API 提前退出 ' + code)));
            createInterface({ input: proc.stdout }).on('line', (line) => {
                if (/^PORT=\d+$/.test(line)) done(line.slice(5));
            });
        });
        const target = 'http://127.0.0.1:' + port;
        // 所有业务数据和状态码均来自独占的真实 HTTP 服务，保留浏览器同源 Cookie。
        await page.route('**/api/auth/**', async (route) => {
            const url = new URL(route.request().url());
            const response = await route.fetch({ url: target + url.pathname + url.search });
            await route.fulfill({ response });
        });
        const result = await page.request.post(target + '/api/auth/login', {
            headers: { Origin: baseURL! },
            data: { account: 'b2root', password: 'isolated-batch2-only' },
        });
        expect(result.status()).toBe(200);
        await page.goto('/settings');
        const name = page.getByRole('textbox', { name: '姓名', exact: true });
        await name.fill('已修改管理员');
        await page.getByRole('button', { name: '保存资料' }).click();
        await expect(name).toHaveValue('已修改管理员');
        await expect(page.getByText('资料已保存')).toBeVisible();
        await page.reload();
        await expect(name).toHaveValue('已修改管理员');
        await page.goto('/people/members');
        const row = page.getByRole('row').filter({ hasText: 'batch2member' });
        const headers = page.getByRole('columnheader');
        await expect(headers).toHaveText([
            '',
            '姓名／账号',
            /学校/,
            '年级',
            '部门',
            /身份/,
            '协会状态',
            /培训状态/,
            '操作',
        ]);
        const cells = row.getByRole('cell');
        await expect(cells.nth(1)).toContainText('验证成员');
        await expect(cells.nth(1)).toContainText('batch2member');
        await expect(cells.nth(2)).toHaveText('甲校');
        await expect(cells.nth(3)).toHaveText('2026');
        await expect(cells.nth(4)).toHaveText('部门');
        await expect(cells.nth(5)).toHaveText('学员');
        await expect(cells.nth(6)).toHaveText('在会');
        await expect(cells.nth(7)).toHaveText(/培训中|正在培训/);
        await row.getByRole('button', { name: '查看详情' }).click();
        await page.getByRole('dialog').getByRole('button', { name: '编辑资料' }).click();
        await page.getByLabel('院校', { exact: true }).fill('乙校');
        const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/members/m1'));
        await page.getByRole('button', { name: '保存资料' }).click();
        expect((await saved).ok()).toBeTruthy();
        await expect(page.getByRole('dialog')).toContainText('乙校');
        await page.keyboard.press('Escape');
        await expect(row).toContainText('乙校');
        await row.getByRole('checkbox').check();
        await page.getByRole('row').filter({ hasText: 'inactive-member' }).getByRole('checkbox').check();
        await page.getByRole('button', { name: '批量调整培训状态' }).click();
        await page.getByRole('button', { name: '确认提交' }).click();
        await expect(page.getByText(/m1：已更新|m1：无需修改/)).toBeVisible();
        await expect(page.getByText(/m2：无当前学员任期/)).toBeVisible();
        const retry = page.waitForRequest((request) => request.url().endsWith('/members/training-status-changes'));
        await page.getByRole('button', { name: '仅重试失败项' }).click();
        expect((await retry).postDataJSON().account_ids).toEqual(['m2']);
        await expect(page.getByText('m2：无当前学员任期', { exact: true })).toBeVisible();
        await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
        await row.getByRole('button', { name: '查看详情' }).click();
        await expect(page.getByRole('dialog').getByRole('button', { name: '任命管理员' })).toHaveCount(0);
        // 仅验证旧版独占任命库的兼容入口，5175 独立账号另行回归。
        await page.goto('/people/admins');
        await page.getByRole('button', { name: '任命管理员' }).click();
        await page.getByRole('button', { name: '选择 验证成员 batch2member' }).click();
        const appointment = page.waitForResponse(
            (r) => r.request().method() === 'POST' && r.url().endsWith('/admin-appointments'),
        );
        await page.getByLabel('初始口令').fill('batch2-test-member-only');
        await page.getByRole('button', { name: '确认提交' }).click();
        expect((await appointment).ok()).toBeTruthy();
        await expect(page.getByText('已开通普通后台管理员账号。')).toBeVisible();
        await page.goto('/people/admins');
        const admin = page.getByRole('row').filter({ hasText: 'batch2member' });
        await expect(admin).toBeVisible();
        const search = page.getByRole('searchbox', { name: '搜索姓名或账号' });

        await search.fill('验证成员');
        await search.press('Enter');
        await expect(page.getByText(/筛选结果 1 人/)).toBeVisible();
        await expect(admin).toBeVisible();
        await search.fill('未命中');
        await search.press('Enter');
        await expect(page.getByText(/筛选结果 0 人/)).toBeVisible();
        await expect(admin).toHaveCount(0);
        await page.getByRole('button', { name: '清空筛选' }).click();
        await expect(search).toHaveValue('');
        await expect(admin).toBeVisible();
        await expect(search).toBeVisible();
        await admin.getByRole('button', { name: '取消任命' }).click();
        const activeReadback = page.waitForResponse((response) => {
            const url = new URL(response.url());

            return (
                response.request().method() === 'GET' &&
                url.pathname === '/api/auth/admin-accounts' &&
                url.searchParams.get('status') === 'active'
            );
        });
        await page.getByRole('button', { name: '确认提交' }).click();
        await expect(page.getByText('后台身份已撤任。')).toBeVisible();
        const activeList = await activeReadback;

        expect(activeList.ok()).toBe(true);
        expect((await activeList.json())['items'].map((item) => item['account'])).not.toContain('batch2member');
        await expect(admin).toHaveCount(0);
        await page.goto('/people/admins?status=disabled');
        await expect(admin).toContainText('已停用');
    } finally {
        proc.stdin.end();
        await exited;
    }
});
