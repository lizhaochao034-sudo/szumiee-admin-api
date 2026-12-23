// 在独占临时 PostgreSQL 中以真实管理会话验证正式学习页面。
import { expect, test } from './isolatedTest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const bootstrap = `import json, os, socket, sys, threading, time, uuid
from pathlib import Path
sys.path.insert(0, 'tests')
from postgres_fixture import run_isolated, migrate_auth
from shared_learning_progress import SCHEMA
from shared_course_create import password_hasher

def serve(db):
    os.environ['AUTH_ORIGINS'] = sys.argv[1]
    db.execute(SCHEMA)
    db.execute("UPDATE zg.learning_route_release s SET snapshot=s.snapshot || jsonb_build_object('name',r.name) FROM zg.route r WHERE s.route_id=r.route_id AND NOT s.snapshot ? 'name'")
    db.execute("INSERT INTO zg.account_term SELECT 'x'||i,'student',NULL FROM generate_series(1,105) i")
    db.execute("UPDATE zg.account SET personal.training_status='退出培训' WHERE account_id='b'")
    db.execute("INSERT INTO zg.account(account_id,username,name,roles,personal) "
               "SELECT 'x'||i,'alias'||i,'分页'||i,ARRAY['student'],ROW('训练中','夹具学校',NULL,NULL,NULL)::zg.personal "
               "FROM generate_series(1,105) AS i")
    db.execute('CREATE ROLE admin_login; CREATE SCHEMA admin_auth')
    migrate_auth()
    db.execute('INSERT INTO admin_auth.admin_account(admin_account_id,name,account,password_hash,role) '
               'VALUES (%s,%s,%s,%s,%s)', (uuid.uuid4(),'夹具老师','batch3',password_hasher.hash('fixture-only'),'admin'))
    operator = str(db.execute(
        "SELECT admin_account_id FROM admin_auth.admin_account WHERE account='batch3'").fetchone()[0])
    os.environ.update(LEARNING_COURSE_CONFIRMATION_WRITE_DATABASE_URL=os.environ['DATABASE_URL'],
                      LEARNING_COURSE_CONFIRMATION_WRITE_ENABLED='true',
                      LEARNING_COURSE_CONFIRMATION_TEACHER_MAP=json.dumps({'local':{operator:'t'}}))
    db.execute("ALTER TABLE zg.course ADD COLUMN teacher_id text DEFAULT 't', ADD COLUMN status text DEFAULT 'active'")
    db.execute('ALTER TABLE zg.enrollment_data ADD PRIMARY KEY (account_id, course_id)')
    for filename in ['admin_course_versions.sql','admin_enrollment_version.sql','admin_course_confirmations.sql']:
        db.execute((Path('migrations/shared') / filename).read_text())
    db.execute("GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader")
    version = uuid.uuid4()
    chapters = [
        {'chapter_id': '1', 'name': '第一章', 'tasks': [
            {'task_id': '1', 'name': '必修', 'requirement': 'required', 'counts_toward_progress': True},
            {'task_id': '2', 'name': '不计数', 'requirement': 'required', 'counts_toward_progress': False},
        ]},
        {'chapter_id': '2', 'name': '第二章', 'tasks': [
            {'task_id': '3', 'name': '选修', 'requirement': 'optional', 'counts_toward_progress': True},
        ]},
    ]
    db.execute("INSERT INTO zg.admin_course_version(course_id,name,version_id,version_number,draft_revision,"
               "snapshot,published_by) VALUES ('a','课程甲',%s,1,repeat('a',64),%s::jsonb,'admin')",
               (version,json.dumps({'chapters': chapters})))
    release = {'name': '路线甲', 'description': '', 'stages': [{'name': '初阶', 'courses': [
        {'course_id': 'a', 'name': '课程甲', 'course_version_id': str(version)},
    ]}]}
    db.execute("INSERT INTO zg.learning_route_release VALUES ('a',%s::jsonb)", (json.dumps(release),))
    db.execute("UPDATE zg.enrollment_data SET admin_course_version_id=%s WHERE account_id='a'",(version,))
    from app.main import app
    import uvicorn
    sock = socket.socket()
    sock.bind(('127.0.0.1',0))
    server = uvicorn.Server(uvicorn.Config(app,log_level='error'))
    worker = threading.Thread(target=server.run,kwargs={'sockets':[sock]},daemon=True)
    worker.start()
    while not server.started:
        if not worker.is_alive(): raise RuntimeError('API startup failed')
        time.sleep(0.02)
    print(sock.getsockname()[1],flush=True)
    sys.stdin.readline()
    server.should_exit=True
    worker.join(10)
run_isolated(serve,learning_user='progress_reader')`;

test('真实 API：课程汇总、跨页筛选、历史导出范围和学员双进度', async ({ page, context, baseURL }) => {
    test.setTimeout(90000);
    page.setDefaultTimeout(12000);
    const root = resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend');
    const service = spawn(root + '/.venv/bin/python', ['-u', '-c', bootstrap, baseURL!], { cwd: root });
    const stopped = once(service, 'exit');
    const lines = createInterface({ input: service.stdout });
    let errors = '';
    service.stderr.on('data', (chunk) => {
        errors += String(chunk);
    });
    try {
        let port = '';
        for await (const line of lines) {
            if (/^\d+$/.test(line)) {
                port = line;
                break;
            }
        }
        expect(port, errors).not.toBe('');
        const origin = 'http://127.0.0.1:' + port;
        const login = await context.request.post(origin + '/api/auth/login', {
            headers: { Origin: baseURL! },
            data: { account: 'batch3', password: 'fixture-only' },
        });
        expect(login.status(), await login.text()).toBe(200);
        await page.route('**/api/**', async (route) => {
            const url = new URL(route.request().url());
            const response = await route.fetch({ url: origin + url.pathname + url.search });
            await route.fulfill({ response });
        });
        await page.goto('/learning/progress');
        await expect(page.getByRole('article', { name: '课程甲' })).toBeVisible({
            timeout: 30000,
        });
        await page.getByRole('button', { name: '集体导出' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('导出预览 106 人');
        await dialog.getByRole('checkbox').check();
        await expect(dialog).toContainText('导出预览 107 人');
        await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
        await page.getByRole('textbox', { name: '搜索成员' }).fill('alpha');
        await expect(page.getByRole('link', { name: /查看详情/ })).toHaveCount(1);
        await page.getByRole('link', { name: '查看详情 学员甲' }).click();
        await page.locator('details summary').filter({ hasText: '课程甲' }).click();
        await expect(page.getByText(/必修进度 100%/)).toBeVisible();
        await expect(page.getByText(/完成进度 50%/)).toBeVisible();
        await page.getByRole('link', { name: '返回学习情况' }).click();
        await expect(page.getByRole('textbox', { name: '搜索成员' })).toHaveValue('alpha');
        await page.getByRole('link', { name: '查看详情 学员甲' }).click();
        await page.getByRole('button', { name: '老师直接确认' }).click();
        const select = page.getByRole('dialog', { name: '老师直接确认' });
        await select.getByRole('combobox').click();
        await page
            .getByText(/课程甲 · v1/)
            .last()
            .click();
        await select.getByRole('button', { name: '核对报名与依据' }).click();
        const confirmation = page.getByRole('dialog', { name: '教师确认课程完成' });
        await expect(confirmation.getByRole('combobox')).toBeDisabled();
        await expect(confirmation).toContainText('学员甲 · alpha');
        await confirmation.getByRole('textbox', { name: '确认依据', exact: true }).fill('隔离验收：已核验作业');
        await confirmation.getByRole('checkbox').check();
        const confirmPath = '/api/auth/learning/course-confirmations';
        const progressPath = '/api/auth/learning/progress/';
        let submissions = 0;

        const summaryRead = async (name: string) => {
            const response = await page.request.get(origin + progressPath + name);
            expect(response.status()).toBe(200);
            return response.json();
        };
        expect((await summaryRead('course-summary')).items).toContainEqual(
            expect.objectContaining({ course_id: 'a', completion_percent: 0 }),
        );
        expect((await summaryRead('released-course-stats')).courses).toContainEqual(
            expect.objectContaining({ course_id: 'a', completion_percent: 0 }),
        );
        page.on('request', (request) => {
            if (request.method() === 'POST' && new URL(request.url()).pathname === confirmPath) submissions++;
        });

        const [receipt] = await Promise.all([
            page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === confirmPath),
            confirmation.getByRole('button', { name: '提交课程确认' }).click(),
        ]);
        const summary = await summaryRead('course-summary');
        const stats = await summaryRead('released-course-stats');
        const submitted = receipt.request().postDataJSON();
        const expected = { course_id: 'a', version_id: submitted['version_id'], completed: 1, completion_percent: 100 };

        expect(submitted).toMatchObject({ course_id: 'a', account_ids: ['a'], version_id: expect.any(String) });
        expect(receipt.status()).toBe(200);
        expect(await receipt.json()).toMatchObject({ items: [{ account_id: 'a', result: 'confirmed' }] });
        expect(summary.items).toContainEqual(expect.objectContaining({ ...expected, enrolled: 1 }));
        expect(stats.courses).toContainEqual(expect.objectContaining({ ...expected, expected: 1 }));
        await expect(confirmation.getByLabel('确认回执')).toContainText('学员甲 · 已确认');
        await page.goto('/learning/progress');
        const rate = page.getByRole('article', { name: '课程甲' });
        await expect(rate).toContainText('100%');
        await page.reload();
        await expect(rate).toContainText('100%');
        expect((await summaryRead('course-summary')).items).toContainEqual(expect.objectContaining(expected));
        expect(submissions).toBe(1);
    } finally {
        try {
            if (!page.isClosed()) await page.close();
        } finally {
            if (service.exitCode === null && service.signalCode === null) service.stdin.end();
            await stopped;
        }
    }
});
