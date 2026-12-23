// 用同一份合成课程验证大作业及编辑页的资料读写。
import type { Page, Route } from './isolatedTest';

const empty = { items: [], next_offset: null };

// @param page 已隔离同源 API 的空白页面。
// @param onAssignments 可选的作业列表和新建响应，默认模拟只读空列表。
// @returns 详情页使用的合成草稿。
export async function openCourseDetail(
    page: Page,
    onAssignments?: (route: Route) => Promise<void>,
    grants: Record<string, boolean> = { business_admin: true, assignment_write: true, library_file_write: true },
) {
    const course = {
        course_id: 'course-1',
        name: '回归课程',
        description: null,
        status: 'draft',
        updated_at: '2026-01-02T00:00:00Z',
        chapter_count: 0,
    };
    const draft = {
        ...course,
        draft_revision: 'a'.repeat(64),
        level: null,
        periods: [],
        chapters: [],
        materials: [],
        material_notes: null,
    };
    const responses: Record<string, unknown> = {
        capabilities: { can_write_routes: true, can_write_course_versions: true },
        'routes?*': empty,
        'courses?*': { items: [course], next_offset: null },
        'courses/course-1': draft,
        'courses/course-1/versions*': empty,
    };

    await page.route('**/api/auth/me', (route) =>
        route.fulfill({ json: { id: 'admin', name: '资料管理员', role: 'super_admin', write_capabilities: grants } }),
    );
    for (const [endpoint, json] of Object.entries(responses)) {
        await page.route('**/api/auth/learning/' + endpoint, (route) => route.fulfill({ json }));
    }

    await page.route(
        '**/api/auth/learning/courses/course-1/assignments',
        onAssignments ?? ((route) => route.fulfill({ json: { items: [], can_write: false } })),
    );
    await page.goto('/learning/routes?view=courses&course=course-1');
    return draft;
}

// @param page 已隔离同源 API 的空白页面。
// @returns 当前课程草稿供模拟后续保存和重读。
export async function openCourseResources(page: Page) {
    const draft = await openCourseDetail(page);

    await page.getByRole('button', { name: '编辑课程', exact: true }).click();
    await page.getByLabel('课程名称', { exact: true }).fill('未保存课程名');
    await page.getByText('课程资源设置', { exact: true }).click();
    return draft;
}
