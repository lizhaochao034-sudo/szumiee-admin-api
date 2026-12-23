/** 借助逐用例隔离的模拟 API，验证草稿、发布冲突、目录和详情加载及章节任务修读要求。 */

import { expect, test, type Page, type Route } from '@playwright/test';

const routesUrl = '/learning/routes';
const routeName = '回归学习路线';
const courseName = '回归课程';
const initialStamp = '2026-01-01T00:00:00Z';
const savedStamp = '2026-01-02T00:00:00Z';
const rosterRevision = 'recipients-1';
const course = { course_id: 'course-1', name: courseName, status: 'active', chapter_count: 2 };
const routePath = '/api/auth/learning/routes/route-1';
const secondRoute = {
    route_id: 'route-2',
    name: '回归进阶路线',
    period: '2026-2027',
    description: '第二条路线独有的详情说明',
    status: 'draft',
    updated_at: initialStamp,
    stages: [{ stage_id: 'stage-2', level: '中阶', courses: [] }],
};
const thirdRoute = { ...secondRoute, route_id: 'route-3', name: '回归备选路线', stages: [] };
const firstRouteKey = 'GET ' + routePath;
const secondRouteKey = 'GET /api/auth/learning/routes/route-2';
const thirdRouteKey = 'GET /api/auth/learning/routes/route-3';
const draftKey = 'PUT ' + routePath + '/draft';
const publishKey = 'POST ' + routePath + '/publish';
const routesKey = 'GET /api/auth/learning/routes';
const coursesKey = 'GET /api/auth/learning/courses';
const detailKey = coursesKey + '/course-1';

type MockHandler = (request: Route) => Promise<void>;

/**
 * 在浏览器上下文中安装学习工作区的模拟 API。
 * 每个用例持有独立的路线、请求记录和异常响应。未知接口直接返回错误，并在用例收尾时报告。
 *
 * @param page 当前用例拥有的浏览器页面，以其上下文隔离模拟数据和会话。
 * @param overrides 按「方法 + 路径」替换个别响应，供失败和重试用例控制请求时序。
 * @param additionalRoutes 是否在路线目录中准备两条可独立读取详情的备选路线。
 * @returns 按接口记录请求次数和写入体，供用例核对行为及并发令牌。
 */
async function mockLearningApi(page: Page, overrides: Record<string, MockHandler> = {}, additionalRoutes = false) {
    const requests: string[] = [];
    const writes: { key: string; payload: unknown }[] = [];
    const unexpected: string[] = [];
    const pageErrors: string[] = [];
    let draft = {
        route_id: 'route-1',
        name: routeName,
        period: '2026-2027',
        description: '',
        status: 'draft',
        updated_at: initialStamp,
        stages: [
            { stage_id: 'stage-1', level: '初阶', courses: [{ course_id: course.course_id, prerequisite_id: null }] },
        ],
    };

    page.on('pageerror', (error) => pageErrors.push(error.message));
    // 在测试用例覆写响应前记录实际写入，以便断言失败请求。
    await page.context().route('**/api/**', async (interception) => {
        const request = interception.request();
        const key = request.method() + ' ' + new URL(request.url()).pathname;
        requests.push(key);
        if (request.method() !== 'GET') writes.push({ key, payload: request.postDataJSON() });
        if (overrides[key]) return overrides[key](interception);

        switch (key) {
            case 'GET /api/auth/me':
                return interception.fulfill({
                    json: {
                        id: 'qa',
                        name: '测试管理员',
                        role: 'super_admin',
                        write_capabilities: { business_admin: true },
                    },
                });
            case 'GET /api/auth/learning/capabilities':
                return interception.fulfill({ json: { can_write_routes: true } });
            // 目录只返回摘要，视图需从详情接口读取阶段与课程。
            case routesKey: {
                const routes = additionalRoutes ? [draft, secondRoute, thirdRoute] : [draft];
                const items = routes.map(({ route_id, name, period, status, updated_at }) => ({
                    route_id,
                    name,
                    period,
                    status,
                    updated_at,
                }));
                return interception.fulfill({ json: { items, next_offset: null } });
            }
            case secondRouteKey:
                return interception.fulfill({ json: secondRoute });
            case thirdRouteKey:
                return interception.fulfill({ json: thirdRoute });
            case firstRouteKey:
                return interception.fulfill({ json: draft });
            case firstRouteKey + '/release':
            case secondRouteKey + '/release':
            case thirdRouteKey + '/release':
                return interception.fulfill({ status: 404, json: { detail: '路线尚未发布' } });
            case coursesKey:
                return interception.fulfill({ json: { items: [course], next_offset: null } });
            case detailKey:
                return interception.fulfill({ json: courseDetail });
            case detailKey + '/assignments':
                return interception.fulfill({ json: { items: [], can_write: false } });
            case firstRouteKey + '/recipients':
            case secondRouteKey + '/recipients':
            case thirdRouteKey + '/recipients':
                return interception.fulfill({ json: { revision: rosterRevision, published_at: null, students: [] } });
            // 模拟服务端清理名称首尾空格并返回新时间戳，供用例验证保存后的回读。
            case draftKey: {
                const input: Pick<typeof draft, 'name' | 'description' | 'period' | 'stages'> = request.postDataJSON();
                draft = {
                    ...draft,
                    name: input.name.trim(),
                    description: input.description,
                    period: input.period,
                    stages: input.stages,
                    updated_at: savedStamp,
                };
                return interception.fulfill({ json: draft });
            }
            default:
                unexpected.push(key);
                return interception.fulfill({ status: 501, json: { detail: '未配置模拟接口：' + key } });
        }
    });

    return { requests, writes, unexpected, pageErrors };
}

const courseDetail = {
    ...course,
    materials: [],
    chapters: [
        { chapter_id: 'chapter-1', name: '回归章节一', no: '1', tasks: [] },
        { chapter_id: 'chapter-2', name: '回归章节二', no: '2', tasks: [] },
    ],
};

/**
 * 在学习路线页通过真实编辑入口修改路线名称。
 * 关闭路线信息弹窗后，调用方可继续检查草稿状态、提交或导航。
 *
 * @param page 已打开学习路线视图的页面。
 * @param name 要保留在当前编辑器内的名称，此步骤不发送写入请求。
 */
async function renameDraft(page: Page, name: string) {
    await page.getByRole('button', { name: '编辑路线', exact: true }).click();
    await page.getByRole('button', { name: /更多/ }).click();
    await page.getByRole('menuitem', { name: '路线信息' }).click();
    const dialog = page.getByRole('dialog', { name: '路线信息' });
    await dialog.getByRole('textbox', { name: '路线名称' }).fill(name);
    await dialog.getByRole('button', { name: '应用到草稿' }).click();
    await expect(page.getByText('草稿有未保存修改')).toBeVisible();
}

// 验证保存请求携带原版本，刷新后列表读回已保存的草稿。
test('保存草稿提交初始版本，刷新后读回已保存草稿', async ({ page }) => {
    const api = await mockLearningApi(page, {
        [publishKey]: (interception) =>
            interception.fulfill({
                json: {
                    revision: rosterRevision,
                    published_at: '2026-01-03T00:00:00Z',
                    published_updated_at: savedStamp,
                    students: [],
                },
            }),
    });
    await page.goto(routesUrl);
    const publish = page.getByRole('button', { name: '发布', exact: true });
    await expect(publish).toBeEnabled();
    const inputName = '  已保存的回归路线  ';
    const savedName = inputName.trim();
    await renameDraft(page, inputName);
    await expect(publish).toBeDisabled();
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByText('路线草稿已保存。')).toBeVisible();
    await expect(page.getByText('草稿有未保存修改')).toHaveCount(0);
    const savedRoute = page.getByRole('button', { name: savedName, exact: true });
    await expect(savedRoute).toHaveAttribute('title', savedName);
    expect(api.writes).toEqual([
        {
            key: draftKey,
            payload: {
                name: inputName,
                period: '2026-2027',
                description: '',
                expected_updated_at: initialStamp,
                stages: [
                    {
                        stage_id: 'stage-1',
                        level: '初阶',
                        courses: [{ course_id: course.course_id, prerequisite_id: null }],
                    },
                ],
            },
        },
    ]);
    await expect(publish).toBeEnabled();
    await page.reload();
    await expect(page.getByRole('button', { name: '已保存的回归路线', exact: true })).toBeVisible();
    expect(api.writes).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('发布收到 409 时提示冲突并保持未发布', async ({ page }) => {
    const api = await mockLearningApi(page, {
        // 模拟服务端拒绝过期发布版本，供页面展示冲突提示。
        [publishKey]: (interception) => interception.fulfill({ status: 409, json: {} }),
    });
    await page.goto(routesUrl);
    const publish = page.getByRole('button', { name: '发布', exact: true });
    await expect(publish).toBeEnabled();
    await publish.click();
    const dialog = page.getByRole('dialog', { name: '发布学习路线' });
    await expect(dialog.getByText('当前已保存名单包含 0 人。', { exact: false })).toBeVisible();
    expect(api.writes).toEqual([]);
    await dialog.getByRole('button', { name: '确认发布', exact: true }).click();
    await expect(page.getByText('路线或名单已被更新，请重新读取后核对。')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: '重新发布', exact: true })).toHaveCount(0);
    await expect(page.getByText('学习路线已发布。')).toHaveCount(0);
    expect(api.writes).toEqual([
        {
            key: publishKey,
            payload: {
                expected_updated_at: initialStamp,
                expected_revision: rosterRevision,
            },
        },
    ]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('未保存离开可取消，也可放弃草稿并导航', async ({ page }) => {
    const api = await mockLearningApi(page);
    await page.goto(routesUrl);
    const unsavedName = '临时修改的回归路线';
    await renameDraft(page, unsavedName);
    const workspaceTabs = page.getByRole('navigation', { name: '学习路径视图' });
    const courseTab = workspaceTabs.getByRole('button', { name: '课程库', exact: true });
    const dialog = page.getByRole('dialog', { name: '离开路线编辑？' });

    await courseTab.click();
    await expect(dialog.getByText('当前路线有未保存的修改。')).toBeVisible();
    await dialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/learning\/routes$/);
    await expect(page.getByRole('button', { name: unsavedName, exact: true })).toBeVisible();
    await expect(page.getByText('草稿有未保存修改')).toBeVisible();

    await courseTab.click();
    await dialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(/view=courses/);
    await expect(page.getByRole('button', { name: courseName, exact: true })).toBeVisible();
    await workspaceTabs.getByRole('button', { name: '路线管理', exact: true }).click();
    await expect(page.getByRole('button', { name: routeName, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: unsavedName, exact: true })).toHaveCount(0);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('课程详情失败后可独立重试，目录与路线引用不会重复请求', async ({ page }) => {
    const routeList = Promise.withResolvers<void>();
    let detailUnavailable = true;
    const api = await mockLearningApi(page, {
        // 暂停路线目录响应，验证课程详情仍可独立加载。
        [routesKey]: async (interception) => {
            await routeList.promise;
            await interception.fulfill({ status: 503, json: {} });
        },
        // 按当前开关返回故障或正常详情，覆盖独立重试。
        [detailKey]: (interception) =>
            detailUnavailable
                ? interception.fulfill({ status: 503, json: {} })
                : interception.fulfill({ json: courseDetail }),
    });

    await page.goto(routesUrl + '?view=courses');
    const row = page.getByRole('row').filter({ hasText: courseName });
    try {
        await expect(row.getByRole('cell', { name: '2', exact: true })).toBeVisible();
        await expect(page.getByText('正在加载路线引用…')).toBeVisible();
        expect(api.requests).not.toContain(detailKey);
    } finally {
        routeList.resolve();
    }
    await expect(page.getByRole('button', { name: '重试路线引用' })).toBeVisible();
    await row.getByRole('button', { name: courseName, exact: true }).click();
    const retry = page.getByRole('button', { name: '重试课程详情' });
    await expect(retry).toBeVisible();
    const beforeRetry = api.requests.filter((key) => [detailKey, routesKey, coursesKey].includes(key));
    expect(beforeRetry).toContain(detailKey);
    detailUnavailable = false;
    await retry.click();
    await expect(page.getByRole('heading', { name: '课程大作业' })).toBeVisible();
    await expect(retry).toBeHidden();
    expect(api.requests.filter((key) => [detailKey, routesKey, coursesKey].includes(key))).toEqual([
        ...beforeRetry,
        detailKey,
    ]);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('路线目录展示所有摘要，只读取选中路线的详情', async ({ page }) => {
    const api = await mockLearningApi(page, {}, true);
    // 直链选择第二条，第一条也不应因位于列表首位而被预加载。
    await page.goto(routesUrl + '?route=' + secondRoute.route_id);
    const routes = page.getByRole('navigation', { name: '具体学习路线' });
    const first = routes.getByRole('button', { name: routeName, exact: true });
    const second = routes.getByRole('button', { name: secondRoute.name, exact: true });
    await expect(first).toBeVisible();
    await expect(routes.getByRole('button', { name: thirdRoute.name, exact: true })).toBeVisible();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '编辑路线', exact: true })).toBeEnabled();
    expect(api.requests.filter((key) => [firstRouteKey, secondRouteKey, thirdRouteKey].includes(key))).toEqual([
        secondRouteKey,
    ]);

    await first.click();
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await expect(
        page.getByRole('region', { name: '阶段课程列表' }).getByRole('link', { name: courseName, exact: true }),
    ).toBeVisible();
    expect(api.requests.filter((key) => [firstRouteKey, secondRouteKey, thirdRouteKey].includes(key))).toEqual([
        secondRouteKey,
        firstRouteKey,
    ]);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('路线详情失败可独立重试，路线目录和课程目录不重载', async ({ page }) => {
    let unavailable = true;
    const api = await mockLearningApi(
        page,
        {
            // 先模拟详情不可用，重试时仍从同一路径返回第二条路线。
            [secondRouteKey]: (interception) =>
                unavailable
                    ? interception.fulfill({ status: 503, json: {} })
                    : interception.fulfill({ json: secondRoute }),
        },
        true,
    );
    await page.goto(routesUrl);
    await expect(
        page.getByRole('region', { name: '阶段课程列表' }).getByRole('link', { name: courseName, exact: true }),
    ).toBeVisible();
    const routes = page.getByRole('navigation', { name: '具体学习路线' });
    const second = routes.getByRole('button', { name: secondRoute.name, exact: true });
    await second.click();
    const retry = page.getByRole('alert').getByRole('button', { name: /^重\s*试$/ });
    await expect(retry).toBeVisible();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(routes.getByRole('button', { name: thirdRoute.name, exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: '编辑路线', exact: true })).toBeDisabled();
    await expect(
        page.getByRole('region', { name: '阶段课程列表' }).getByRole('link', { name: courseName, exact: true }),
    ).toHaveCount(0);

    const keys = [routesKey, coursesKey, firstRouteKey, secondRouteKey, thirdRouteKey];
    const beforeRetry = api.requests.filter((key) => keys.includes(key));
    expect(beforeRetry).toContain(routesKey);
    expect(beforeRetry).toContain(coursesKey);
    unavailable = false;
    await retry.click();
    await expect(page.getByRole('button', { name: '编辑路线', exact: true })).toBeEnabled();
    await expect(retry).toBeHidden();
    expect(api.requests.filter((key) => keys.includes(key))).toEqual([...beforeRetry, secondRouteKey]);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('切回原路线时等待本轮详情再允许编辑', async ({ page }) => {
    const release = Promise.withResolvers<void>();
    let reads = 0;
    const api = await mockLearningApi(
        page,
        {
            [firstRouteKey]: async (route) => {
                const attempt = ++reads;
                if (attempt > 1) await release.promise;
                const description = '路线详情第' + attempt + '次';
                await route.fulfill({ json: { ...secondRoute, route_id: 'route-1', name: routeName, description } });
            },
            [secondRouteKey]: async (route) => {
                await release.promise;
                await route.fulfill({ json: secondRoute });
            },
        },
        true,
    );
    const tabs = page.getByRole('navigation', { name: '具体学习路线' });
    const edit = page.getByRole('button', { name: '编辑路线', exact: true });
    try {
        await page.goto(routesUrl);
        await expect(edit).toBeEnabled();
        await tabs.getByRole('button', { name: secondRoute.name, exact: true }).click();
        await expect.poll(() => api.requests).toContain(secondRouteKey);
        await tabs.getByRole('button', { name: routeName, exact: true }).click();
        await expect.poll(() => reads).toBe(2);
        await expect(page.getByText('正在加载路线详情…')).toBeVisible();
        await expect(page.getByRole('button', { name: '编辑路线', disabled: false })).toHaveCount(0);
    } finally {
        release.resolve();
    }
    await expect(edit).toBeEnabled();
    await page.getByRole('button', { name: /更多/ }).click();
    await page.getByRole('menuitem', { name: '路线信息' }).click();
    await expect(page.getByRole('dialog', { name: '路线信息' }).getByText('路线详情第2次')).toBeVisible();
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('快速切换后，迟到的旧详情不会覆盖选中路线', async ({ page }) => {
    const releaseFirst = Promise.withResolvers<void>();
    // 仅让这条请求忽略网络层取消，确保切换后旧响应仍会被前端读到。
    await page.addInitScript((path) => {
        const nativeFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            if (typeof input !== 'string' || new URL(input, location.href).pathname !== path)
                return nativeFetch(input, init);
            const response = await nativeFetch(input, { ...init, signal: null });
            const readJson = response.json.bind(response);
            response.json = async () => {
                const detail = await readJson();
                // 等待旧数据解析后的渲染机会，再让测试核对当前视图。
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        document.documentElement.dataset.oldRouteResponse = 'read';
                    }),
                );
                return detail;
            };
            return response;
        };
    }, routePath);
    const api = await mockLearningApi(
        page,
        {
            // 延后第一条路线的详情响应，模拟切换选中项后的迟到结果。
            [firstRouteKey]: async (interception) => {
                await releaseFirst.promise;
                await interception.fulfill({
                    json: {
                        ...secondRoute,
                        route_id: 'route-1',
                        name: routeName,
                        description: '迟到的第一条路线详情',
                    },
                });
            },
        },
        true,
    );
    const tabs = page.getByRole('navigation', { name: '具体学习路线' });
    const second = tabs.getByRole('button', { name: secondRoute.name, exact: true });
    const edit = page.getByRole('button', { name: '编辑路线', exact: true });
    try {
        await page.goto(routesUrl);
        await expect.poll(() => api.requests).toContain(firstRouteKey);
        await expect(page.getByText('正在加载路线详情…')).toBeVisible();
        await second.click();
        await expect(second).toHaveAttribute('aria-pressed', 'true');
        await expect(edit).toBeEnabled();
    } finally {
        releaseFirst.resolve();
    }

    await expect(page.locator('html')).toHaveAttribute('data-old-route-response', 'read');
    await expect(page).toHaveURL(/route=route-2/);
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(edit).toBeEnabled();
    await page.getByRole('button', { name: /更多/ }).click();
    await page.getByRole('menuitem', { name: '路线信息' }).click();
    const info = page.getByRole('dialog', { name: '路线信息' });
    await expect(info.getByText(secondRoute.description)).toBeVisible();
    await expect(info.getByText('迟到的第一条路线详情')).toHaveCount(0);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('共享章节任务新建默认必修，两条旧任务可分别补设必修和选修', async ({ page }) => {
    type TaskFields = { name: string; description: string; estimated_minutes: number; counts_toward_progress: boolean };
    type Requirement = 'required' | 'optional';
    type TaskFixture = TaskFields & { task_id: string; no: string; revision: string; requirement: Requirement | null };
    const fields = { description: '', estimated_minutes: 30, counts_toward_progress: false };
    const tasks: TaskFixture[] = [
        { ...fields, task_id: 'old-1', name: '旧任务一', no: '1', revision: 'rev-1', requirement: null },
        {
            ...fields,
            task_id: 'old-2',
            name: '旧任务二',
            no: '2',
            revision: 'rev-2',
            requirement: null,
            counts_toward_progress: true,
        },
    ];
    const tasksPath = detailKey.slice(4) + '/chapters/chapter-1/tasks';
    const createKey = 'POST ' + tasksPath;
    const firstKey = 'PUT ' + tasksPath + '/old-1';
    const secondKey = 'PUT ' + tasksPath + '/old-2';

    /**
     * 模拟服务端更新任务，保留省略的修读要求并生成新版本。
     *
     * @param index 章节中待更新的任务索引。
     * @returns 当前任务的模拟请求处理函数。
     */
    function editTask(index: number): MockHandler {
        return (interception) => {
            const {
                expected_revision,
                requirement,
                ...input
            }: TaskFields & {
                expected_revision: string;
                requirement?: Requirement;
            } = interception.request().postDataJSON();
            const current = tasks[index];
            if (expected_revision !== current.revision) return interception.fulfill({ status: 409, json: {} });
            tasks[index] = {
                ...current,
                ...input,
                requirement: requirement === undefined ? current.requirement : requirement,
                revision: current.revision + '-saved',
            };
            return interception.fulfill({ status: 204 });
        };
    }

    const api = await mockLearningApi(page, {
        'GET /api/auth/learning/capabilities': (interception) =>
            interception.fulfill({ json: { can_write_tasks: true } }),
        [detailKey]: (interception) =>
            interception.fulfill({
                json: {
                    ...courseDetail,
                    chapters: [{ ...courseDetail.chapters[0], tasks }, courseDetail.chapters[1]],
                },
            }),
        [createKey]: (interception) => {
            const input: TaskFields & { task_id: string; requirement: Requirement } = interception
                .request()
                .postDataJSON();
            tasks.push({ ...input, no: '3', revision: 'rev-3' });
            return interception.fulfill({ status: 204 });
        },
        [firstKey]: editTask(0),
        [secondKey]: editTask(1),
    });
    await page.goto(routesUrl + '?view=courses');
    await page
        .getByRole('row')
        .filter({ hasText: courseName })
        .getByRole('button', { name: courseName, exact: true })
        .click();
    await page.getByRole('button', { name: /回归章节一/ }).click();
    const panel = page.getByRole('region', { name: /本章任务/ });
    const first = panel.getByRole('listitem').filter({ hasText: '旧任务一' });
    const second = panel.getByRole('listitem').filter({ hasText: '旧任务二' });
    const create = page.getByRole('dialog', { name: '新增任务' });
    const edit = page.getByRole('dialog', { name: '修改任务' });
    await expect(first.getByText('修读要求：未设置')).toBeVisible();
    await expect(second.getByText('修读要求：未设置')).toBeVisible();

    await panel.getByRole('button', { name: '新增任务' }).click();
    await expect(create.getByRole('radio', { name: '必修' })).toBeChecked();
    await expect(create.getByRole('checkbox', { name: '计入学习进度' })).not.toBeChecked();
    await create.getByRole('textbox', { name: '任务名称' }).fill('回归新任务');
    await create.getByRole('button', { name: '保存', exact: true }).click();
    const created = panel.getByRole('listitem').filter({ hasText: '回归新任务' });
    await expect(created.getByText('修读要求：必修')).toBeVisible();
    await expect(created.getByText('不计入学习进度')).toBeVisible();

    // 只修改具体要求，验证未补选时请求省略 requirement。
    await first.getByRole('button', { name: '修改', exact: true }).click();
    await expect(edit.getByRole('radiogroup', { name: '修读要求（未设置）' })).toBeVisible();
    await expect(edit.getByRole('radio', { name: '必修' })).not.toBeChecked();
    await expect(edit.getByRole('radio', { name: '选修' })).not.toBeChecked();
    await edit.getByRole('textbox', { name: '具体要求' }).fill('仅更新描述');
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await expect(first.getByText('仅更新描述')).toBeVisible();
    await expect(first.getByText('修读要求：未设置')).toBeVisible();

    await first.getByRole('button', { name: '修改', exact: true }).click();
    await edit.getByRole('radio', { name: '必修' }).check();
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await expect(first.getByText('修读要求：必修')).toBeVisible();
    await expect(first.getByText('不计入学习进度')).toBeVisible();
    await expect(second.getByText('修读要求：未设置')).toBeVisible();

    await second.getByRole('button', { name: '修改', exact: true }).click();
    await expect(edit.getByRole('radiogroup', { name: '修读要求（未设置）' })).toBeVisible();
    await edit.getByRole('radio', { name: '选修' }).check();
    await edit.getByRole('button', { name: '保存', exact: true }).click();
    await expect(second.getByText('修读要求：选修')).toBeVisible();
    await expect(second.getByText('计入学习进度', { exact: true })).toBeVisible();
    await expect(first.getByText('修读要求：必修')).toBeVisible();

    // 再次点击已选值仍保持选中，且没有用于清空的第三个选项。
    await second.getByRole('button', { name: '修改', exact: true }).click();
    const requirements = edit.getByRole('radiogroup', { name: '修读要求', exact: true });
    await expect(requirements.getByRole('radio')).toHaveCount(2);
    const optional = requirements.getByRole('radio', { name: '选修' });
    await expect(optional).toBeChecked();
    await optional.click();
    await expect(optional).toBeChecked();

    expect(api.writes).toEqual([
        {
            key: createKey,
            payload: {
                ...fields,
                estimated_minutes: null,
                name: '回归新任务',
                task_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
                requirement: 'required',
            },
        },
        {
            key: firstKey,
            payload: { ...fields, name: '旧任务一', description: '仅更新描述', expected_revision: 'rev-1' },
        },
        {
            key: firstKey,
            payload: {
                ...fields,
                name: '旧任务一',
                description: '仅更新描述',
                expected_revision: 'rev-1-saved',
                requirement: 'required',
            },
        },
        {
            key: secondKey,
            payload: {
                ...fields,
                name: '旧任务二',
                counts_toward_progress: true,
                expected_revision: 'rev-2',
                requirement: 'optional',
            },
        },
    ]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

function releaseFixture(routeId: string, name: string) {
    return {
        route_id: routeId,
        published_at: savedStamp,
        published_updated_at: initialStamp,
        snapshot: {
            name,
            description: '发布时的路线说明',
            stages: [
                {
                    name: '发布时的第一阶段',
                    courses: [{ course_id: 'snapshot-only-course', name: '发布时的课程名称' }],
                },
                { name: '发布时的第二阶段', courses: [] },
            ],
        },
    };
}

test('课程目录二次确认停用与启用，刷新后回读状态', async ({ page }) => {
    const patch = 'PATCH /api/auth/learning/courses/course-1/availability';
    let item = { ...course, updated_at: initialStamp, latest_version_number: 1 };
    let mayManage = true;
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (request) =>
            request.fulfill({
                json: {
                    id: 'qa',
                    name: '测试管理员',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true },
                },
            }),
        'GET /api/auth/learning/capabilities': (request) =>
            request.fulfill({
                json: {
                    can_manage_course_availability: mayManage,
                },
            }),
        [coursesKey]: (request) => request.fulfill({ json: { items: [item], next_offset: null } }),
        [patch]: (request) => {
            const { disabled } = request.request().postDataJSON() as { disabled: boolean };
            item = { ...item, status: disabled ? 'disabled' : 'active', updated_at: savedStamp };
            return request.fulfill({ json: item });
        },
    });

    await page.goto(routesUrl + '?view=courses');
    const row = page.getByRole('row').filter({ hasText: courseName });
    const stop = row.getByRole('button', { name: '停用', exact: true });
    const start = row.getByRole('button', { name: '启用', exact: true });
    const dialog = page.getByRole('dialog', { name: '停用课程' });

    await stop.click();
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(api['writes']).toEqual([]);
    await stop.click();
    await dialog.getByRole('button', { name: '确认停用' }).click();
    await expect(row.getByText('已停用', { exact: true })).toBeVisible();
    await page.reload();
    await expect(row.getByText('已停用', { exact: true })).toBeVisible();
    await start.click();
    await page.getByRole('dialog', { name: '启用课程' }).getByRole('button', { name: '确认启用' }).click();
    await expect(row.getByText('可用', { exact: true })).toBeVisible();
    expect(api['writes']).toEqual([
        { key: patch, payload: { disabled: true, expected_updated_at: initialStamp } },
        { key: patch, payload: { disabled: false, expected_updated_at: savedStamp } },
    ]);
    mayManage = false;
    await page.reload();
    await expect(row.getByRole('button', { name: courseName })).toBeVisible();
    await expect(stop).toHaveCount(0);
    expect(api['unexpected']).toEqual([]);
    expect(api['pageErrors']).toEqual([]);
});

test('课程移出当前编排后仍保留最近发布快照引用，目录按路线去重', async ({ page }) => {
    const releasedName = '回归学习路线发布时的名称';
    const publishedCourse = { course_id: course.course_id, name: '发布时的课程名称' };
    const releasedStages = [{ name: '初阶', courses: [publishedCourse] }];
    const api = await mockLearningApi(
        page,
        {
            [firstRouteKey]: (request) =>
                request.fulfill({
                    json: {
                        route_id: 'route-1',
                        name: routeName,
                        period: '2026-2027',
                        status: 'draft',
                        updated_at: savedStamp,
                        stages: [{ stage_id: 'stage-1', level: '初阶', courses: [] }],
                    },
                }),
            [secondRouteKey]: (request) =>
                request.fulfill({
                    json: {
                        ...secondRoute,
                        stages: [{ stage_id: 'stage-2', level: '中阶', courses: [{ course_id: course.course_id }] }],
                    },
                }),
            [firstRouteKey + '/release']: (request) =>
                request.fulfill({
                    json: {
                        ...releaseFixture('route-1', releasedName),
                        snapshot: { name: releasedName, description: '', stages: releasedStages },
                    },
                }),
            [secondRouteKey + '/release']: (request) =>
                request.fulfill({
                    json: {
                        ...releaseFixture(secondRoute.route_id, secondRoute.name),
                        snapshot: { name: secondRoute.name, description: '', stages: releasedStages },
                    },
                }),
        },
        true,
    );

    await page.goto(routesUrl + '?view=courses');
    const row = page.getByRole('row').filter({ hasText: courseName });
    await row.getByRole('button', { name: '2 条路线', exact: true }).click();
    const catalogReferences = page.getByRole('dialog', { name: '路线引用', exact: true });
    await expect(catalogReferences.getByRole('listitem')).toHaveText([routeName, secondRoute.name]);
    await page.keyboard.press('Escape');
    await expect(catalogReferences).toBeHidden();

    await row.getByRole('button', { name: courseName, exact: true }).click();
    await page.getByRole('button', { name: /回归章节一/ }).click();
    await page.getByRole('button', { name: '查看引用' }).click();
    const references = page.getByRole('dialog', { name: '课程路线引用' }).getByRole('listitem');
    await expect(references.filter({ hasText: releasedName })).toHaveText(/最近发布快照$/);
    await expect(references.filter({ hasText: routeName }).filter({ hasText: /当前编排$/ })).toHaveCount(0);
    const secondReferences = references.filter({ hasText: secondRoute.name });
    await expect(secondReferences.filter({ hasText: /当前编排$/ })).toHaveCount(1);
    await expect(secondReferences.filter({ hasText: /最近发布快照$/ })).toHaveCount(1);
    await expect(references).toHaveCount(3);
    expect(api.requests).toContain(thirdRouteKey + '/release');
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

async function openPublishedPreview(page: Page) {
    await page.getByRole('button', { name: /^预览(?: down)?$/ }).click();
    await page.getByRole('menuitem', { name: '已发布预览' }).click();
    return page.getByRole('dialog', { name: '已发布预览' });
}

test('只读管理员的已发布预览仅展示固化快照', async ({ page }) => {
    const releaseKey = firstRouteKey + '/release';
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (request) => request.fulfill({ json: { id: 'qa', name: '只读管理员', role: 'admin' } }),
        'GET /api/auth/learning/capabilities': (request) => request.fulfill({ json: { can_write_routes: false } }),
        [releaseKey]: (request) => request.fulfill({ json: releaseFixture('route-1', '已发布的路线名称') }),
    });
    await page.goto(routesUrl);
    await expect(page.getByRole('button', { name: routeName, exact: true })).toBeVisible();
    expect(api.requests).not.toContain(releaseKey);
    const preview = await openPublishedPreview(page);
    await expect(preview.getByRole('heading', { name: '已发布的路线名称' })).toBeVisible();
    await expect(preview.getByText('发布时的路线说明')).toBeVisible();
    await expect(preview.getByRole('heading', { level: 5 })).toHaveText(['发布时的第一阶段', '发布时的第二阶段']);
    await expect(preview.getByRole('listitem')).toHaveText(['发布时的课程名称']);
    await expect(preview.getByText(courseName, { exact: true })).toHaveCount(0);
    await expect(preview.getByText(routeName, { exact: true })).toHaveCount(0);
    expect(api.requests.filter((key) => key === releaseKey)).toHaveLength(1);
    expect(api.requests).not.toContain(coursesKey + '/snapshot-only-course');
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
});

test('预览遇到 404 和服务故障不回退草稿，重试后读取快照', async ({ page }) => {
    const releaseKey = firstRouteKey + '/release';
    let attempts = 0;
    const api = await mockLearningApi(page, {
        [releaseKey]: (request) => {
            attempts += 1;
            if (attempts === 1) return request.fulfill({ status: 404, json: { detail: 'no release' } });
            if (attempts === 2) return request.fulfill({ status: 503, json: {} });
            return request.fulfill({ json: releaseFixture('route-1', '重试后加载的快照') });
        },
    });
    await page.goto(routesUrl);
    const preview = await openPublishedPreview(page);
    await expect(preview.getByRole('alert')).toHaveText(/该路线暂无已发布快照，或路线已不存在。/);
    await expect(preview.getByText(routeName, { exact: true })).toHaveCount(0);
    const retry = preview.getByRole('button', { name: '重试', exact: true });
    await retry.click();
    await expect(preview.getByRole('alert')).toHaveText(/共享路线暂时不可用/);
    await retry.click();
    await expect(preview.getByRole('heading', { name: '重试后加载的快照' })).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('浏览器返回切换路线时，迟到的快照不会出现在新路线预览', async ({ page }) => {
    const secondRelease = secondRouteKey + '/release';
    const pending = Promise.withResolvers<void>();
    const replyDone = Promise.withResolvers<void>();
    const api = await mockLearningApi(
        page,
        {
            [firstRouteKey + '/release']: (request) =>
                request.fulfill({ json: releaseFixture('route-1', '当前路线快照') }),
            [secondRelease]: async (request) => {
                await pending.promise;
                // 取消读取后，Playwright 仍可收到已发出的 mock 响应动作。
                await request.fulfill({ json: releaseFixture('route-2', '迟到的路线快照') });
                replyDone.resolve();
            },
        },
        true,
    );
    await page.goto(routesUrl);
    await page.getByRole('button', { name: secondRoute.name, exact: true }).click();
    await expect(page).toHaveURL(/route=route-2$/);
    const prior = await openPublishedPreview(page);
    await expect(prior.getByRole('status')).toHaveText(/正在加载已发布快照/);
    await expect.poll(() => api.requests.includes(secondRelease)).toBe(true);
    await page.goBack();
    await expect(prior).toBeHidden();
    const current = await openPublishedPreview(page);
    await expect(current.getByRole('heading', { name: '当前路线快照' })).toBeVisible();
    pending.resolve();
    await replyDone.promise;
    await expect(current.getByRole('heading', { name: '当前路线快照' })).toBeVisible();
    await expect(current.getByText('迟到的路线快照')).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

// 历史引用采用指定版本，保存请求与右栏都以该版本为准。
test('路线显式采用旧发布版本并显示固定章节', async ({ page }) => {
    const version = { version_id: '00000000-0000-4000-8000-000000000001', version_number: 1, name: '旧版课程' };
    const newer = { ...version, version_id: '00000000-0000-4000-8000-000000000002', version_number: 2 };
    const api = await mockLearningApi(page, {
        [detailKey + '/versions']: (route) => route.fulfill({ json: { items: [newer, version], next_offset: null } }),
        [detailKey + '/versions/' + version.version_id]: (route) =>
            route.fulfill({
                json: {
                    ...version,
                    snapshot: {
                        ...courseDetail,
                        name: version.name,
                        chapters: [{ chapter_id: 'old-chapter', name: '快照独有章节', no: '1', tasks: [] }],
                    },
                },
            }),
    });
    await page.goto(routesUrl);
    await page.getByRole('button', { name: '编辑路线', exact: true }).click();
    await page.getByRole('button', { name: '选择版本' }).click();
    await page.getByRole('combobox', { name: '选择发布版本' }).click();
    await page.getByText('v1 · 旧版课程', { exact: true }).click();
    await page.getByRole('button', { name: '采用此版本' }).click();
    await expect(page.getByText('快照独有章节', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByText('路线草稿已保存。')).toBeVisible();
    expect(api.writes[0]).toMatchObject({
        key: draftKey,
        payload: {
            stages: [
                {
                    courses: [
                        {
                            course_id: course.course_id,
                            course_version_id: version.version_id,
                        },
                    ],
                },
            ],
        },
    });
});

// 在课程页内编辑章节并保存，再用保存返回的令牌发布独立版本。
test('课程页内增删排序并发布已保存草稿', async ({ page }) => {
    const revision = 'a'.repeat(64);
    const savedRevision = 'b'.repeat(64);
    let detail = { ...courseDetail, draft_revision: revision, periods: ['2026-2027'], level: '初阶' };
    let versions: object[] = [];
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (route) =>
            route.fulfill({
                json: {
                    id: 'qa',
                    name: '测试管理员',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true },
                },
            }),
        'GET /api/auth/learning/capabilities': (route) => route.fulfill({ json: { can_write_course_versions: true } }),
        [detailKey]: (route) => route.fulfill({ json: detail }),
        [detailKey + '/versions']: (route) => route.fulfill({ json: { items: versions, next_offset: null } }),
        ['PUT ' + detailKey.slice(4) + '/draft']: (route) => {
            const body = route.request().postDataJSON();
            detail = {
                ...detail,
                ...body,
                draft_revision: savedRevision,
                chapters: body.chapters.map((chapter: (typeof detail.chapters)[number], index: number) => ({
                    ...chapter,
                    chapter_id: chapter.chapter_id ?? 'new-chapter',
                    no: String(index + 1),
                })),
            };
            return route.fulfill({ json: detail });
        },
        ['POST ' + detailKey.slice(4) + '/versions']: (route) => {
            const version = { version_id: 'v1', version_number: 1, name: detail.name, draft_revision: savedRevision };
            versions = [version];
            return route.fulfill({ status: 201, json: version });
        },
    });
    await page.goto(routesUrl + '?view=courses&course=course-1');
    await page.getByRole('button', { name: '编辑课程' }).click();
    const editor = page.getByRole('region', { name: '课程草稿编辑' });
    await editor.getByLabel('课程名称').fill('改名课程');
    await editor.getByRole('button', { name: '新增章节' }).click();
    await editor.getByLabel('第 3 章名称').fill('新增章节正文');
    await editor.getByRole('button', { name: '上移第 3 章' }).click();
    await editor.getByRole('checkbox', { name: '选择第 1 章' }).check();
    await editor.getByRole('button', { name: '移除所选章节' }).click();
    await page.getByRole('dialog', { name: '移除章节' }).getByRole('button', { name: '移除章节' }).click();
    const publish = editor.getByRole('button', { name: '发布当前已保存草稿' });
    await expect(publish).toBeDisabled();
    await editor.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(editor.getByText('课程草稿已保存。')).toBeVisible();
    await editor.getByRole('textbox', { name: '版本说明' }).fill('章节变更');
    await publish.click();
    await expect(editor.getByText('可用版本已发布。')).toBeVisible();
    expect(api.writes.map(({ payload }) => payload)).toMatchObject([
        {
            expected_revision: revision,
            name: '改名课程',
            chapters: [
                { name: '新增章节正文', tasks: [] },
                { chapter_id: 'chapter-2', name: '回归章节二', tasks: [] },
            ],
        },
        { expected_revision: savedRevision, release_notes: '章节变更' },
    ]);
    expect(api.unexpected).toEqual([]);
});

// 编辑已有课程时同样接入离开拦截：切到路线视图会弹窗，取消后草稿保留，放弃后才导航。
test('编辑已有课程未保存时切换视图会被拦截', async ({ page }) => {
    const revision = 'c'.repeat(64);
    const detail = { ...courseDetail, draft_revision: revision, periods: ['2026-2027'], level: '初阶' };
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (route) =>
            route.fulfill({
                json: {
                    id: 'qa',
                    name: '测试管理员',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true },
                },
            }),
        'GET /api/auth/learning/capabilities': (route) => route.fulfill({ json: { can_write_course_versions: true } }),
        [detailKey]: (route) => route.fulfill({ json: detail }),
        [detailKey + '/versions']: (route) => route.fulfill({ json: { items: [], next_offset: null } }),
    });
    await page.goto(routesUrl + '?view=courses&course=course-1');
    await page.getByRole('button', { name: '编辑课程' }).click();
    const editor = page.getByRole('region', { name: '课程草稿编辑' });
    await editor.getByLabel('课程名称').fill('草稿改名课程');
    const workspaceTabs = page.getByRole('navigation', { name: '学习路径视图' });
    const dialog = page.getByRole('dialog', { name: '离开课程编辑？' });
    const routeTab = workspaceTabs.getByRole('button', { name: '路线管理', exact: true });

    await routeTab.click();
    await expect(dialog.getByText('当前课程有未保存的修改。')).toBeVisible();
    await dialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(dialog).toBeHidden();
    await expect(editor.getByLabel('课程名称')).toHaveValue('草稿改名课程');
    await expect(page).toHaveURL(/course=course-1/);

    await routeTab.click();
    await dialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(/\/learning\/routes$/);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

// 从路线中创建时，发布课程之后仍保留当前路线草稿。
test('路线内新建发布课程并加入当前阶段草稿', async ({ page }) => {
    const createdPath = '/api/auth/learning/courses/new-course';
    const draftRevision = 'a'.repeat(64);
    const release = {
        version_id: '00000000-0000-4000-8000-000000000011',
        version_number: 1,
        draft_revision: draftRevision,
        name: '路线新增课程',
    };
    const snapshot = { ...courseDetail, course_id: 'new-course', name: release.name, draft_revision: draftRevision };
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (route) =>
            route.fulfill({
                json: {
                    id: 'qa',
                    name: '测试管理员',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true },
                },
            }),
        'GET /api/auth/learning/capabilities': (route) =>
            route.fulfill({
                json: {
                    can_create_course: true,
                    can_write_course_versions: true,
                    can_write_routes: true,
                },
            }),
        'POST /api/auth/learning/courses': (route) => route.fulfill({ status: 201, json: snapshot }),
        ['PUT ' + createdPath + '/draft']: async (route) =>
            route.fulfill({ json: { ...snapshot, ...route.request().postDataJSON() } }),
        ['GET ' + createdPath]: (route) => route.fulfill({ json: snapshot }),
        ['GET ' + createdPath + '/versions']: (route) => route.fulfill({ json: { items: [], next_offset: null } }),
        ['POST ' + createdPath + '/versions']: (route) => route.fulfill({ status: 201, json: release }),
        ['GET ' + createdPath + '/versions/' + release.version_id]: (route) =>
            route.fulfill({
                json: {
                    ...release,
                    snapshot,
                },
            }),
    });
    await page.goto(routesUrl);
    await page
        .getByRole('region', { name: '阶段课程列表' })
        .getByRole('button', { name: /新建课程/ })
        .click();
    await page.getByLabel('课程名称').fill(release.name);
    await page.getByRole('button', { name: '保存为可用版本' }).click();
    await expect(page.getByText('课程已发布并加入路线草稿。请保存路线草稿。')).toBeVisible();
    await expect(page.getByRole('heading', { name: '路线新增课程', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByText('路线草稿已保存。')).toBeVisible();
    expect(api.writes[0]).toMatchObject({ payload: { require_course_version: true } });
    expect(api.writes.find((write) => write.key === draftKey)).toMatchObject({
        key: draftKey,
        payload: {
            stages: [
                {
                    courses: [
                        { course_id: course.course_id },
                        { course_id: 'new-course', course_version_id: release.version_id },
                    ],
                },
            ],
        },
    });
});

// 正式路线引用一个不可变版本，草稿仍使用 fixture 的原始正文。
function fixedRoute(versionId: string): MockHandler {
    return (route) =>
        route.fulfill({
            json: {
                route_id: 'route-1',
                name: routeName,
                period: '2026-2027',
                status: 'draft',
                updated_at: initialStamp,
                stages: [
                    {
                        stage_id: 'stage-1',
                        level: '初阶',
                        courses: [
                            {
                                course_id: course.course_id,
                                name: courseName,
                                course_version_id: versionId,
                                course_version_number: 2,
                            },
                        ],
                    },
                ],
            },
        });
}

function fixedCourseVersion(versionId: string, firstChapterName: string, courseId = course.course_id) {
    return {
        version_id: versionId,
        name: courseName,
        version_number: 2,
        draft_revision: 'a'.repeat(64),
        snapshot: {
            ...courseDetail,
            course_id: courseId,
            chapters: [{ ...courseDetail.chapters[0], name: firstChapterName }, courseDetail.chapters[1]],
        },
    };
}

// 用不同章节正文验证两个入口都读取固定快照，只有显式前往草稿才读取当前正文。
test('固定路线引用与章节设置区分发布版本和草稿', async ({ page }) => {
    const versionId = '00000000-0000-4000-8000-000000000021';
    const versionKey = detailKey + '/versions/' + versionId;
    const frozenChapter = '已发布的第一章';
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (route) =>
            route.fulfill({
                json: {
                    id: 'qa',
                    name: '测试管理员',
                    role: 'super_admin',
                    write_capabilities: { business_admin: true },
                },
            }),
        'GET /api/auth/learning/capabilities': (route) =>
            route.fulfill({ json: { can_write_tasks: true, can_write_course_versions: true } }),
        [firstRouteKey]: fixedRoute(versionId),
        [versionKey]: (route) => route.fulfill({ json: fixedCourseVersion(versionId, frozenChapter) }),
        [detailKey + '/versions']: (route) => route.fulfill({ json: { items: [], next_offset: null } }),
    });
    const courseReads = () => api.requests.filter((key) => [versionKey, detailKey].includes(key));

    await page.goto(routesUrl);
    const courseList = page.getByRole('region', { name: '阶段课程列表' });
    const panel = page.getByRole('region', { name: '课程章节与详情' });
    await expect(panel.getByRole('button', { name: /已发布的第一章/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: /回归章节一/ })).toHaveCount(0);
    expect(courseReads()).toEqual([versionKey]);
    await courseList.getByRole('link', { name: courseName + ' v2', exact: true }).click();
    await expect(page).toHaveURL(
        (url) => url.searchParams.get('version') === versionId && url.searchParams.get('routeSource') === 'route-1',
    );
    await expect(page.getByText(/可用版本快照/)).toBeVisible();
    const body = page.getByRole('region', { name: '课程详情正文' });
    const chapter = body.getByRole('button', { name: /已发布的第一章/ });
    await expect(chapter).toBeVisible();
    await expect(body.getByRole('button', { name: /回归章节一/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '编辑课程', exact: true })).toHaveCount(0);
    expect(courseReads()).toEqual([versionKey, versionKey]);
    await chapter.click();
    await expect(body.getByRole('heading', { name: frozenChapter, exact: true })).toBeVisible();
    await expect(body.getByRole('button', { name: '新增任务' })).toHaveCount(0);
    await body.getByRole('button', { name: '章节设置' }).click();
    const settings = page.getByRole('dialog', { name: '章节设置' });
    await expect(settings.getByRole('button', { name: '前往编辑本章信息' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await body.getByRole('button', { name: '返回课程章节' }).click();
    await expect(chapter).toBeVisible();
    expect(courseReads()).toEqual([versionKey, versionKey]);

    // 直接返回原路线，再从相同章节显式进入草稿。
    await page.goto(routesUrl);
    await panel.getByRole('button', { name: /已发布的第一章/ }).click();
    expect(courseReads()).toEqual([versionKey, versionKey, versionKey]);
    await panel.getByRole('button', { name: '前往课程草稿' }).click();
    await expect(page).toHaveURL(
        (url) => !url.searchParams.has('version') && url.searchParams.get('chapter') === 'chapter-1',
    );
    await expect(body.getByRole('heading', { name: '回归章节一', exact: true })).toBeVisible();
    await expect(body.getByRole('heading', { name: frozenChapter, exact: true })).toHaveCount(0);
    expect(courseReads()).toEqual([versionKey, versionKey, versionKey, detailKey]);
    await expect(page.getByText(routeName + '当前编排引用：v2')).toBeVisible();
    await expect(page.getByText('当前内容：独立课程草稿')).toBeVisible();
    await page.getByRole('button', { name: '查看引用' }).click();
    const references = page.getByRole('dialog', { name: '课程路线引用' });
    await expect(references).toContainText(routeName + ' · v2');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '上一章' })).toBeDisabled();
    await page.getByRole('button', { name: '下一章' }).click();
    await expect(page.getByRole('button', { name: '下一章' })).toBeDisabled();
    await page.getByRole('button', { name: '章节设置' }).click();
    await expect(settings).toContainText('回归章节二');
    await expect(settings).toContainText('共享课程未提供本章要点');
    await settings.getByRole('button', { name: '前往编辑本章信息' }).click();
    await expect(page.getByRole('textbox', { name: '第 2 章名称' })).toBeFocused();
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

// 两种错配分别落在两个详情入口，每次重试只读取原来的固定版本。
for (const { view, field } of [
    { view: '路线右栏', field: '版本 ID' },
    { view: '课程库', field: '快照课程 ID' },
]) {
    test(view + '拒绝固定版本的' + field + '错配且重试不读草稿', async ({ page }) => {
        const versionId = '00000000-0000-4000-8000-000000000021';
        const versionKey = detailKey + '/versions/' + versionId;
        const fixedChapter = '重试返回的固定正文';
        let hasMismatch = true;
        const api = await mockLearningApi(page, {
            [firstRouteKey]: fixedRoute(versionId),
            [detailKey + '/versions']: (route) => route.fulfill({ json: { items: [], next_offset: null } }),
            [versionKey]: (route) => {
                const response =
                    view === '路线右栏'
                        ? fixedCourseVersion('00000000-0000-4000-8000-000000000022', '不应展示的正文')
                        : fixedCourseVersion(versionId, '不应展示的正文', 'other-course');

                return route.fulfill({
                    json: hasMismatch ? response : fixedCourseVersion(versionId, fixedChapter),
                });
            },
        });

        const isRoute = view === '路线右栏';
        const query = '?view=courses&course=' + course.course_id + '&version=' + versionId + '&routeSource=route-1';
        await page.goto(routesUrl + (isRoute ? '?route=route-1' : query));
        const body = page.getByRole('region', { name: isRoute ? '课程章节与详情' : '课程详情正文' });
        const retry = body.getByRole('button', { name: isRoute ? /^重 ?试$/ : '重试课程详情', exact: true });
        // 直链只后台读取路线引用，等目录完成后再对比重试前后的读取记录。
        if (!isRoute) await expect.poll(() => api.requests).toContain(firstRouteKey + '/release');
        await expect(body.getByText('未读取到指定课程版本')).toBeVisible();
        await expect(body.getByRole('button', { name: /不应展示的正文|回归章节一/ })).toHaveCount(0);
        expect(api.requests.filter((key) => key === detailKey || key === versionKey)).toEqual([versionKey]);
        const directories = [coursesKey, routesKey, detailKey + '/versions'];
        const before = api.requests.filter((key) => directories.includes(key));

        hasMismatch = false;
        await retry.click();
        await expect(body.getByRole('button', { name: new RegExp(fixedChapter) })).toBeVisible();
        await expect(retry).toBeHidden();
        expect(api.requests.filter((key) => key === detailKey || key === versionKey)).toEqual([versionKey, versionKey]);
        expect(api.requests.filter((key) => directories.includes(key))).toEqual(before);
        expect(api.writes).toEqual([]);
        expect(api.unexpected).toEqual([]);
        expect(api.pageErrors).toEqual([]);
    });
}

test('切换路线后迟到的固定课程正文不会覆盖新目标', async ({ page }) => {
    const versionId = '00000000-0000-4000-8000-000000000021';
    const versionKey = detailKey + '/versions/' + versionId;
    const release = Promise.withResolvers<void>();
    // 遵循同文件路线竞态用例：只让迟到的响应绕过传输取消，再观察页面有机会处理它。
    await page.addInitScript((path) => {
        const fetchFromPage = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            if (typeof input !== 'string' || new URL(input, location.href).pathname !== path)
                return fetchFromPage(input, init);
            const response = await fetchFromPage(input, { ...init, signal: null });
            const readJson = response.json.bind(response);
            response.json = async () => {
                const body = await readJson();
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        document.documentElement.dataset.lateCourseRead = 'done';
                    }),
                );
                return body;
            };
            return response;
        };
    }, versionKey.slice('GET '.length));
    const api = await mockLearningApi(
        page,
        {
            [firstRouteKey]: fixedRoute(versionId),
            [secondRouteKey]: (route) =>
                route.fulfill({
                    json: {
                        ...secondRoute,
                        stages: [{ stage_id: 'stage-2', level: '初阶', courses: [{ course_id: course.course_id }] }],
                    },
                }),
            [versionKey]: async (route) => {
                await release.promise;
                await route.fulfill({ json: fixedCourseVersion(versionId, '迟到的固定章节') });
            },
        },
        true,
    );
    const panel = page.getByRole('region', { name: '课程章节与详情' });
    const draftChapter = panel.getByRole('button', { name: /回归章节一/ });
    const routes = page.getByRole('navigation', { name: '具体学习路线' });
    try {
        await page.goto(routesUrl + '?route=route-1');
        await expect.poll(() => api.requests).toContain(versionKey);
        await routes.getByRole('button', { name: secondRoute.name, exact: true }).click();
        await expect(draftChapter).toBeVisible();
    } finally {
        release.resolve();
    }

    await expect(page.locator('html')).toHaveAttribute('data-late-course-read', 'done');
    await expect(page).toHaveURL((url) => url.searchParams.get('route') === secondRoute.route_id);
    await expect(draftChapter).toBeVisible();
    await expect(panel.getByRole('button', { name: /迟到的固定章节/ })).toHaveCount(0);
    expect(api.requests.filter((key) => key === detailKey || key === versionKey)).toEqual([versionKey, detailKey]);
    expect(api.writes).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(api.pageErrors).toEqual([]);
});

test('课程库查看发布历史并复制为可编辑草稿', async ({ page }) => {
    const current = { ...courseDetail, draft_revision: 'old-draft' };
    const target = { ...current, course_id: 'course-copy', name: courseName + '（副本）', status: 'draft' };
    const version = { version_id: 'version-1', version_number: 1, name: '历史课名' };
    const history = 'GET /api/auth/learning/courses/course-1/versions';
    const state = await mockLearningApi(page, {
        'GET /api/auth/me': (r) =>
            r.fulfill({
                json: { id: 'qa', name: '测试超管', role: 'super_admin', write_capabilities: { business_admin: true } },
            }),
        'GET /api/auth/learning/capabilities': (r) =>
            r.fulfill({ json: { can_create_course: false, can_write_course_versions: true } }),
        [coursesKey]: (r) =>
            r.fulfill({ json: { items: [{ ...course, latest_version_number: 1 }], next_offset: null } }),
        [detailKey]: (r) => r.fulfill({ json: current }),
        [history]: (r) => r.fulfill({ json: { items: [version], next_offset: null } }),
        [history + '/version-1']: (r) => r.fulfill({ json: { snapshot: { ...current, name: version.name } } }),
        'POST /api/auth/learning/courses/course-1/copy': (r) => r.fulfill({ status: 201, json: target }),
        'GET /api/auth/learning/courses/course-copy': (r) => r.fulfill({ json: target }),
        'GET /api/auth/learning/courses/course-copy/versions': (r) =>
            r.fulfill({ json: { items: [], next_offset: null } }),
    });
    await page.goto(routesUrl + '?view=courses');
    const row = page.getByRole('row', { name: /回归课程/ });
    await expect(row).toContainText('v1');
    await row.getByRole('button', { name: '查看版本' }).click();
    const historyDialog = page.getByRole('dialog', { name: '查看版本' });
    await historyDialog.getByLabel('查看历史版本').selectOption('version-1');
    await expect(historyDialog.getByRole('region', { name: '只读历史快照' })).toContainText('历史课名');
    await expect(historyDialog.getByRole('button', { name: '保存草稿' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await row.getByRole('button', { name: '复制', exact: true }).click();
    await expect(page.getByRole('heading', { name: '课程编辑', exact: true })).toBeVisible();
    await expect(page.getByLabel('课程名称', { exact: true })).toHaveValue(target.name);
    await expect(page.getByText('暂无发布版本')).toBeVisible();
    expect(state.writes).toEqual([{ key: 'POST /api/auth/learning/courses/course-1/copy', payload: null }]);
    expect(state.unexpected).toEqual([]);
});

test('路线名单在保存前预览影响，移出可撤销且取消不提交', async ({ page }) => {
    const student = {
        student_id: 'student-1',
        account: 'learner',
        name: '原有学员',
        school: '深圳大学',
        grade: '2024级',
        department: '工程部',
        identities: ['student', 'ta'],
    };
    const api = await mockLearningApi(page, {
        'GET /api/auth/learning/students': (request) =>
            request.fulfill({ json: { students: [{ ...student, route_id: 'route-1', route_name: routeName }] } }),
        [firstRouteKey + '/recipients']: (request) =>
            request.fulfill({
                json: { revision: rosterRevision, published_at: null, students: [student] },
            }),
    });

    await page.goto(routesUrl);
    await page.getByRole('button', { name: /适用成员/ }).click();
    const dialog = page.getByRole('dialog', { name: '适用成员' });
    const preview = dialog.getByRole('status', { name: '名单变动预览' });
    await expect(dialog.getByText('深圳大学')).toBeVisible();
    await expect(dialog.getByText('2024级')).toBeVisible();
    await expect(dialog.getByText('工程部')).toBeVisible();
    await expect(dialog.getByText('助教').first()).toBeVisible();
    const schoolFilter = dialog.getByRole('combobox', { name: '学校筛选' });
    await schoolFilter.click();
    await page.getByText('深圳大学', { exact: true }).last().click();
    await expect(dialog.getByRole('button', { name: '移出当前筛选结果 · 1 人' })).toBeVisible();
    const remove = dialog.getByRole('button', { name: '移出学员 原有学员 learner' });
    const undo = dialog.getByRole('button', { name: '撤销移出 原有学员 learner' });

    await expect(preview).toContainText('已选成员 · 1 人');
    await remove.click();
    await expect(preview).toContainText('待移出 1 人');
    await expect(preview).toContainText('已选成员 · 0 人');
    await undo.click();
    await expect(preview).toContainText('已选成员 · 1 人');
    await expect(dialog.getByRole('button', { name: '保存名单' })).toBeDisabled();
    await remove.click();
    await dialog.getByRole('button', { name: /取\s*消/ }).click();
    await expect(dialog).toHaveCount(0);
    expect(api.writes).toEqual([]);
});

test('路线名单批量操作仅处理本次搜索结果，转入须确认', async ({ page }) => {
    const original = { student_id: 'stay', account: 'old', name: '原有学员' };
    const unassigned = {
        student_id: 'new',
        account: 'new',
        name: '未分配学员',
        route_id: null,
        route_name: null,
        school: '深圳大学',
        grade: '2024级',
        department: '工程部',
        identities: ['student'],
    };
    const transfer = {
        student_id: 'move',
        account: 'move',
        name: '转入学员',
        route_id: 'route-2',
        route_name: '原路线',
        school: '广东医科大学',
        grade: '2025级',
        department: '培训部',
        identities: ['student', 'ta'],
    };
    const publishedAt = '2026-01-03T00:00:00Z';
    const writeKey = 'PUT ' + routePath + '/recipients';
    let students = [original];
    const api = await mockLearningApi(page, {
        [firstRouteKey + '/recipients']: (r) =>
            r.fulfill({
                json: { revision: rosterRevision, published_at: publishedAt, students },
            }),
        'GET /api/auth/learning/students': (r) => r.fulfill({ json: { students: [unassigned, transfer] } }),
        [writeKey]: (r) => {
            students = [original, unassigned, transfer];
            return r.fulfill({ json: { revision: 'new-revision', published_at: publishedAt, students } });
        },
    });

    await page.goto(routesUrl);
    const audience = page.getByRole('button', { name: /适用成员/ });
    const dialog = page.getByRole('dialog', { name: '适用成员', exact: true });
    const candidate = dialog.getByRole('button', { name: '添加 未分配学员 new' });
    for (let i = 0; i < 3; i++) {
        await audience.click();
        await expect(candidate).toBeEnabled();
        await dialog.getByRole('button', { name: /取\s*消/ }).click();
        await expect(dialog).toHaveCount(0);
        await expect(page.locator('.lr-board')).toHaveCount(1);
    }
    await audience.click();
    await dialog.getByRole('textbox', { name: '按姓名或账号搜索成员' }).fill('学员');
    const add = dialog.getByRole('button', { name: '指定当前筛选结果 · 2 人' });
    await add.click();
    const preview = dialog.getByRole('status', { name: '名单变动预览' });
    await expect(preview).toContainText('待新增 1 人 · 待转入 1 人 · 待移出 0 人');
    await dialog.getByRole('button', { name: '移出当前筛选结果 · 2 人' }).click();
    await expect(preview).toContainText('已选成员 · 1 人');
    await add.click();
    await dialog.getByRole('button', { name: '保存名单' }).click();
    const confirmation = page.getByRole('dialog', { name: '确认转入成员' });
    await expect(confirmation.getByRole('row', { name: /转入学员.*move.*原路线/ })).toBeVisible();
    expect(api.writes).toEqual([]);
    await confirmation.getByRole('button', { name: '返回名单' }).click();
    await expect(preview).toContainText('已选成员 · 3 人');
    await dialog.getByRole('button', { name: '保存名单' }).click();
    await confirmation.getByRole('button', { name: '确认转入并保存' }).click();
    await expect(audience).toHaveText(/适用成员 · 3\s*人/);
    expect(api.writes).toEqual([
        {
            key: writeKey,
            payload: {
                student_ids: ['stay', 'new', 'move'],
                expected_revision: rosterRevision,
                expected_assignments: { new: null, move: 'route-2' },
            },
        },
    ]);
    expect(api.unexpected).toEqual([]);
});

test('旧能力缺少版本写权限时不发起独立建课请求', async ({ page }) => {
    const api = await mockLearningApi(page, {
        'GET /api/auth/learning/capabilities': (r) => r.fulfill({ json: { can_create_course: true } }),
    });

    await page.goto(routesUrl + '?view=courses&create=course');
    await expect(page.getByText('当前账号无权新建课程。')).toBeVisible();
    await expect(page.getByRole('button', { name: '保存课程草稿' })).toHaveCount(0);
    expect(api.writes).toEqual([]);
});

test('路线名单只读时不请求写权限专用候选', async ({ page }) => {
    const api = await mockLearningApi(page, {
        'GET /api/auth/me': (r) => r.fulfill({ json: { id: 'qa', name: '只读管理员', role: 'admin' } }),
        'GET /api/auth/learning/capabilities': (r) => r.fulfill({ json: { can_write_routes: false } }),
    });

    await page.goto(routesUrl);
    await page.getByRole('button', { name: /适用成员/ }).click();
    const dialog = page.getByRole('dialog', { name: '适用成员' });

    await expect(dialog.getByText('当前管理员无权搜索学员账号')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '保存名单' })).toBeDisabled();
    expect(api.requests).not.toContain('GET /api/auth/learning/students');
    expect(api.writes).toEqual([]);
});

test('路线名单最多 500 人，批量超出剩余名额不截断提交', async ({ page }) => {
    const students = Array.from({ length: 499 }, (_, i) => ({
        student_id: 's-' + i,
        account: 'qa-' + i,
        name: '成员' + i,
    }));
    const candidates = ['a', 'b'].map((id) => ({
        student_id: id,
        account: id,
        name: '候选' + id,
        route_id: null,
        route_name: null,
        department: '工程部',
        camp_departments: ['2026 年训练营', '2025 年训练营'],
    }));
    const api = await mockLearningApi(page, {
        [firstRouteKey + '/recipients']: (r) =>
            r.fulfill({ json: { revision: rosterRevision, students, published_at: null } }),
        'GET /api/auth/learning/students': (r) => r.fulfill({ json: { students: candidates, next_offset: null } }),
    });

    await page.goto(routesUrl);
    await page.getByRole('button', { name: /适用成员/ }).click();
    const dialog = page.getByRole('dialog', { name: '适用成员' });

    await dialog.getByRole('combobox', { name: '部门筛选' }).click();
    await page.getByText('2025 年训练营', { exact: true }).last().click();
    await expect(dialog.getByRole('button', { name: '指定当前筛选结果 · 2 人' })).toBeDisabled();
    await dialog.getByRole('button', { name: '添加 候选a a' }).click();
    await expect(dialog.getByRole('status', { name: '名单变动预览' })).toContainText('已选成员 · 500 人');
    await expect(dialog.getByRole('button', { name: '添加 候选b b' })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: '保存名单' })).toBeEnabled();
    expect(api.writes).toEqual([]);
});

// 故障只发生在模拟服务里。建课回执丢失后重放同一请求键，已提交的草稿和版本可供回读。
type RecoveryFault = 'create' | 'read' | 'save' | 'conflict' | 'publish' | 'refuse';

async function mockInterruptedCourse(page: Page, fault: RecoveryFault) {
    const id = 'recovery-course';
    const path = '/api/auth/learning/courses/' + id;
    const writes = { creates: [] as Record<string, unknown>[], saves: 0, publishes: 0 };
    const version = {
        version_id: '00000000-0000-4000-8000-000000000012',
        version_number: 1,
        name: '中断恢复课程',
        draft_revision: 'after-publish',
    };
    let detail = {
        ...courseDetail,
        course_id: id,
        name: version.name,
        status: 'draft',
        draft_revision: 'initial',
        level: '初阶',
        chapter_count: 0,
        chapters: [],
        material_notes: null,
    };
    let reads = 0;
    const api = await mockLearningApi(page, {
        'GET /api/auth/learning/capabilities': (r) =>
            r.fulfill({ json: { can_create_course: true, can_write_course_versions: true, can_write_routes: true } }),
        'POST /api/auth/learning/courses': (r) => {
            const body = r.request().postDataJSON();
            writes.creates.push(body);
            if (fault === 'create' && writes.creates.length === 1) return r.abort('connectionreset');
            return r.fulfill({ status: 201, json: detail });
        },
        ['GET ' + path]: (r) => {
            if (fault === 'read' && reads++ === 0) return r.fulfill({ status: 503, json: { detail: '回读中断' } });
            return r.fulfill({ json: detail });
        },
        ['PUT ' + path + '/draft']: (r) => {
            const body = r.request().postDataJSON();

            writes.saves++;
            if (fault === 'refuse' && writes.saves === 1) {
                return r.fulfill({ status: 422, json: { detail: '模拟正文拒绝' } });
            }
            if (body.expected_revision !== detail.draft_revision) {
                return r.fulfill({ status: 409, json: { detail: '过期修订' } });
            }
            detail = { ...detail, ...body, draft_revision: 'ready' };
            if (fault === 'conflict') detail.name = '其他管理员的修订';
            if (fault === 'save' || fault === 'conflict') return r.abort('connectionreset');
            return r.fulfill({ json: detail });
        },
        ['GET ' + path + '/versions']: (r) =>
            r.fulfill({ json: { items: writes.publishes ? [version] : [], next_offset: null } }),
        ['POST ' + path + '/versions']: (r) => {
            writes.publishes++;
            detail = { ...detail, status: 'active', draft_revision: version.draft_revision };
            if (fault === 'publish') return r.abort('connectionreset');
            return r.fulfill({ status: 201, json: version });
        },
        ['GET ' + path + '/versions/' + version.version_id]: (r) =>
            r.fulfill({ json: { ...version, snapshot: detail } }),
        ['GET ' + path + '/assignments']: (r) => r.fulfill({ json: { items: [], can_write: false } }),
    });

    return { ...api, ...version, id, counts: writes };
}

async function startNewCourse(page: Page) {
    await page.goto(routesUrl + '?view=courses&create=course');
    await page.getByLabel('课程名称').fill('中断恢复课程');
    await page.getByLabel('学习材料说明').fill('不写入浏览器存储的课程正文');
}

async function startStageCourse(page: Page) {
    await page.goto(routesUrl);
    await page
        .getByRole('region', { name: '阶段课程列表' })
        .getByRole('button', { name: /新建课程/ })
        .click();
    await page.getByLabel('课程名称').fill('中断恢复课程');
}

for (const stage of [false, true]) {
    test('建课恢复：首次回执丢失后跨刷新沿用原请求键 · ' + (stage ? '路线' : '独立'), async ({ page }) => {
        const api = await mockInterruptedCourse(page, 'create');
        const submit = async () => {
            if (stage) {
                await startStageCourse(page);
                return page.getByRole('button', { name: '保存为可用版本' }).click();
            }
            await startNewCourse(page);
            await page.getByRole('button', { name: '保存课程草稿' }).click();
        };

        await submit();
        await expect(page.getByText(/未能确认课程是否已创建/)).toBeVisible();
        const stored = await page.evaluate(() => JSON.stringify(sessionStorage));
        expect(stored).not.toContain(api.name);
        expect(stored).not.toContain('不写入浏览器存储的课程正文');
        await page.reload();
        await submit();
        await expect.poll(() => api.counts.creates.length).toBe(2);
        const [first, retry] = api.counts.creates;
        expect(first.client_request_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(retry).toEqual(first);
        if (stage) await expect(page.getByText(/课程已发布并加入路线草稿/)).toBeVisible();
        else await expect(page).toHaveURL(/course=recovery-course/);
        expect(api.pageErrors).toEqual([]);
    });
}

for (const fault of ['read', 'refuse', 'save', 'publish'] as const) {
    test('建课恢复：独立课按原记录继续，避免重放已提交步骤 · ' + fault, async ({ page }) => {
        const api = await mockInterruptedCourse(page, fault);
        await startNewCourse(page);
        const save = page.getByRole('button', { name: fault === 'publish' ? '保存为可用版本' : '保存课程草稿' });

        await save.click();
        await expect(page.getByText(/课程记录已创建/)).toBeVisible();
        await save.click();
        await expect(page).toHaveURL(/course=recovery-course/);
        if (fault === 'publish') await expect(page).toHaveURL(/version=00000000-/);
        expect(api.counts.creates).toHaveLength(1);
        expect(api.counts.saves).toBe(fault === 'refuse' ? 2 : 1);
        expect(api.counts.publishes).toBe(fault === 'publish' ? 1 : 0);
        expect(api.pageErrors).toEqual([]);
    });
}

test('建课恢复：其他管理员已修改，不覆盖其草稿或发布', async ({ page }) => {
    const api = await mockInterruptedCourse(page, 'conflict');
    await startNewCourse(page);
    const save = page.getByRole('button', { name: '保存为可用版本' });

    await save.click();
    await expect(page.getByText(/课程记录已创建/)).toBeVisible();
    await save.click();
    await expect(page.getByText(/服务端草稿已变化/)).toBeVisible();
    expect(api.counts.creates).toHaveLength(1);
    expect(api.counts.saves).toBe(1);
    expect(api.counts.publishes).toBe(0);
});

test('建课恢复：独立课刷新后仅回读原课程的服务端草稿', async ({ page }) => {
    const api = await mockInterruptedCourse(page, 'save');
    await startNewCourse(page);
    await page.getByRole('button', { name: '保存课程草稿' }).click();
    await expect(page.getByText(/课程记录已创建/)).toBeVisible();
    await page.reload();
    const recovered = page.getByRole('region', { name: '课程草稿编辑' });
    await expect(recovered.getByLabel('课程名称')).toHaveValue('中断恢复课程');
    await expect(recovered.getByRole('button', { name: '保存草稿', exact: true })).toBeDisabled();
    expect(api.requests.filter((key) => key.endsWith('/' + api.id)).length).toBeGreaterThan(1);
    await expect(page.getByLabel('学习材料说明')).toHaveValue('不写入浏览器存储的课程正文');
    await expect(page.getByRole('button', { name: '保存课程草稿' })).toHaveCount(0);
    expect(api.counts.creates).toHaveLength(1);
    expect(api.counts.saves).toBe(1);
});

test('建课恢复：路线发布断连后刷新，复用已发布版本并只添加一次', async ({ page }) => {
    const api = await mockInterruptedCourse(page, 'publish');
    await startStageCourse(page);
    await page.getByRole('button', { name: '保存为可用版本' }).click();
    await expect(page.getByText(/课程记录已创建/)).toBeVisible();
    await page.reload();
    await expect(page.getByText('当前已保存草稿有对应发布版本')).toBeVisible();
    expect(api.counts.publishes).toBe(1);
    await expect(page.getByRole('button', { name: '将当前已发布版本加入路线' })).toBeVisible();
    await page.getByRole('button', { name: '将当前已发布版本加入路线' }).click();
    await expect(page.getByText(/课程已发布并加入路线草稿/)).toBeVisible();
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByText('路线草稿已保存。')).toBeVisible();
    expect(api.counts.creates).toHaveLength(1);
    expect(api.counts.publishes).toBe(1);
    const draft = api.writes.filter(({ key }) => key === draftKey);
    expect(draft).toHaveLength(1);
    expect(draft[0].payload).toMatchObject({
        stages: [{ courses: [{ course_id: 'course-1' }, { course_id: api.id, course_version_id: api.version_id }] }],
    });
    expect(api.pageErrors).toEqual([]);
});

test('建课恢复：请求冲突需显式核对后另建，不能静默换键', async ({ page }) => {
    const keys: string[] = [];
    await mockLearningApi(page, {
        'GET /api/auth/learning/capabilities': (r) =>
            r.fulfill({ json: { can_create_course: true, can_write_course_versions: true } }),
        'POST /api/auth/learning/courses': (r) => {
            keys.push(r.request().postDataJSON().client_request_id);
            return r.fulfill({ status: 409, json: { detail: '请核对原课程' } });
        },
    });
    await startNewCourse(page);
    const save = page.getByRole('button', { name: '保存课程草稿' });

    await save.click();
    await expect(page.getByText('请核对原课程', { exact: true })).toBeVisible();
    await save.click();
    await expect.poll(() => keys.length).toBe(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    page.once('dialog', (dialog) => dialog.accept());
    await expect(page.getByRole('button', { name: '已核对，另建课程' })).toBeVisible();
    await page.getByRole('button', { name: '已核对，另建课程' }).click();
    await save.click();
    await expect.poll(() => keys.length).toBe(3);
    expect(keys[2]).not.toBe(keys[0]);
});

test('建课恢复：账号切换后不回读上一位管理员的未完成课程', async ({ page }) => {
    const api = await mockInterruptedCourse(page, 'read');
    await startNewCourse(page);
    await page.getByRole('button', { name: '保存课程草稿' }).click();
    await expect(page.getByText(/课程记录已创建/)).toBeVisible();
    await page.route('**/api/auth/me', (r) =>
        r.fulfill({
            json: {
                id: 'other',
                name: '另一个测试账号',
                role: 'super_admin',
                write_capabilities: { business_admin: true },
            },
        }),
    );
    await page.reload();
    await expect(page.getByLabel('课程名称')).toHaveValue('');
    await expect(page.getByRole('region', { name: '课程草稿编辑' })).toHaveCount(0);
    expect(api.requests.filter((key) => key.endsWith('/' + api.id))).toHaveLength(1);
});

for (const fault of ['save', 'refuse'] as const) {
    test('建课恢复：路线内保存失败后按回执决定是否重试 · ' + fault, async ({ page }) => {
        const api = await mockInterruptedCourse(page, fault);
        await startStageCourse(page);
        const editor = page.getByRole('region', { name: '新建独立课程编辑器' });
        const publish = editor.getByRole('button', { name: '保存为可用版本' });
        await editor.getByLabel('学习材料说明').fill('路线内章节的说明');
        await publish.click();
        await expect(editor.getByText(/课程记录已创建/)).toBeVisible();
        if (fault === 'refuse') await expect(editor.getByText('模拟正文拒绝')).toBeVisible();
        await expect(editor.getByLabel('学习材料说明')).toHaveValue('路线内章节的说明');
        expect(api.counts.publishes).toBe(0);
        await publish.click();
        await expect(page.getByText(/课程已发布并加入路线草稿/)).toBeVisible();
        expect(api.counts.creates).toHaveLength(1);
        expect(api.counts.saves).toBe(fault === 'save' ? 1 : 2);
        expect(api.counts.publishes).toBe(1);
        expect(api.pageErrors).toEqual([]);
    });
}

test('建课恢复：路线内发布被明确拒绝后重试不重复建课', async ({ page }) => {
    const api = await mockInterruptedCourse(page, 'read');
    await startStageCourse(page);
    const editor = page.getByRole('region', { name: '新建独立课程编辑器' });
    const publish = editor.getByRole('button', { name: '保存为可用版本' });
    await publish.click();
    await expect(editor.getByRole('alert')).toBeVisible();
    await page.route(
        '**/api/auth/learning/courses/recovery-course/versions',
        (r) => r.fulfill({ status: 422, json: { detail: '请修改版本说明' } }),
        { times: 1 },
    );
    await publish.click();
    await expect(editor.getByText('请修改版本说明')).toBeVisible();
    await expect(publish).toBeEnabled();
    await publish.click();
    await expect(page.getByText(/课程已发布并加入路线草稿/)).toBeVisible();
    expect(api.counts.creates).toHaveLength(1);
    expect(api.counts.publishes).toBe(1);
});

// 独立创建使用正式的创建、草稿与版本接口，并且只在确认离开时丢弃输入。
for (const publish of [false, true]) {
    test('独立课程 URL 与' + (publish ? '可用版本' : '草稿'), async ({ page }) => {
        const id = 'standalone-course';
        const detail = '/api/auth/learning/courses/' + id;
        const version = 'published-1';
        let saved = {
            ...courseDetail,
            course_id: id,
            draft_revision: 'initial',
            status: 'draft',
            name: '',
            material_notes: '',
            chapters: [] as typeof courseDetail.chapters,
        };

        const { writes, pageErrors } = await mockLearningApi(page, {
            'GET /api/auth/learning/capabilities': (request) =>
                request.fulfill({ json: { can_create_course: true, can_write_course_versions: true } }),
            'POST /api/auth/learning/courses': (request) => request.fulfill({ status: 201, json: saved }),
            ['GET ' + detail]: (request) => request.fulfill({ json: saved }),
            ['PUT ' + detail + '/draft']: (request) => {
                const body = request.request().postDataJSON();
                expect(body.expected_revision).toBe('initial');
                saved = { ...saved, ...body, draft_revision: 'ready' };
                return request.fulfill({ json: saved });
            },
            ['POST ' + detail + '/versions']: (request) => {
                expect(request.request().postDataJSON().expected_revision).toBe('ready');
                return request.fulfill({ status: 201, json: { version_id: version } });
            },
            ['GET ' + detail + '/versions/' + version]: (request) =>
                request.fulfill({ json: { version_id: version, snapshot: saved } }),
            ['GET ' + detail + '/assignments']: (request) => request.fulfill({ json: { items: [], can_write: false } }),
        });

        await page.goto(routesUrl + '?view=courses');
        await page.getByRole('button', { name: '新建课程', exact: true }).click();
        await expect(page).toHaveURL(/create=course/);
        await page.reload();
        await expect(page.getByRole('heading', { name: '新建独立课程' })).toBeVisible();
        const editor = page.getByRole('region', { name: '新建独立课程编辑器' });
        await expect(editor.getByRole('status')).toHaveText('未修改');
        await expect(editor.locator('summary')).toHaveText(['课程基本信息与导入', '课程资源与设置', '课程关联资料库']);
        await expect(editor.getByRole('button', { name: 'Excel单课导入' })).toBeVisible();
        await page.getByLabel('课程名称').fill('独立课程回归');
        await page.getByLabel('学习材料说明').fill('先阅读章节说明');
        await page.getByRole('button', { name: /新增章节/ }).click();
        await page.getByLabel('第 1 章名称').fill('入门');
        await page.getByRole('button', { name: '取消', exact: true }).click();
        await expect(page.getByRole('dialog', { name: '离开课程编辑？' })).toBeVisible();
        await page.getByRole('button', { name: '继续编辑' }).click();
        await expect(page.getByLabel('课程名称')).toHaveValue('独立课程回归');
        await page.getByRole('button', { name: publish ? '保存为可用版本' : '保存课程草稿' }).click();
        await expect(page).toHaveURL(/course=standalone-course/);
        await expect(page.getByText('先阅读章节说明')).toBeVisible();
        if (publish) {
            await expect(page).toHaveURL(/version=published-1/);
            await expect(page.getByText(/可用版本快照/)).toBeVisible();
        }
        expect(writes[0]).toMatchObject({ payload: { require_course_version: true } });
        expect(writes.map(({ key }) => key)).toEqual([
            'POST /api/auth/learning/courses',
            'PUT ' + detail + '/draft',
            ...(publish ? ['POST ' + detail + '/versions'] : []),
        ]);
        expect(saved.chapters.map(({ name }) => name)).toEqual(['入门']);
        expect(pageErrors).toEqual([]);
    });
}

test('从学习路线的课程详情标题打开课程并返回原路线', async ({ page }) => {
    await mockLearningApi(page);
    await page.goto(routesUrl + '?route=route-1');
    const title = page.getByRole('heading', { name: courseName, exact: true });
    await title.getByRole('link', { name: courseName, exact: true }).click();
    await expect(page).toHaveURL(/view=courses&course=course-1&route=route-1/);
    await expect(page.getByRole('heading', { name: '课程详情' })).toBeVisible();
    await page.getByRole('button', { name: '路线管理' }).click();
    await expect(page).toHaveURL(/\?route=route-1$/);
});
