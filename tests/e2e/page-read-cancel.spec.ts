// 验证站内离开资料和样例助教页面时只取消读取，重新进入仍能读取最新数据。
import { expect, test, type Page } from './isolatedTest';

const file = {
    file_id: '43210000-0000-4000-8000-000000000001',
    filename: '讲义.txt',
    title: '隔离资料',
    purpose: 'general',
    folder_id: null,
    description: null,
    category: null,
    version: 1,
    content_version: 1,
    media_type: 'text/plain',
    size_bytes: 6,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};
const folder = {
    folder_id: '43210000-0000-4000-8000-000000000002',
    parent_id: null,
    name: '隔离目录',
    kind: 'custom',
    version: 1,
};
const filesPath = '**/api/auth/library/files/' + file['file_id'];
const folderPath = '**/api/auth/library/folders/' + folder['folder_id'] + '/path';
const tutorsPath = '**/api/auth/demo-teaching-assistants/';
const term = {
    id: 'learner-01',
    term_id: 1,
    name: '样例助教甲',
    account: 'fixture-01',
    school: '合成院校',
    department: '合成部门',
    grade: '2025',
    camp_year: null,
    ended: false,
    assignments: [],
};

async function navigateInside(page: Page, path: string) {
    await page.evaluate((to) => {
        history.pushState({}, '', to);
        dispatchEvent(new PopStateEvent('popstate'));
    }, path);
}

async function mockIdentity(page: Page) {
    await page.route('**/api/auth/me', (route) =>
        route.fulfill({
            json: {
                id: 'admin',
                name: '隔离管理员',
                role: 'super_admin',
                write_capabilities: { member_write: true },
            },
        }),
    );
}

for (const [phase, target] of [
    ['文件详情', filesPath],
    ['所在目录路径', folderPath],
]) {
    test('离开资料库取消' + phase + '，重新进入读取最新详情', async ({ page }) => {
        let isPending = true;
        const pending = Promise.withResolvers<void>();
        const writes: string[] = [];
        const reads: string[] = [];

        page.on('request', (request) => {
            if (request.method() !== 'GET') writes.push(request.method());
        });
        await mockIdentity(page);
        await page.route('**/api/auth/library/folders?*', (route) =>
            route.fulfill({ json: { items: [], next_offset: null } }),
        );
        await page.route('**/api/auth/library/files?*', (route) =>
            route.fulfill({ json: { items: [file], next_offset: null } }),
        );
        await page.route(folderPath, async (route) => {
            reads.push('路径');
            if (isPending && target === folderPath) await pending.promise;
            if (!route.request().failure()) await route.fulfill({ json: [folder] });
        });
        await page.route(filesPath, async (route) => {
            reads.push('详情');
            if (isPending && target === filesPath) await pending.promise;
            if (route.request().failure()) return;
            await route.fulfill({
                json: {
                    ...file,
                    description: isPending ? '旧详情说明' : '最新详情说明',
                    folder_id: folder['folder_id'],
                    references: [],
                    course_usages: [],
                },
            });
        });
        try {
            await page.goto('/documents');
            const requested = page.waitForRequest(target);
            const row = page.getByRole('button', { name: file['title'], exact: true });

            await row.click();
            const request = await requested;
            const heading = page.getByRole('heading', { name: '资料管理' });

            await expect(heading).toBeVisible();
            expect(request.method()).toBe('GET');
            expect(request.failure()).toBeNull();
            await navigateInside(page, '/login');
            await expect(heading).toHaveCount(0);
            await expect.poll(() => request.failure()?.errorText, { timeout: 2500 }).toContain('ERR_ABORTED');

            isPending = false;
            pending.resolve();
            await navigateInside(page, '/documents');
            await row.click();
            const detail = page.getByRole('dialog', { name: '资料详情' });

            await expect(detail.getByText('最新详情说明')).toBeVisible();
            await expect(detail.getByText(folder['name'], { exact: false })).toBeVisible();
            expect(reads).toEqual(target === filesPath ? ['详情', '详情', '路径'] : ['详情', '路径', '详情', '路径']);
            expect(writes).toEqual([]);
        } finally {
            pending.resolve();
        }
    });
}

test('离开样例助教页取消目录读取，再进入读取新名单', async ({ page }) => {
    const pending = Promise.withResolvers<void>();
    let reads = 0;
    const writes: string[] = [];

    page.on('request', (request) => {
        if (request.method() !== 'GET') writes.push(request.method());
    });
    await mockIdentity(page);
    await page.route(tutorsPath + 'options', (route) =>
        route.fulfill({ json: { members: [], grades: [], courses: {}, rooms: {} } }),
    );
    await page.route(tutorsPath + 'directory', async (route) => {
        const first = ++reads === 1;

        if (first) await pending.promise;
        if (!route.request().failure()) {
            await route.fulfill({ json: { items: [{ ...term, name: first ? '样例旧名单' : term['name'] }] } });
        }
    });
    try {
        const requested = page.waitForRequest(tutorsPath + 'directory');

        await page.goto('/people/tutors');
        const request = await requested;
        const heading = page.getByRole('heading', { name: '助教管理' });

        await expect(heading).toBeVisible();
        expect(request.method()).toBe('GET');
        expect(request.failure()).toBeNull();
        await navigateInside(page, '/login');
        await expect(heading).toHaveCount(0);
        await expect.poll(() => request.failure()?.errorText, { timeout: 2500 }).toContain('ERR_ABORTED');

        pending.resolve();
        await navigateInside(page, '/people/tutors');
        await expect(page.getByRole('row').filter({ hasText: term['name'] })).toBeVisible();
        await expect(page.getByText('样例旧名单')).toHaveCount(0);
        expect({ reads, writes }).toEqual({ reads: 2, writes: [] });
    } finally {
        pending.resolve();
    }
});
const appointments = tutorsPath + 'appointments';
const member = {
    id: term['id'],
    name: term['name'],
    account: term['account'],
    school: term['school'],
    department: term['department'],
    grade: term['grade'],
    camp_year: null,
};

async function mockTutorOptions(page: Page) {
    await mockIdentity(page);
    await page.route(tutorsPath + 'options', (route) =>
        route.fulfill({ json: { members: [member], grades: [], courses: {}, rooms: {} } }),
    );
}

async function chooseAppointment(page: Page) {
    await page.getByRole('button', { name: /任命助教/ }).click();
    const dialog = page.getByRole('dialog', { name: '任命助教' });

    await dialog.getByRole('checkbox', { name: new RegExp(term['name']) }).check();
    return dialog;
}

test('样例任命回读取代仍在等待的旧目录，只提交一次任命', async ({ page }) => {
    const pending = Promise.withResolvers<void>();
    let reads = 0;
    let writes = 0;
    await mockTutorOptions(page);
    await page.route(tutorsPath + 'directory', async (route) => {
        const isOld = ++reads === 1;

        if (isOld) await pending.promise;
        if (route.request().failure()) return;
        await route.fulfill({ json: { items: [{ ...term, name: isOld ? '样例旧名单' : term['name'] }] } });
    });
    await page.route(appointments, (route) => {
        const request = route.request();

        writes++;
        expect(request.method()).toBe('POST');
        expect(request.postDataJSON()).toEqual({ member_ids: [term['id']] });
        return route.fulfill({ json: { items: [{ member_id: term['id'], status: 'appointed' }] } });
    });
    try {
        const requested = page.waitForRequest(tutorsPath + 'directory');

        await page.goto('/people/tutors');
        const old = await requested;
        const dialog = await chooseAppointment(page);

        await dialog.getByRole('button', { name: '确认任命' }).click();
        await expect(dialog.getByRole('list', { name: '任命回执' })).toContainText('已任命');
        const complete = dialog.getByRole('button', { name: /^完\s*成$/ });
        await expect(complete).toBeEnabled();
        await expect.poll(() => old.failure()?.errorText, { timeout: 2500 }).toContain('ERR_ABORTED');
        pending.resolve();
        await complete.click();
        await expect(page.getByRole('row').filter({ hasText: term['name'] })).toBeVisible();
        await expect(page.getByText('样例旧名单')).toHaveCount(0);
        expect({ reads, writes }).toEqual({ reads: 2, writes: 1 });
    } finally {
        pending.resolve();
    }
});

test('离开样例助教页保留在途任命，离开后的回执不发起旧页面读回', async ({ page }) => {
    const pending = Promise.withResolvers<void>();
    let writes = 0;
    let reads = 0;
    let isSaved = false;
    await mockTutorOptions(page);
    await page.route(tutorsPath + 'directory', (route) => {
        reads++;
        return route.fulfill({ json: { items: isSaved ? [term] : [] } });
    });
    await page.route(appointments, async (route) => {
        const request = route.request();

        writes++;
        expect(request.method()).toBe('POST');
        expect(request.postDataJSON()).toEqual({ member_ids: [term['id']] });
        await pending.promise;
        isSaved = true;
        await route.fulfill({ json: { items: [{ member_id: term['id'], status: 'appointed' }] } });
    });
    try {
        const initialDirectory = page.waitForResponse(tutorsPath + 'directory');

        await page.goto('/people/tutors');
        expect(await (await initialDirectory).finished()).toBeNull();
        const dialog = await chooseAppointment(page);
        const requested = page.waitForRequest(appointments);

        await dialog.getByRole('button', { name: '确认任命' }).click();
        const request = await requested;
        await navigateInside(page, '/login');
        await expect(dialog).toHaveCount(0);
        expect(request.failure()).toBeNull();
        const confirmed = page.waitForResponse(appointments);

        pending.resolve();
        const receipt = await confirmed;

        expect(receipt.status()).toBe(200);
        expect(await receipt.finished()).toBeNull();
        await navigateInside(page, '/people/tutors');
        await expect(page.getByRole('row').filter({ hasText: term['name'] })).toBeVisible();
        expect(request.failure()).toBeNull();
        expect({ reads, writes }).toEqual({ reads: 2, writes: 1 });
    } finally {
        pending.resolve();
    }
});
