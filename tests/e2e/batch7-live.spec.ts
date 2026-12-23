// 在临时 PostgreSQL、真实管理 API 和 Chromium 中验证年度座位及助手界面。
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

// 原后端场景创建角色、老库样本和独占 socket；将最后的断言阶段换成实际 HTTP 服务。
const fixture = deriveFixture();

function deriveFixture() {
    return `import os, socket, sys
from uuid import uuid4
sys.path.insert(0, 'tests')
import seating_postgres as seating
from postgres_fixture import run_isolated, migrate_auth
from shared_course_create import password_hasher
import uvicorn

def serve(db):
    db.execute('CREATE SCHEMA admin_auth; CREATE ROLE admin_login')
    migrate_auth()
    query = ('INSERT INTO admin_auth.admin_account (admin_account_id,name,account,password_hash,role) '
             'VALUES (%s,%s,%s,%s,%s)')
    for account, role in [('super_admin','super_admin'),('other','super_admin'),('admin','admin')]:
        db.execute(query, (uuid4(), account, account, password_hasher.hash(os.environ['B7_PASSWORD']), role))
    def listen():
        from app.main import app
        os.environ['AUTH_ORIGINS'] = os.environ['B7_ORIGIN']
        from app.core.config import Settings
        app.state.settings = Settings()
        sock = socket.socket()
        sock.bind(('127.0.0.1', 0))
        sock.listen(16)
        print('PORT',sock.getsockname()[1],flush=True)
        uvicorn.Server(uvicorn.Config(app,log_level='error')).run(sockets=[sock])
    seating.scene(db, serve=listen)
run_isolated(serve)`;
}

test('年度座位真实读写及 Agent 服务状态', async ({ page, browser, baseURL }, info) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(8000);
    let apiPort = 0;
    const webPort = new URL(baseURL!).port;
    const proxy = createServer((incoming, outgoing) => {
        const dest = incoming.url?.startsWith('/api/') ? apiPort : webPort;
        const remote = request(
            {
                hostname: '127.0.0.1',
                port: dest,
                method: incoming.method,
                path: incoming.url,
                headers: incoming.headers,
            },
            (response) => {
                outgoing.writeHead(response.statusCode!, response.headers);
                response.pipe(outgoing);
            },
        );

        remote.on('error', () => {
            outgoing.writeHead(502);
            outgoing.end();
        });
        incoming.pipe(remote);
    });

    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const port = proxy.address() as { port: number };
    const url = 'http://127.0.0.1:' + port.port;
    const password = randomUUID();
    const child = spawn('.venv/bin/python', ['-u', '-c', fixture], {
        cwd: resolve(process.env['ADMIN_API_DIR'] ?? '../admin-backend'),
        env: { ...process.env, B7_PASSWORD: password, B7_ORIGIN: url },
    });
    const done = once(child, 'exit');
    let log = '';
    child.stderr.on('data', (text) => {
        log += text;
    });
    const rows = createInterface({ input: child.stdout });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
        for await (const line of rows) {
            if (line.startsWith('PORT ')) {
                apiPort = Number(line.slice(5));
                break;
            }
        }

        expect(apiPort, log).toBeGreaterThan(0);
        const login = await page.request.post(url + '/api/auth/login', {
            headers: { Origin: url },
            data: { account: 'super_admin', password },
        });

        expect(login.status()).toBe(200);
        await page.goto(url + '/people/seating');
        const label = (name: string) => page.getByLabel(name, { exact: true });
        const button = (name: string) => page.getByRole('button', { name, exact: true });

        await expect(label('训练营')).toHaveValue('2026');
        await expect(page.getByText(/待补座位图。导入/)).toBeVisible();
        const download = page.waitForEvent('download');
        await button('下载空白模板').click();
        const template = await readFile((await (await download).path())!);
        const upload = () =>
            label('选择 Excel 座位表文件').setInputFiles({
                name: 'layout.xlsx',
                mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                buffer: template,
            });
        const generate = async () => {
            await upload();
            await expect(label('工作表')).toHaveValue('布局');
            await expect(page.getByText(/2 个座位，从 01 编号/)).toBeVisible();
            await button('确认生成').click();
        };
        await button('导入 Excel').click();
        await generate();
        const seat = (number: string) => page.locator('#seat-work-map [data-seat-no="' + number + '"]');
        const open = async (number: string, account: string) => {
            await seat(number).click();
            await button('分配成员 / 换座').click();
            await label('训练营成员').selectOption(account);
        };
        const assign = async (number: string, account: string) => {
            await open(number, account);
            await button('确认分配').click();
            await expect(page.getByRole('dialog')).toHaveCount(0);
        };
        await assign('01', 'camp/a');
        await expect(seat('01')).toContainText('艾丽丝');
        await label('训练营').selectOption('2025');
        await expect(seat('01')).toContainText('未分配');
        await label('训练营').selectOption('2026');
        await assign('02', 'b');
        await open('01', 'b');
        const assignment = page.getByRole('dialog', { name: '分配成员 / 换座' });
        const confirm = assignment.getByRole('button', { name: '确认分配' });
        const school = assignment.getByLabel('学校', { exact: true });
        const search = assignment.getByRole('searchbox', { name: '搜索成员' });
        const roster = assignment.getByLabel('训练营成员');
        const candidates = roster.getByRole('option');

        await school.selectOption({ label: '学院甲' });
        await expect(confirm).toBeDisabled();
        await expect(candidates).toHaveText([/艾丽丝 · alice · 学院甲/, /鲍勃 · bob · 学院甲/]);
        await school.selectOption({ label: '未填写学校' });
        await search.fill('carol');
        await expect(candidates).toHaveText([/卡罗尔 · carol · 未填写学校/]);
        await school.selectOption({ label: '学院甲' });
        await expect(assignment.getByRole('status')).toHaveText('没有匹配的训练营成员');
        await search.fill('bob');
        await expect(candidates).toHaveText([/鲍勃 · bob · 学院甲/]);
        await roster.selectOption('b');
        await expect(assignment.getByRole('status')).toContainText(
            '鲍勃：一号教室 / 02 → 一号教室 / 01；艾丽丝：一号教室 / 01 → 一号教室 / 02',
        );
        const screenshot = process.env['V104_ASSIGNMENT_SCREENSHOT'] || info.outputPath('figure-3-41.png');
        await page.screenshot({ path: screenshot, animations: 'disabled' });
        await assignment.getByRole('button', { name: '取消', exact: true }).click();
        await expect(assignment).toHaveCount(0);
        await expect(seat('01')).toContainText('艾丽丝');
        await expect(seat('02')).toContainText('鲍勃');
        await open('01', 'b');
        await button('确认分配').click();
        await expect(seat('02')).toContainText('艾丽丝');
        await button('清空座位').click();
        await button('确认清空').click();
        await expect(seat('01')).toContainText('未分配');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await seat('02').click();
        await expect(seat('02')).toHaveAttribute('aria-pressed', 'true');
        const stats = page.getByRole('group', { name: '座位统计' });
        const detail = page.getByRole('region', { name: '座位详情' });
        const simulatedCount = stats.getByText(/^模拟已插卡/).locator('b');
        const writes: string[] = [];
        const recordWrites = (request: import('@playwright/test').Request) => {
            if (new URL(request.url()).pathname.startsWith('/api/auth/seating/') && request.method() !== 'GET') {
                writes.push(request.method());
            }
        };

        page.on('request', recordWrites);
        await expect(stats).toContainText('座位 2');
        await expect(stats).toContainText('已分配 1');
        await expect(simulatedCount).toHaveText('0');
        await button('模拟插卡').click();
        const insert = page.getByRole('dialog', { name: '模拟插卡' });

        await expect(insert.getByText('一号教室 / 02')).toBeVisible();
        await expect(insert.getByLabel('卡片')).toHaveValue('assigned');
        await insert.getByRole('button', { name: '确认插卡', exact: true }).click();
        await expect(seat('02')).toHaveClass(/seat-present/);
        await expect(simulatedCount).toHaveText('1');
        await label('训练营').selectOption('2025');
        await expect(seat('02')).toHaveClass(/seat-empty/);
        await expect(simulatedCount).toHaveText('0');
        await label('训练营').selectOption('2026');
        await expect(seat('02')).toHaveClass(/seat-present/);
        await seat('02').click();
        await button('模拟离线').click();
        await expect(seat('02')).toHaveClass(/seat-offline/);
        await expect(simulatedCount).toHaveText('0');
        await button('模拟恢复').click();
        await expect(simulatedCount).toHaveText('1');
        await button('模拟拔卡').click();
        await expect(seat('02')).toHaveClass(/seat-assigned/);
        await expect(simulatedCount).toHaveText('0');
        await button('模拟插卡').click();
        await insert.getByLabel('卡片').selectOption('other');
        const confirmCard = insert.getByRole('button', { name: '确认插卡', exact: true });
        const cardMember = insert.getByLabel('成员', { exact: true });

        await expect(confirmCard).toBeDisabled();
        await cardMember.selectOption('b');
        await expect(confirmCard).toBeEnabled();
        await insert.getByRole('button', { name: '取消', exact: true }).click();
        await expect(insert).toBeHidden();
        await expect(seat('02')).toHaveClass(/seat-assigned/);
        await expect(simulatedCount).toHaveText('0');
        await button('模拟插卡').click();
        await insert.getByLabel('卡片').selectOption('other');
        await cardMember.selectOption('b');
        await confirmCard.click();
        await expect(detail.getByText('错座插卡', { exact: true })).toBeVisible();
        await expect(seat('02')).toHaveClass(/seat-warning/);
        await expect(simulatedCount).toHaveText('1');
        await button('模拟拔卡').click();
        await seat('01').click();
        await button('模拟插卡').click();
        await insert.getByLabel('卡片').selectOption('other');
        await cardMember.selectOption('b');
        await confirmCard.click();
        await expect(detail.getByText('未分配座位插卡', { exact: true })).toBeVisible();
        await expect(seat('01')).toHaveClass(/seat-warning/);
        await expect(simulatedCount).toHaveText('1');
        await button('模拟拔卡').click();
        await expect(seat('01')).toHaveClass(/seat-empty/);
        await expect(simulatedCount).toHaveText('0');
        await seat('02').click();
        await button('模拟插卡').click();
        await insert.getByLabel('卡片').selectOption('unknown');
        await insert.getByRole('button', { name: '确认插卡', exact: true }).click();
        await expect(seat('02')).toHaveClass(/seat-warning/);
        await expect(detail.getByText('未知卡', { exact: true })).toBeVisible();
        await expect(simulatedCount).toHaveText('1');
        const seatScreenshot = process.env['V104_SEAT_SCREENSHOT'] || info.outputPath('figure-3-40.png');
        await page.screenshot({ path: seatScreenshot, animations: 'disabled' });
        await page.reload();
        await expect(seat('02')).toHaveClass(/seat-assigned/);
        await expect(seat('02')).toContainText('艾丽丝');
        await expect(simulatedCount).toHaveText('0');
        page.off('request', recordWrites);
        expect(writes).toEqual([]);
        await button('布局编辑').click();
        await label('行').fill('8');
        await button('应用坐标').click();
        const layoutScreenshot = process.env['V104_LAYOUT_SCREENSHOT'] || info.outputPath('figure-3-42.png');
        await page.screenshot({ path: layoutScreenshot, animations: 'disabled' });
        page.on('request', recordWrites);
        await button('取消').click();
        await expect(seat('03')).toHaveCount(0);
        expect(writes).toEqual([]);
        page.off('request', recordWrites);
        await button('布局编辑').click();
        await label('行').fill('9');
        await button('应用坐标').click();
        await button('保存布局').click();
        await expect(seat('03')).toHaveCSS('grid-row-start', '9');
        await button('布局编辑').click();
        await label('行').fill('10');
        await button('应用坐标').click();
        const classroomId = await label('教室').inputValue();
        const layoutPath = '/api/auth/seating/classrooms/' + encodeURIComponent(classroomId) + '/layout';
        const currentLayout = await page.request.get(url + layoutPath + '?camp_year=2026');
        expect(currentLayout.ok()).toBeTruthy();
        const layoutRevision = (await currentLayout.json()).layout_revision;
        const concurrentSave = await page.request.patch(url + layoutPath, {
            headers: { Origin: url },
            data: {
                expected_layout_revision: layoutRevision,
                changes: [{ operation: 'add_seat', row_no: 11, col_no: 1 }],
            },
        });
        expect(concurrentSave.ok()).toBeTruthy();
        const rejected = page.waitForResponse(
            (response) => new URL(response.url()).pathname === layoutPath && response.request().method() === 'PATCH',
        );
        await button('保存布局').click();
        expect((await rejected).status()).toBe(409);
        const editor = page.getByRole('dialog', { name: /^布局编辑/ });
        await expect(editor.getByRole('alert')).toContainText('布局版本已变化');
        await expect(button('保存布局')).toBeDisabled();
        await button('放弃草稿并读取最新布局').click();
        await expect(editor).toHaveCount(0);
        await expect(seat('04')).toHaveCSS('grid-row-start', '11');
        await expect(seat('03')).toHaveCSS('grid-row-start', '9');
        await button('布局编辑').click();
        await expect(button('保存布局')).toBeDisabled();
        await label('行').fill('10');
        await button('应用坐标').click();
        await button('保存布局').click();
        await expect(seat('05')).toHaveCSS('grid-row-start', '10');
        await button('导入 Excel').click();
        const importDialog = page.getByRole('dialog', { name: '导入 Excel 座位图' });
        const newRoomName = importDialog.getByLabel('新教室名称');
        const confirmImport = importDialog.getByRole('button', { name: '确认生成' });
        const previewRegion = importDialog.getByRole('region', { name: '识别预览' });
        const previewPath = '/api/auth/seating/layout-imports/preview';
        const confirmPath = '/api/auth/seating/layout-imports/confirm';

        await expect(confirmImport).toBeDisabled();
        await newRoomName.fill('导入草稿');
        const sheet = importDialog.getByLabel('工作表');
        const workbook = await readFile(new URL('./fixtures/seating-multiple-sheets.xlsx', import.meta.url));
        const initialPreview = page.waitForResponse('**' + previewPath);
        await importDialog.getByLabel('选择 Excel 座位表文件').setInputFiles({
            name: 'layouts.xlsx',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            buffer: workbook,
        });
        const initial = (await (await initialPreview).json()).preview_id;
        await expect(sheet.getByRole('option')).toHaveText(['方案甲', '方案乙']);
        await expect(sheet).toHaveValue('方案甲');
        await expect(previewRegion).toContainText('导入草稿 · 1 个座位，从 01 编号');
        const previewUrl = '**' + previewPath;
        const gate = Promise.withResolvers<void>();
        await page.route(
            previewUrl,
            async (route) => {
                await gate.promise;
                await route.continue();
            },
            { times: 1 },
        );
        const switchedPreview = page.waitForResponse(previewUrl);
        try {
            await sheet.selectOption('方案乙');
            await expect(previewRegion).toContainText('正在识别工作表');
            await expect(confirmImport).toBeDisabled();
        } finally {
            gate.resolve();
        }
        const switched = (await (await switchedPreview).json()).preview_id;
        expect(switched).toBeTruthy();
        expect(switched).not.toBe(initial);
        await expect(previewRegion).toContainText('导入草稿 · 2 个座位，从 01 编号');
        expect(initial).toBeTruthy();
        await expect(confirmImport).toBeEnabled();
        await importDialog.getByLabel('目标教室').selectOption({ label: '一号教室 · 已有布局' });
        await expect(previewRegion.getByRole('alert')).toContainText('该教室已有布局');
        await expect(confirmImport).toBeDisabled();
        await importDialog.getByLabel('目标教室').selectOption('');
        await expect(previewRegion).toContainText('导入草稿 · 2 个座位，从 01 编号');
        const finalPreview = page.waitForResponse('**' + previewPath);
        await newRoomName.fill('二号教室');
        const current = (await (await finalPreview).json()).preview_id;
        expect(current).toBeTruthy();
        expect(current).not.toBe(initial);
        await expect(previewRegion).toContainText('二号教室 · 2 个座位，从 01 编号');
        await newRoomName.fill(' 二号教室 ');
        await expect(confirmImport).toBeEnabled();
        const importScreenshot = process.env['V104_IMPORT_SCREENSHOT'] || info.outputPath('figure-3-43.png');
        await page.screenshot({ path: importScreenshot, animations: 'disabled' });
        const submitted = page.waitForResponse('**' + confirmPath);
        await confirmImport.click();
        const response = await submitted;
        expect(response.ok()).toBeTruthy();
        expect(response.request().postDataJSON()).toEqual({ preview_id: current });
        await expect(page.getByRole('heading', { name: '二号教室', exact: true })).toBeVisible();
        await open('01', 'camp/a');
        const second = await browser.newContext();
        try {
            const auth = await second.request.post(url + '/api/auth/login', {
                headers: { Origin: url },
                data: { account: 'other', password },
            });

            expect(auth.status()).toBe(200);
            const roomId = await label('教室').inputValue();
            const path = '/api/auth/seating/classrooms/' + roomId + '/layout?camp_year=2026';
            const map = await (await second.request.get(url + path)).json();
            const target = map.cells.find((item: { seat_no: string }) => item.seat_no === '01');
            const rival = await second.request.put(url + '/api/auth/seating/camps/2026/members/b/seat', {
                headers: { Origin: url },
                data: { seat_id: target.cell_id, expected_current_seat_id: null, expected_target_account_id: null },
            });

            expect(rival.status()).toBe(200);
            await button('确认分配').click();
            await expect(page.getByRole('alert').filter({ hasText: '409' })).toBeVisible();
            await expect(seat('01')).toContainText('鲍勃');
            await assign('01', 'camp/a');
            await expect(seat('01')).toContainText('艾丽丝');
            const basic = await second.request.post(url + '/api/auth/login', {
                headers: { Origin: url },
                data: { account: 'admin', password },
            });

            expect(basic.status()).toBe(200);
            const ordinary = await second.newPage();
            await ordinary.goto(url + '/people/seating?classroom_id=' + roomId + '&seat_id=' + target.cell_id);
            await expect(ordinary.getByRole('button', { name: '分配成员 / 换座' })).toBeDisabled();
        } finally {
            await second.close();
        }
        // 仅成员档案使用夹具；分配、座位字段和地图回读均由同一临时 PG 提供。
        await page.route(/\/api\/auth\/members\/camp%2Fa$/i, (route) =>
            route.fulfill({
                json: {
                    account_id: 'camp/a',
                    name: '艾丽丝',
                    username: 'alice',
                    roles: ['student'],
                    camp_years: [2026, 2025],
                    camp_groups: [],
                },
            }),
        );
        await button('查看成员').click();
        const profile = page.getByRole('dialog', { name: '成员详情' });
        const profileSeats = profile.getByRole('region', { name: '训练营座位' });
        await expect(profileSeats.getByText('二号教室', { exact: true })).toBeVisible();
        await expect(profileSeats.getByText('01', { exact: true })).toBeVisible();
        const seatYear = profileSeats.getByRole('combobox', { name: '座位所属年度' });
        const viewSeat = profileSeats.getByRole('link', { name: '查看座位' });

        await expect(seatYear).toHaveValue('2026');
        await seatYear.selectOption('2025');
        await expect(profileSeats.getByText('未分配', { exact: true })).toHaveCount(2);
        await expect(viewSeat).toHaveCount(0);
        await seatYear.selectOption('2026');
        await expect(profileSeats.getByText('01', { exact: true })).toBeVisible();
        const profileScreenshot = process.env['V104_PROFILE_SEAT_SCREENSHOT'] || info.outputPath('figure-3-44.png');
        await profileSeats.scrollIntoViewIfNeeded();
        await page.screenshot({ path: profileScreenshot, animations: 'disabled' });
        await profile.getByRole('button', { name: '分配座位' }).click();
        const pick = page.getByRole('dialog', { name: '为成员分配座位' });
        await pick.getByLabel('座位', { exact: true }).selectOption({ label: '02 · 未分配' });
        await button('核对分配').click();
        await expect(page.getByRole('dialog', { name: '核对座位分配' }).getByRole('status')).toContainText('02');
        await button('确认分配').click();
        await expect(profileSeats.getByText('02', { exact: true })).toBeVisible();
        await profileSeats.getByRole('link', { name: '查看座位' }).click();
        await expect(profile).toHaveCount(0);
        await expect(seat('02')).toHaveAttribute('aria-pressed', 'true');
        await page.goto(url + '/agents?period=week');
        await expect(page.getByText('本周 Token 用量暂不可用', { exact: false })).toBeVisible();
        await expect(page.getByRole('region', { name: '统筹 Agent资料范围' })).toBeVisible();
        await expect(page.getByRole('switch')).toHaveCount(0);
        await button('新增 Agent').click();
        const create = page.getByRole('dialog', { name: '新增 Agent' });
        await expect(create.getByLabel('稳定标识')).toBeDisabled();
        await expect(create.getByRole('button', { name: '确认新增' })).toBeDisabled();
        await page.keyboard.press('Escape');
        await page.getByRole('combobox', { name: '配置对象' }).click();
        await page.getByText('子 Agent（目录待接入）', { exact: true }).last().click();
        await expect(page.getByRole('region', { name: '子 Agent资料范围' })).toBeVisible();
        await expect(page.getByRole('switch', { name: '启停服务未接入' })).toBeDisabled();
        await expect(button('选择资料')).toBeDisabled();
        await expect(button('从当前范围下架')).toBeDisabled();
        await page.getByText('日', { exact: true }).click();
        await expect(page).toHaveURL(/period=day/);
        await button('管理员 Agent').click();
        await button('会话历史').click();
        await expect(page.getByText('历史记录服务未接入。')).toBeVisible();
        await label('消息草稿').fill('本轮草稿');
        await expect(button('发送')).toBeDisabled();
        await button('收起对话窗口').click();
        await button('管理员 Agent').click();
        await expect(label('消息草稿')).toHaveValue('本轮草稿');
        expect(errors).toEqual([]);
        await page.screenshot({ path: info.outputPath('agent.png') });
    } finally {
        child.kill('SIGTERM');
        await done;
        proxy.closeAllConnections();
        proxy.close();
    }
});
