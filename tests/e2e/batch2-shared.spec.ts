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
    if not db.info.host.startswith('/tmp/zg-regression-') or db.info.user != 'regression_owner':
        raise RuntimeError('需要独占测试数据库')
    from member_account_term_postgres import load_term_fixture
    from pathlib import Path
    load_term_fixture(db)
    db.execute("""CREATE SCHEMA admin_auth; CREATE ROLE admin_login; CREATE ROLE member_account_import_writer LOGIN;
        CREATE ROLE password_reset_writer LOGIN;
        CREATE TABLE zg.admin_account(admin_account_id text PRIMARY KEY,account text UNIQUE,name text,
            role text,password_hash text);
        CREATE VIEW zg.member_identity AS SELECT account_id,(personal).school AS school,
        (personal).engineer_level AS engineer_level,'部门'::text AS department FROM zg.account;""")
    migrate_auth()
    db.execute("CREATE ROLE l NOLOGIN; ALTER TABLE zg.account ADD COLUMN IF NOT EXISTS camp_periods integer[] DEFAULT '{}'")
    for migration in ['admin_association_membership','admin_camp_groups']:
        db.execute(Path('migrations/shared/'+migration+'.sql').read_text())
    db.execute("GRANT SELECT, INSERT ON zg.admin_association_membership TO member_account_import_writer")
    db.execute("""ALTER TABLE zg.admin_account
        ADD COLUMN IF NOT EXISTS role_version bigint NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS disabled_at timestamptz,
        ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
        ALTER TABLE admin_auth.shared_admin_session ADD COLUMN IF NOT EXISTS role_version bigint NOT NULL DEFAULT 1""")

    for file in ['member_account_username_unique','member_account_imports','member_import_camp','password_reset',
        'admin_library_folders','admin_library']:
        db.execute(Path('migrations/shared/'+file+'.sql').read_text())
    # 第 48 项管理员独立写连接和版本触发器，仅在独占 PG 中装配。
    db.execute("""
    ALTER TABLE zg.admin_account ADD COLUMN role_changed_at timestamptz;
CREATE TABLE zg.admin_account_audit (
 audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor_id text NOT NULL, target_id text NOT NULL, action text NOT NULL,
 previous_role text, new_role text, previous_disabled boolean, current_disabled boolean,
 request_id text NOT NULL, outcome text NOT NULL CHECK (outcome IN ('success','denied','failure')),
 UNIQUE(request_id,target_id,action)
);
CREATE FUNCTION zg.admin_account_version_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NEW.role IS DISTINCT FROM OLD.role THEN NEW.role_changed_at := clock_timestamp(); END IF;
 IF NEW.role IS DISTINCT FROM OLD.role OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at
 OR NEW.password_hash IS DISTINCT FROM OLD.password_hash OR NEW.must_change_password IS DISTINCT FROM OLD.must_change_password THEN
   NEW.role_version := OLD.role_version + 1;
 ELSIF NEW.role_version < OLD.role_version THEN
   RAISE EXCEPTION 'account version cannot decrease';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER admin_account_version BEFORE UPDATE ON zg.admin_account
 FOR EACH ROW EXECUTE FUNCTION zg.admin_account_version_guard();
    CREATE ROLE test_admin_reset LOGIN;
    GRANT USAGE ON SCHEMA zg TO test_admin_reset;
    GRANT SELECT(admin_account_id,role,disabled_at,role_version,must_change_password,password_reset_attempts,
                 password_reset_expires_at,password_hash),
          UPDATE(password_hash,password_reset_expires_at,password_reset_attempts,must_change_password)
          ON zg.admin_account TO test_admin_reset;
    GRANT INSERT ON zg.admin_account_audit TO test_admin_reset;
    """)
    hashed=password_hasher.hash('isolated-batch2-only')
    for login,role in [('b2root','super_admin'),('batch2staff','admin')]:
        db.execute(
            'INSERT INTO zg.admin_account(admin_account_id,account,name,role,password_hash) '
            'VALUES(%s,%s,%s,%s,%s)',
            (login,login,login,role,hashed))
    # 先核对测试会话与授权依赖，避免在首个业务按钮上等待超时。
    db.execute('SELECT role_version,disabled_at,must_change_password FROM zg.admin_account LIMIT 0')
    db.execute('SELECT role_version FROM admin_auth.shared_admin_session LIMIT 0')
    db.execute('SELECT account_id FROM zg.member_identity LIMIT 0')
    privileges=db.execute("""SELECT
        has_column_privilege('test_admin_reset','zg.admin_account','password_hash','UPDATE'),
        has_table_privilege('test_admin_reset','zg.admin_account_audit','INSERT'),
        has_column_privilege('member_account_import_writer','zg.account','camp_periods','INSERT')""").fetchone()
    if not all(privileges):
        raise RuntimeError('临时库开户或密码重置授权不完整')
    link=os.environ['DATABASE_URL'];os.environ.update(AUTH_MODE='shared',AUTH_ORIGINS=os.environ['BATCH2_ORIGIN'],
        SHARED_AUTH_DATABASE_URL=link,
        LEARNING_DATABASE_URL=link,ADMIN_LIBRARY_WRITE_ENABLED='true',ADMIN_LIBRARY_WRITE_DATABASE_URL=link,
        ADMIN_PASSWORD_RESET_ENABLED='true',
        ADMIN_PASSWORD_RESET_DATABASE_URL=link.replace('regression_owner@','test_admin_reset@'),
        PASSWORD_RESET_ENABLED='true',
        PASSWORD_RESET_DATABASE_URL=link.replace('regression_owner@','password_reset_writer@'),
        ADMIN_MEMBER_ACCOUNT_IMPORT_ENABLED='true',
        ADMIN_MEMBER_ACCOUNT_IMPORT_DATABASE_URL=link.replace('regression_owner@','member_account_import_writer@'))
    from app.main import app
    app.state.settings=Settings(_env_file=None)
    sock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen(64)
    server=uvicorn.Server(uvicorn.Config(app,log_level='error',access_log=False))
    threading.Thread(target=lambda: (sys.stdin.read(),setattr(server,'should_exit',True)),daemon=True).start()
    print('PORT='+str(sock.getsockname()[1]),flush=True);server.run(sockets=[sock])
run_isolated(start)
`;

test.use({ trace: 'off' });

test('共享认证真实 API：开户、多页筛选、头像与 P01 首次改密', async ({ page, baseURL }) => {
    test.setTimeout(90000);
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 1600, height: 900 });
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
            // 临时开户库不包含概览依赖，截图使用同一份合成开户名单的汇总。
            if (url.pathname === '/api/auth/overview') {
                await route.fulfill({ json: { members: 22, schools: 2, active_assistants: 0 } });
                return;
            }
            const response = await route.fetch({
                url: target + url.pathname + url.search,
                maxRetries: 2,
            });
            try {
                await route.fulfill({ response });
            } catch (reason) {
                // 页面导航会取消上一页面的请求。
                if (!String(reason).includes('Route is already handled') && !page.isClosed()) throw reason;
            }
        });
        const result = await page.request.post(target + '/api/auth/login', {
            headers: { Origin: baseURL! },
            data: { account: 'b2root', password: 'isolated-batch2-only' },
        });
        expect(result.status()).toBe(200);
        const me = await page.request.get(target + '/api/auth/me');
        expect(me.status()).toBe(200);
        expect(await me.json()).toMatchObject({
            role: 'super_admin',
            write_capabilities: { password_reset_admin: true },
        });
        const directory = await page.request.get(target + '/api/auth/members?limit=1&offset=0');
        expect(directory.status()).toBe(200);
        await page.goto('/people/members');
        await page.getByRole('button', { name: '生成账号' }).click();
        const lines = Array.from({ length: 22 }, (_, index) =>
            ['学员' + index, index < 21 ? '甲校' : '乙校', '工程', '2026', String(index + 1).padStart(4, '0')].join(
                '\t',
            ),
        );
        await expect(page.getByRole('button', { name: '预览名单' })).toBeDisabled();
        await page.getByRole('button', { name: '查看名单模板' }).click();
        const template = page.getByRole('dialog', { name: '名单模板' });

        await expect(template.getByRole('columnheader', { name: '学号' })).toBeVisible();
        const downloadPromise = page.waitForEvent('download');
        await template.getByRole('link', { name: '下载名单模板' }).click();
        const download = await downloadPromise;

        expect(download.suggestedFilename()).toBe('成员名单模板.tsv');
        const { readFile } = await import('node:fs/promises');
        expect(await readFile((await download.path())!, 'utf8')).toBe(
            '示例姓名\t示例院校\t示例专业\t2026级\t0001\tdemo01\n',
        );
        await page.keyboard.press('Escape');
        const box = page.getByLabel('开户名单');
        await box.fill(lines[0] + '\n' + lines[0]);
        await page.getByRole('button', { name: '预览名单' }).click();
        await expect(page.getByRole('button', { name: '确认开户' })).toBeDisabled();
        await page.getByRole('button', { name: '上一步' }).click();
        const [fileChooser] = await Promise.all([
            page.waitForEvent('filechooser'),
            page.getByRole('button', { name: /选择文件$/ }).click(),
        ]);
        const contents = [...lines, '\t乙校\t工程\t2026\t9999'].join('\r\n');

        await fileChooser.setFiles({ name: '隔离名单.tsv', mimeType: 'text/plain', buffer: Buffer.from(contents) });
        await expect(page.getByText('已读取 隔离名单.tsv')).toBeVisible();
        await expect(box).toHaveValue(contents.replaceAll('\r\n', '\n'));
        await page.getByRole('button', { name: '预览名单' }).click();
        const confirmation = page.getByRole('button', { name: '确认开户' });
        const nameInput = page.getByLabel('第 23 行姓名');
        const summary = page.getByRole('status').filter({ hasText: /共 23 行/ });

        await expect(summary).toHaveText(/通过 22 行 · 异常 1 行 · 待校验 0 行/);
        await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
        await expect(nameInput).toHaveAccessibleDescription('内容为空或格式无效');
        await expect(page.getByLabel('第 23 行学号')).not.toHaveAttribute('aria-invalid', 'true');
        await nameInput.fill('待处理样例');
        await expect(summary).toHaveText(/通过 0 行 · 异常 0 行 · 待校验 23 行/);
        await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
        await expect(confirmation).toBeDisabled();
        await nameInput.clear();
        await page.getByRole('button', { name: '重新校验' }).click();
        await expect(summary).toHaveText(/通过 22 行 · 异常 1 行 · 待校验 0 行/);
        await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
        await confirmation.click();
        const review = page.getByRole('dialog', { name: '核对账号生成名单' });
        const submit = review.getByRole('button', { name: /确认生成\s*22\s*个账号/ });
        const accounts = review.getByRole('table', { name: '待生成账号' });

        await expect(review).toContainText('生成 22 个成员账号，跳过 1 行');
        await expect(accounts.getByRole('row')).toHaveCount(23);
        await expect(accounts.getByRole('row', { name: /0001.*学员0.*待生成/ })).toBeVisible();
        await expect(review.getByRole('region', { name: '本次跳过' })).toContainText('学号 9999');
        await expect(submit).toBeDisabled();
        await review.getByRole('checkbox', { name: /确认跳过异常行/ }).check();
        await review.getByRole('button', { name: '返回修改' }).click();
        await expect(summary).toHaveText(/通过 22 行 · 异常 1 行/);
        await confirmation.click();
        await expect(submit).toBeDisabled();
        await review.getByRole('checkbox', { name: /确认跳过异常行/ }).check();
        await submit.click();
        await expect(page.getByText(/开户回执/)).toBeVisible({ timeout: 30000 });
        await expect(page.getByRole('columnheader', { name: '预览行号' })).toBeVisible();
        await expect(page.getByRole('row', { name: /^22 0022 已创建/ })).toBeVisible();
        await page.getByRole('button', { name: '修正跳过的行' }).click();
        await expect(page.getByLabel('第 1 行学号')).toHaveValue('9999');
        await page.getByRole('button', { name: /返回协会成员管理/ }).click();
        const rows = page.locator('.member-list-card tbody tr[data-row-key]');
        await expect(rows).toHaveCount(20);
        const screenshot = process.env['BATCH2_MEMBER_SCREENSHOT'];
        if (screenshot) await page.screenshot({ path: screenshot, animations: 'disabled' });
        await page.getByRole('button', { name: '年级筛选' }).click();
        await expect(page.getByRole('combobox', { name: '年级筛选' })).toBeVisible();
        await page.getByRole('button', { name: '年级筛选' }).click();
        const filterButton = page.getByRole('button', { name: '学校筛选' });
        await filterButton.click();
        const filter = page.getByRole('combobox', { name: '学校筛选' });
        await filter.fill('甲校');
        await filter.press('Enter');
        await expect(filterButton).toHaveAttribute('aria-pressed', 'true');
        await filterButton.click();
        await expect(rows).toHaveCount(20);
        await page.getByRole('button', { name: '下一页' }).click();
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText('甲校');
        await expect(page.locator('.member-list-count')).toHaveText('筛选结果 21 人');
        await rows.getByRole('button', { name: '重置密码', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveAccessibleName('确认重置密码');
        await page.getByRole('button', { name: '确认重置' }).click();
        await expect(page.getByText(/^\d{6}$/)).toBeVisible();
        await page.getByRole('button', { name: /^完\s*成$/ }).click();
        await expect(page.getByText(/^\d{6}$/)).toHaveCount(0);
        const search = page.getByRole('searchbox', { name: '搜索姓名或账号' });
        await search.fill('学员21');
        await search.press('Enter');
        await expect(rows).toHaveCount(0);
        await page.getByRole('button', { name: '清空筛选' }).click();
        await expect(search).toHaveValue('');
        await expect(filterButton).toHaveAttribute('aria-pressed', 'false');
        await expect(rows).toHaveCount(20);
        const memberId = await rows.first().getAttribute('data-row-key');
        const learningPath = '/api/auth/learning/progress/students/' + encodeURIComponent(memberId!);
        await page.route('**' + learningPath, (route) =>
            route.fulfill({
                json: {
                    id: memberId,
                    name: '合成测试学员',
                    courses: [],
                    events: [],
                    badges: [],
                },
            }),
        );
        const learning = page.waitForResponse((response) => new URL(response.url()).pathname === learningPath);
        await rows.first().getByRole('link', { name: '学习详情' }).click();
        expect((await learning).ok()).toBeTruthy();
        await expect(page.getByRole('heading', { name: '学员学习详情' })).toBeVisible();
        await expect(page.getByText('合成测试学员')).toBeVisible();
        await page.goto('/settings');
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9l4p8AAAAASUVORK5CYII=',
            'base64',
        );
        await page.getByLabel('头像图片').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png });
        const response = page.waitForResponse(
            (res) => res.url().endsWith('/api/auth/library/files') && res.request().method() === 'POST',
        );
        await page.getByRole('button', { name: '保存资料' }).click();
        const upload = await response;
        expect(upload.ok()).toBeTruthy();
        const id = (await upload.json()).file_id;
        await expect(page.getByText('资料已保存')).toBeVisible();
        await page.reload();
        const avatar = page.locator('img[src*="' + id + '"]').first();
        await expect(avatar).toBeVisible();
        await expect
            .poll(() => avatar.evaluate((image) => (image as HTMLImageElement).naturalWidth))
            .toBeGreaterThan(0);
        await page.goto('/people/admins');
        await page
            .getByRole('row')
            .filter({ hasText: 'batch2staff' })
            .getByRole('button', { name: '账号详情' })
            .click();
        const resetRequests: string[] = [];
        const changeRequests: string[] = [];
        page.on('request', (request) => {
            if (request.method() !== 'POST') return;
            const path = new URL(request.url()).pathname;

            if (path.endsWith('/password-reset')) resetRequests.push(path);
            if (path === '/api/auth/password-change') changeRequests.push(path);
        });
        const reset = page.getByRole('dialog').getByRole('button', { name: '重置密码', exact: true });
        const resetConfirmation = page.getByRole('dialog', { name: '确认重置密码' });

        await reset.click();
        await resetConfirmation.getByRole('button', { name: '返回详情' }).click();
        await expect(reset).toBeVisible();
        expect(resetRequests).toHaveLength(0);
        await reset.click();
        await resetConfirmation.getByRole('button', { name: '确认重置' }).click();
        const secret = await page.getByText(/^\d{6}$/).innerText();
        await page.getByRole('button', { name: /^完\s*成$/ }).click();
        await page.context().clearCookies();
        await page.goto('/login');
        await page.getByLabel('管理员账号').fill('batch2staff');
        await page.getByLabel('密码', { exact: true }).fill(secret);
        await page.getByRole('button', { name: /^登\s*录$/ }).click();
        await expect(page.getByRole('heading', { name: '设置新密码' })).toBeVisible();
        await page.getByLabel('新密码', { exact: true }).fill('updated-isolated-pass');
        await page.getByLabel('确认新密码').fill('different-isolated-pass');
        await page.getByRole('button', { name: '修改密码' }).click();
        await expect(page.getByText('两次输入的密码不一致')).toBeVisible();
        expect(changeRequests).toHaveLength(0);
        await page.getByLabel('确认新密码').fill('updated-isolated-pass');
        await page.getByRole('button', { name: '修改密码' }).click();
        await expect(page.getByText('密码已修改，请使用新密码登录。')).toBeVisible();
        expect(resetRequests).toHaveLength(1);
        expect(changeRequests).toHaveLength(1);
        const account = page.getByLabel('管理员账号');
        const password = page.getByLabel('密码', { exact: true });
        const remember = page.getByRole('checkbox', { name: '记住账号' });
        const submitLogin = page.getByRole('button', { name: /^登\s*录$/ });
        const rememberedKey = 'szumiee.admin.remembered-account';

        await account.fill('batch2staff');
        await password.fill(secret);
        await remember.check();
        const denied = page.waitForResponse('**/api/auth/login');
        await submitLogin.click();
        expect((await denied).status()).toBe(401);
        await expect(page.getByText('后台账号或密码不正确，或账号已注销')).toBeVisible();
        expect(await page.evaluate((key) => localStorage.getItem(key), rememberedKey)).toBeNull();

        await password.fill('updated-isolated-pass');
        await submitLogin.click();
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(page.getByRole('button', { name: '管理员账号菜单' })).toContainText('batch2staff');

        await page.goto('/settings');
        await page.getByRole('button', { name: '退出账号' }).click();
        const logout = page.waitForResponse('**/api/auth/logout');
        await page.getByRole('dialog', { name: '退出后台' }).getByRole('button', { name: '确认退出' }).click();
        expect((await logout).ok()).toBeTruthy();
        await expect(page).toHaveURL(/\/login$/);
        await page.goto('/dashboard');
        await expect(page).toHaveURL(/\/login$/);
        await expect(account).toHaveValue('batch2staff');
        await expect(password).toHaveValue('');
        await expect(remember).toBeChecked();
        expect(await page.evaluate((key) => localStorage.getItem(key), rememberedKey)).toBe('batch2staff');
        const loginScreenshot = process.env['V104_LOGIN_SCREENSHOT'];
        if (loginScreenshot) await page.screenshot({ path: loginScreenshot, animations: 'disabled' });

        await remember.uncheck();
        await page.reload();
        await expect(account).toHaveValue('');
        await expect(password).toHaveValue('');
        await expect(remember).not.toBeChecked();
        await page.goto('about:blank');
    } finally {
        if (!page.isClosed()) await page.unrouteAll({ behavior: 'wait' });
        proc.stdin.end();
        await exited;
    }
});
