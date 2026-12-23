// 使用独占 PostgreSQL、真实 FastAPI 和浏览器验收认定、证书模板与徽章操作。
import { expect, test, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const certificateId = '00000000-0000-4000-a000-000000000009';
const templateRootId = '00000000-0000-4000-a000-000000000026';
const templateFolderId = '00000000-0000-4000-a000-000000000027';
const python = String.raw`import os, sys, socket, threading, tempfile
from pathlib import Path
sys.path.insert(0, 'tests')
from postgres_fixture import ROOT, run_isolated
import manual_awards_postgres as manual
import engagement_cross_end_postgres as badge
from app.certification.commands import router as reviews
from app.certification.manual_award_batches import router as manual_batches
from app.auth.dependencies import Admin
from app.overview.router import router as overview
from app.library.folder_router import router as library_folders
from app.library.router import router as library_files
from fastapi import FastAPI
import uvicorn

def serve(app):
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    sock.listen(16)
    server = uvicorn.Server(uvicorn.Config(app, log_level='error', access_log=False))
    def stop():
        sys.stdin.read()
        server.should_exit = True
    threading.Thread(target=stop, daemon=True).start()
    print('READY', sock.getsockname()[1], flush=True)
    server.run(sockets=[sock])

def certification(db):
    if not db.info.host.startswith('/tmp/zg-regression-') or db.info.user != 'regression_owner':
        raise RuntimeError('需要独占测试数据库')
    manual.fixture(db)
    db.execute("""ALTER TABLE zg.admin_account
        ADD COLUMN IF NOT EXISTS role_version bigint NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS disabled_at timestamptz,
        ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
        ALTER TABLE admin_auth.shared_admin_session ADD COLUMN IF NOT EXISTS role_version bigint NOT NULL DEFAULT 1""")

    for migration in ('admin_library_folders.sql', 'admin_library.sql'):
        db.execute((ROOT / 'migrations/shared' / migration).read_text(encoding='utf-8'))
    db.execute('INSERT INTO zg.admin_library_folder (folder_id, parent_id, kind, name) VALUES '
               '(%s, NULL, %s, %s), (%s, %s, %s, %s)',
               (sys.argv[3], 'association', '协会资料', sys.argv[4], sys.argv[3], 'association', '证书模板'))
    db.execute('GRANT SELECT, UPDATE ON zg.admin_library_folder TO course_writer')
    db.execute('GRANT SELECT, INSERT ON zg.admin_library_file, zg.admin_library_file_version TO course_writer')
    db.execute('GRANT SELECT ON zg.admin_library_file_reference TO course_writer')
    os.environ.update(ADMIN_LIBRARY_WRITE_ENABLED='true',
                      ADMIN_LIBRARY_WRITE_DATABASE_URL=os.environ['LEARNING_DATABASE_URL'])
    db.execute("ALTER TYPE zg.personal ADD ATTRIBUTE training_status text")
    db.execute("UPDATE zg.account SET personal.training_status='培训中' WHERE account_id='s1'")
    db.execute((ROOT / 'migrations/shared/admin_manual_certification_award_batches.sql').read_text())
    db.execute('GRANT SELECT, INSERT ON zg.admin_manual_certification_award_batch, '
               'zg.admin_manual_certification_award_batch_item TO course_writer')
    db.execute('GRANT UPDATE (ended_at) ON zg.account_term TO course_writer')
    db.execute("CREATE TABLE zg.member_identity AS SELECT account_id, (personal).school AS school FROM zg.account")
    db.execute("CREATE TABLE zg.account_certifications(account_id text, level text, granted boolean)")
    db.execute("INSERT INTO zg.account_certifications VALUES ('s1','初阶',true), ('s1','初阶',true), "
               "('s2','初阶',false), ('s2','中阶',true)")
    db.execute('GRANT SELECT ON zg.member_identity, zg.account_certifications TO course_writer')
    db.execute((ROOT / 'migrations/shared/admin_certification_audit.sql').read_text())
    db.execute('GRANT SELECT, INSERT ON zg.admin_certification_audit, '
               'zg.admin_manual_certification_award TO course_writer')
    db.execute('GRANT UPDATE ON zg.certification TO course_writer')
    db.execute('CREATE TABLE zg.certification_application_material '
               '(certification_id text, course_id text, submission_id text)')
    db.execute("INSERT INTO zg.certification_application_material VALUES ('ordinary', 'course-1', 'report-1')")
    db.execute('GRANT SELECT ON zg.certification_application_material TO course_writer')
    db.execute("INSERT INTO zg.certification (certification_id,student_id,level,status,submitted_at,minister_id) "
               "VALUES ('return-1','s1','高阶','minister_approved',55,'minister')")
    # 先核对测试会话与授权依赖，避免在首个业务按钮上等待超时。
    db.execute('SELECT role_version,disabled_at,must_change_password FROM zg.admin_account LIMIT 0')
    db.execute('SELECT role_version FROM admin_auth.shared_admin_session LIMIT 0')
    db.execute('SELECT account_id FROM zg.member_identity LIMIT 0')
    if not db.execute("SELECT has_table_privilege('course_writer','zg.certification_application_material','SELECT')").fetchone()[0]:
        raise RuntimeError('临时库缺少认定材料读取权限')
    os.environ.update(CERTIFICATION_WRITE_ENABLED='true', CERTIFICATION_MANUAL_AWARD_WRITE_ENABLED='true',
        CERTIFICATION_DATABASE_URL=os.environ['LEARNING_DATABASE_URL'],
        CERTIFICATION_MANUAL_AWARD_DATABASE_URL=os.environ['LEARNING_DATABASE_URL'])
    with tempfile.TemporaryDirectory() as folder:
        os.environ['CERTIFICATION_PDF_DIRECTORY'] = folder
        manual.stage(Path(folder), {'certificate_id': sys.argv[2], 'account_id': 's1', 'level': '卓越'})
        app = FastAPI()
        app.state.settings = manual.Settings(auth_mode='shared')
        for router in (manual.auth_router, manual.award_router, manual.export_router, manual.read_router, reviews):
            app.include_router(router)
        app.include_router(manual_batches, prefix='/api/auth/certification')
        app.include_router(overview)

        # 候选名单由成员模块提供，此处用夹具验证真实认定写入及导出。
        @app.get('/api/auth/members')
        def members(admin: Admin):
            return {'items': [member('s1', admin)], 'next_offset': None}

        @app.get('/api/auth/members/{account_id}')
        def member(account_id: str, admin: Admin):
            level, = db.execute('SELECT (personal).engineer_level FROM zg.account WHERE account_id=%s',
                                (account_id,)).fetchone()
            return {'account_id': account_id, 'username': account_id, 'name': '学员甲', 'school': '甲校',
                    'roles': ['student'], 'training_status': 'active', 'engineer_level': level}
        app.include_router(library_folders)
        app.include_router(library_files)
        @app.post('/fixture/disable-statistics')
        def disable_statistics():
            db.execute('REVOKE SELECT ON zg.account_certifications FROM course_writer')
            return {'disabled': True}
        # 仅测试进程可控制的固定夹具记录，模拟另一端完成初审。
        @app.post('/fixture/restore')
        def restore():
            db.execute("UPDATE zg.certification SET status='minister_approved' WHERE certification_id='return-1'")
            return {'restored': True}
        @app.post('/fixture/invalidate')
        def invalidate():
            db.execute("UPDATE zg.certification SET status='submitted' WHERE certification_id='return-1'")
            return {'changed': True}
        serve(app)

class Finished(Exception):
    pass

def badges(db):
    original = badge.request
    def connect(app, method, path, expected, **kwargs):
        if path == '/api/auth/badges' and method == 'POST' and expected == 201:
            from app.library.router import router as library
            app.include_router(library)
            os.environ.update(
                ADMIN_LIBRARY_WRITE_ENABLED='true', ADMIN_LIBRARY_WRITE_DATABASE_URL=os.environ['DATABASE_URL'])
            @app.get('/api/auth/me')
            def identity():
                return {
                    'id': 'admin_A', 'role': 'admin', 'name': '隔离管理员',
                    'write_capabilities': { 'business_admin': True, 'badge_write': True, 'library_file_write': True},
                }
            @app.get('/api/auth/members')
            def members():
                rows = db.execute(
                    "SELECT account_id FROM zg.account WHERE account_id IN ('u1','u2') ORDER BY 1").fetchall()
                return {'items':[{'account_id':r[0], 'name':'测试成员', 'username':r[0]} for r in rows], 'next_offset':None}
            serve(app)
            raise Finished()
        return original(app, method, path, expected, **kwargs)
    badge.request = connect
    try:
        badge.scenario(db)
    except Finished:
        pass

run_isolated(certification if sys.argv[1] == 'cert' else badges)
`;

async function withServer(page: Page, mode: string, exercise: (base: string) => Promise<void>) {
    const cwd = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    const args = ['-u', '-c', python, mode, certificateId, templateRootId, templateFolderId];
    const child = spawn(cwd + '/.venv/bin/python', args, { cwd });
    let diagnostics = '';
    child.stderr.on('data', (chunk) => {
        diagnostics += chunk;
    });
    const ended = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    try {
        let port = '';
        for await (const line of lines) {
            if (line.startsWith('READY ')) {
                port = line.slice(6);
                break;
            }
        }
        if (!port) throw new Error(diagnostics);
        const base = 'http://127.0.0.1:' + port;
        const api = page.context().request;
        const origin = 'http://127.0.0.1:5173';
        if (mode === 'cert') {
            const login = await api.post(base + '/api/auth/login', {
                headers: { origin },
                data: { account: 'issuer', password: 'test-only-password' },
            });
            expect(login.status()).toBe(200);
            const me = await api.get(base + '/api/auth/me');
            expect(me.status()).toBe(200);
            expect(await me.json()).toMatchObject({ role: 'admin' });
            expect((await api.get(base + '/api/auth/certification/applications?limit=1')).status()).toBe(200);
        }
        await page.route('**/api/**', async (route) => {
            const address = new URL(route.request().url());
            const response = await route.fetch({
                url: base + address.pathname + address.search,
                headers: { ...route.request().headers(), origin },
            });
            await route.fulfill({ response });
        });
        await exercise(base);
    } finally {
        child.stdin.end();
        await ended;
    }
}

test('认定申请、独立人工授级与证书导出连接真实隔离接口', async ({ page }) => {
    test.setTimeout(90000);
    await withServer(page, 'cert', async () => {
        page.setDefaultTimeout(9000);
        await page.goto('/certifications?level=高阶');
        await page.getByRole('button', { name: '等级筛选' }).click();
        await expect(page.getByRole('tooltip')).toContainText('高阶');
        await page.getByRole('button', { name: '等级筛选' }).click();
        const row = page.getByRole('row').filter({ has: page.getByLabel('选择申请 ordinary', { exact: true }) });
        await row.getByRole('button', { name: '查看申请' }).click();
        const detail = page.getByRole('region', { name: '认定申请详情' });
        const returnToList = detail.getByRole('button', { name: '返回申请列表' });
        await expect(detail).toContainText('学员甲');
        const materials = detail.getByRole('table', { name: '本次申请的课程与大作业汇报' });
        await expect(materials.getByRole('columnheader')).toHaveText([
            '课程',
            '学习完成情况',
            '汇报结果',
            '汇报审核助教',
            '授课助教',
            '课程达标',
        ]);
        const course = materials.getByRole('rowheader');
        await expect(course).toContainText('课程编号 course-1');
        await expect(course).toContainText('作业提交编号 report-1');
        await expect(materials.getByRole('cell', { name: '—', exact: true })).toHaveCount(5);
        await returnToList.click();
        expect(new URL(page.url()).searchParams.get('level')).toBe('高阶');
        await row.getByRole('checkbox').check();
        await page.getByRole('button', { name: '批量确认' }).click();
        await page.getByRole('button', { name: '最终确认', exact: true }).click();
        await expect(page.getByText('ordinary · 待签发')).toBeVisible();
        const back = page.getByRole('row').filter({ has: page.getByLabel('选择申请 return-1', { exact: true }) });
        await back.getByRole('button', { name: '查看申请' }).click();
        await page.getByRole('button', { name: '退回补充', exact: true }).click();
        await page.getByRole('combobox', { name: '补充项' }).selectOption('report');
        await page.getByLabel('补充要求').fill('补充签字');
        await page.getByLabel('审核理由').fill('缺少报告签字');
        await page.getByRole('button', { name: '确认提交' }).click();
        await expect(detail).toContainText('补充签字');
        await expect(detail).toContainText('本次申请暂无课程与作业记录。');
        await expect(detail.getByRole('button', { name: '最终审核' })).toBeDisabled();
        await returnToList.click();
        let awardPosts = 0;
        page.on('request', (request) => {
            if (request.method() === 'POST' && request.url().endsWith('/manual-awards/batch')) awardPosts++;
        });
        await page.getByRole('button', { name: '非审核授级' }).click();
        await expect(page.getByRole('dialog', { name: '非审核授级' })).toBeVisible();
        await page.getByRole('button', { name: '取消', exact: true }).click();
        expect(awardPosts).toBe(0);
        await page.getByRole('button', { name: '非审核授级' }).click();
        await page.getByRole('checkbox', { name: '选择学员 s1', exact: true }).check();
        await page.getByLabel('授予等级').selectOption('卓越');
        const reviewAward = page.getByRole('button', { name: '二次核对对象与等级' });
        const confirmAward = page.getByRole('button', { name: '确认授级', exact: true });
        await reviewAward.click();
        await page.getByLabel('正式证书 UUID（s1）', { exact: true }).fill(certificateId);
        await page.getByLabel('授级证据').fill('隔离评审通过');
        const verifyAward = page.getByRole('button', { name: '核验证书与资格', exact: true });
        await verifyAward.click();
        await expect(page.getByText('证书匹配', { exact: true })).toBeVisible();
        await expect(confirmAward).toBeDisabled();
        await page.getByRole('checkbox', { name: '我已核对对象与等级，并确认授权' }).check();
        await page.getByRole('button', { name: '返回修改' }).click();
        await reviewAward.click();
        await expect(page.getByLabel('授级证据')).toHaveValue('隔离评审通过');
        await verifyAward.click();
        await expect(page.getByText('证书匹配', { exact: true })).toBeVisible();
        await expect(confirmAward).toBeDisabled();
        expect(awardPosts).toBe(0);
        await page.getByRole('checkbox', { name: '我已核对对象与等级，并确认授权' }).check();
        await confirmAward.click();
        await expect(page.getByRole('status').filter({ hasText: '已为 1 名学员授级' })).toBeVisible();
        expect(awardPosts).toBe(1);
        await page.getByRole('tab', { name: '证书管理' }).click();
        await page.getByText('颁发记录', { exact: true }).click();
        await page.getByRole('checkbox', { name: new RegExp(certificateId) }).check();
        const downloading = page.waitForEvent('download');
        await page.getByRole('button', { name: /下载选中证书/ }).click();
        expect(await (await downloading).failure()).toBeNull();
    });
});

test('徽章定义、图标、多人核对和流水连接真实隔离接口', async ({ page }, testInfo) => {
    test.setTimeout(90000);
    await withServer(page, 'badge', async () => {
        page.setDefaultTimeout(9000);
        await page.goto('/badges');
        await page.getByRole('button', { name: /新建徽章/ }).click();
        await page.getByLabel('徽章名称（必填）', { exact: true }).fill('隔离浏览器徽章');
        await page.getByLabel('介绍').fill('完成培训');
        const image = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+' + 'X2ZkAAAAASUVORK5CYII=',
            'base64',
        );
        const uploaded = page.waitForResponse(
            (r) => r.url().endsWith('/api/auth/library/files') && r.request().method() === 'POST',
        );
        await page.getByLabel('徽章图片（必填）', { exact: true }).setInputFiles({
            name: 'icon.png',
            mimeType: 'image/png',
            buffer: image,
        });
        await page.getByRole('button', { name: /保存(?:徽章|修改|定义)/ }).click();
        const upload = await uploaded;
        expect(upload.status(), await upload.text()).toBe(201);
        const row = page.locator('article').filter({ hasText: '隔离浏览器徽章' });
        await expect(row.getByRole('img')).toHaveAttribute('src', /icon$/);
        const icon = await row.getByRole('img').getAttribute('src');
        const iconBytes = await page.evaluate(
            async (path) => Array.from(new Uint8Array(await (await fetch(path!)).arrayBuffer())),
            icon,
        );
        expect(iconBytes).toEqual(Array.from(image));
        const openRecipients = row.getByRole('button', { name: /颁\s*发/ });
        const recipients = page.getByRole('dialog', { name: '选择徽章接收成员', exact: true });
        const cancel = recipients.getByRole('button', { name: '取消', exact: true });
        const review = page.getByRole('dialog', { name: '核对颁发名单', exact: true });
        const confirm = review.getByRole('button', { name: '确认颁发', exact: true });
        const awardEndpoint = /^\/api\/auth\/badges\/[^/]+\/awards$/;
        let awardPosts = 0;

        page.on('request', (request) => {
            if (request.method() === 'POST' && awardEndpoint.test(new URL(request.url()).pathname)) {
                awardPosts++;
            }
        });
        await openRecipients.click();
        await expect(recipients).toBeVisible();
        await expect(recipients.getByText(/已保存徽章定义/)).toBeHidden();
        await expect(recipients.getByRole('searchbox', { name: '搜索成员', exact: true })).toBeVisible();
        await expect(cancel).toBeVisible();
        await recipients.getByRole('checkbox', { name: /\bu1\b/ }).check();
        await expect(recipients.getByText('已选择 1 位成员', { exact: true })).toBeVisible();
        await recipients.getByRole('textbox', { name: '颁发原因', exact: true }).fill('项目完成');
        await page.screenshot({
            path: testInfo.outputPath('figure-3-33-badge-recipients.png'),
            animations: 'disabled',
        });
        await recipients.getByRole('button', { name: '下一步：核对颁发', exact: true }).click();
        await expect(review.getByText('颁发原因：项目完成', { exact: true })).toBeVisible();
        await expect(review.getByRole('button', { name: '返回选择', exact: true })).toBeVisible();
        await expect(confirm).toBeEnabled();
        expect(awardPosts).toBe(0);
        await confirm.click();
        await expect(page.getByText('新颁发 1 人，已获得 0 人')).toBeVisible();
        expect(awardPosts).toBe(1);

        await openRecipients.click();
        const awardedMember = recipients.getByRole('checkbox', { name: /\bu1\b.*已获得/ });

        await expect(awardedMember).toBeDisabled();
        await expect(recipients.getByText('已获得', { exact: true })).toBeVisible();
        await cancel.click();
        await expect(recipients).toBeHidden();
        await row.getByRole('button', { name: /编\s*辑/ }).click();
        await page.getByText('徽章类型、状态与图标来源', { exact: true }).click();
        await page.getByLabel('启用状态').selectOption('disabled');
        await page.getByRole('button', { name: /保存(?:徽章|修改|定义)/ }).click();
        await expect(row.getByRole('button', { name: /颁\s*发/ })).toBeDisabled();
        await page.getByRole('tab', { name: /颁发记录/ }).click();
        const ledger = page.getByRole('article', { name: '颁发记录表' }).getByRole('table');
        const memberAccount = page.getByRole('cell', { name: 'user1', exact: true });
        const awardRow = ledger.getByRole('row').filter({ has: memberAccount });
        const openDetail = awardRow.getByRole('button', { name: '查看颁发详情：隔离浏览器徽章', exact: true });

        await expect(ledger.getByRole('columnheader')).toHaveText([
            '徽章名称',
            '成员姓名',
            '账号',
            '颁发管理员',
            '颁发时间',
        ]);
        await expect(openDetail).toBeVisible();
        await expect(ledger.getByText('项目完成', { exact: true })).toBeHidden();
        await page.screenshot({
            path: testInfo.outputPath('figure-3-34-badge-ledger.png'),
            animations: 'disabled',
        });

        await openDetail.click();
        const detail = page.getByRole('dialog', { name: '颁发详情', exact: true });

        await expect(detail).toBeVisible();
        await expect(detail.getByText('颁发原因', { exact: true })).toBeVisible();
        await expect(detail.getByText('项目完成', { exact: true })).toBeVisible();
    });
});

test('真实 #86 混合回执，重新核对后仅重试失败的申请', async ({ page }) => {
    test.setTimeout(60000);
    await withServer(page, 'cert', async (base) => {
        const endpoint = '/api/auth/certification/reviews';
        await page.goto('/certifications?level=高阶');
        const succeeded = page.getByLabel('选择申请 ordinary', { exact: true });
        const failed = page.getByLabel('选择申请 return-1', { exact: true });
        await succeeded.check();
        await failed.check();
        const start = page.getByRole('button', { name: '批量确认' });
        const submit = page.getByRole('button', { name: '最终确认', exact: true });
        await start.click();
        await expect(submit).toBeEnabled();
        expect((await page.request.post(base + '/fixture/invalidate')).ok()).toBe(true);
        const first = page.waitForResponse((r) => new URL(r.url()).pathname === endpoint);
        await submit.click();
        const mixed = await first;
        expect(mixed.status()).toBe(200);
        const rows = (await mixed.json()).items;
        expect(rows).toEqual([
            expect.objectContaining({ application_id: 'ordinary', status: 'processing' }),
            expect.objectContaining({ application_id: 'return-1', status_code: 409 }),
        ]);
        await expect(page.getByText('return-1 · ' + rows[1].detail)).toBeVisible();
        await expect(succeeded).not.toBeChecked();
        await expect(failed).toBeChecked();
        await expect(start).toBeDisabled();
        expect((await page.request.post(base + '/fixture/restore')).ok()).toBe(true);
        await page.getByRole('button', { name: '重新读取申请状态' }).click();
        await start.click();
        const retry = page.waitForResponse((r) => new URL(r.url()).pathname === endpoint);
        await submit.click();
        const retried = await retry;
        expect(
            retried
                .request()
                .postDataJSON()
                .items.map((i: { application_id: string }) => i['application_id']),
        ).toEqual(['return-1']);
        expect((await retried.json()).items).toEqual([
            expect.objectContaining({ application_id: 'return-1', status: 'processing' }),
        ]);
        await expect(failed).not.toBeChecked();
        await page.reload();
        await expect(succeeded).toBeDisabled();
        await expect(failed).toBeDisabled();
    });
});

test('四级获证人数按账号去重并报告读取失败', async ({ page }) => {
    test.setTimeout(60000);
    await withServer(page, 'cert', async (base) => {
        await page.goto('/certifications?level=高阶');
        const counts = page.getByRole('region', { name: '四级获证人数' });
        for (const [level, count] of Object.entries({ 初阶: 1, 中阶: 1, 高阶: 0, 卓越: 0 })) {
            await expect(counts.getByRole('article', { name: level + '获证人数' })).toContainText(count + ' 人');
        }
        expect((await page.request.post(base + '/fixture/disable-statistics')).ok()).toBe(true);
        await page.reload();
        await expect(counts.getByText('数据暂不可用')).toHaveCount(4);
        await expect(page.getByRole('button', { name: '重试获证统计' })).toBeVisible();
    });
});

test('图 3-26 证书模板可取消、拒绝无效 PDF 并保存到协会资料子目录', async ({ page }) => {
    test.setTimeout(90000);
    await withServer(page, 'cert', async (base) => {
        page.setDefaultTimeout(9000);
        const endpoint = '/api/auth/library/files';
        const filename = 'certificate-template.pdf';
        const pdf = Buffer.from('%PDF-1.7\n% isolated certificate template\n%%EOF\n');
        const title = '隔离浏览器证书模板';
        const description = '认定资料归档说明';
        const pageErrors: Error[] = [];
        let uploadPosts = 0;

        page.on('pageerror', (error) => pageErrors.push(error));
        page.on('request', (request) => {
            if (request.method() === 'POST' && new URL(request.url()).pathname === endpoint) uploadPosts++;
        });
        await page.goto('/certifications?level=高阶');
        const open = page.getByRole('button', { name: '上传证书模板', exact: true });
        const dialog = page.getByRole('dialog', { name: '上传证书模板' });
        const mother = dialog.getByLabel(/^母菜单/);
        const location = dialog.getByLabel(/^保存位置/);
        const file = dialog.getByLabel('本机文件', { exact: true });
        const name = dialog.getByLabel('名称', { exact: true });
        const save = dialog.getByRole('button', { name: '保存资料', exact: true });

        await open.click();
        await dialog.getByLabel('认定等级', { exact: true }).click();
        await page
            .locator('.ant-select-item-option-content')
            .filter({ hasText: /^高阶$/ })
            .click();
        await dialog.getByLabel('适用年度', { exact: true }).fill('2026');
        await dialog.getByLabel('版本号', { exact: true }).fill('1');
        await expect(dialog).toBeVisible();
        await expect(mother).toHaveValue(templateRootId);
        await expect(mother.getByRole('option', { name: '协会资料', exact: true })).toBeAttached();
        await expect(location).toHaveValue(templateRootId);
        await expect(save).toBeDisabled();
        await file.setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: pdf });
        await name.fill('取消的证书模板');
        await expect(save).toBeEnabled();
        await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
        await expect(dialog).toBeHidden();
        expect(uploadPosts).toBe(0);

        await open.click();
        await dialog.getByLabel('认定等级', { exact: true }).click();
        await page
            .locator('.ant-select-item-option-content')
            .filter({ hasText: /^高阶$/ })
            .click();
        await dialog.getByLabel('适用年度', { exact: true }).fill('2026');
        await dialog.getByLabel('版本号', { exact: true }).fill('1');
        await expect(location).toHaveValue(templateRootId);
        await expect(name).toHaveValue('');
        await location.selectOption({ label: '协会资料 / 证书模板' });
        await expect(location).toHaveValue(templateFolderId);
        await file.setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from('invalid PDF') });
        await name.fill(title);
        await dialog.getByRole('textbox', { name: '资料说明（选填）', exact: true }).fill(description);
        const rejected = page.waitForResponse(
            (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === endpoint,
        );
        await save.click();
        expect((await rejected).status()).toBe(415);
        await expect(dialog.getByRole('alert')).toContainText('证书模板仅支持 PDF 文件');
        const emptyLibrary = await page.request.get(base + endpoint);

        expect(emptyLibrary.status(), await emptyLibrary.text()).toBe(200);
        expect((await emptyLibrary.json()).items).toEqual([]);
        await expect(file).toBeEnabled();
        await file.setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: pdf });
        await expect(dialog.getByRole('alert')).toBeHidden();
        await expect(save).toBeEnabled();
        const [receipt] = await Promise.all([
            page.waitForResponse(
                (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === endpoint,
            ),
            save.click(),
        ]);

        expect(receipt.status(), await receipt.text()).toBe(201);
        await expect(dialog).toBeHidden();
        await expect(page.getByText('模板已保存到资料库', { exact: true })).toBeVisible();
        expect(uploadPosts).toBe(2);

        const fileUrl = base + endpoint + '/' + (await receipt.json()).file_id;
        const detail = await page.request.get(fileUrl);
        const content = await page.request.get(fileUrl + '/content');

        expect(detail.status(), await detail.text()).toBe(200);
        expect(await detail.json()).toMatchObject({
            folder_id: templateFolderId,
            purpose: 'template',
            title,
            description: '[工程师认定 2026 高阶 V1] ' + description,
            filename,
            media_type: 'application/octet-stream',
            size_bytes: pdf.length,
            version: 1,
            content_version: 1,
        });
        expect(content.status()).toBe(200);
        expect(await content.body()).toEqual(pdf);
        expect(pageErrors).toEqual([]);
    });
});
