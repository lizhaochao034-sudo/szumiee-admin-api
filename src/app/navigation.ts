// 维护管理后台的菜单层级、路由路径与面包屑文案。
// 侧栏、路由注册和面包屑共用本文件导出的导航配置，避免同一路径在多处各写一遍。
// 尚未接入正文的栏目由路由表依据 adminPages 统一渲染占位页。

// 侧栏图标标识，与实际图标组件在布局层一一对应。
export type AdminIcon = 'dashboard' | 'learning' | 'people' | 'mail' | 'certificate' | 'folder' | 'agent' | 'settings';

// 可点击的菜单页面，path 同时作为路由与选中判定的依据。
export type AdminPage = { kind: 'page'; path: string; title: string; icon?: AdminIcon };

// 分组下的二级菜单，children 会展开为可点击页面。
export type AdminSubmenu = {
    kind: 'submenu';
    key: string;
    title: string;
    icon: AdminIcon;
    children: readonly AdminPage[];
};

// 侧栏中的一级分组标题，用于区分工作台与管理类入口。
type AdminSection = {
    kind: 'section';
    key: string;
    title: string;
    children: readonly (AdminPage | AdminSubmenu)[];
};

// 导航树上的任意节点，三种 kind 决定侧栏的渲染方式。
export type AdminNavItem = AdminPage | AdminSection | AdminSubmenu;

// 构造供侧栏与路由表共用的页面菜单项。
// @param path 页面的绝对路由。
// @param title 侧栏与页面标题。
// @param icon 可选的菜单图标。
// @returns 页面菜单配置。
function page(path: string, title: string, icon?: AdminIcon): AdminPage {
    return { kind: 'page', path, title, icon };
}

export const dashboardPath = '/dashboard';
export const learningPath = '/learning/routes';
export const learningProgressPath = '/learning/progress';
export const learningStudentPath = learningProgressPath + '/students/:studentId';
export const sharedLearningPath = '/learning/shared';
export const demoLearningPath = '/learning/demo';
export const sidebarSettings = page('/settings', '个人设置', 'settings');

export const adminNavigation: readonly AdminNavItem[] = [
    page(dashboardPath, '协会概览', 'dashboard'),
    {
        kind: 'section',
        key: 'workspace',
        title: 'WORKSPACE · 工作台',
        children: [
            {
                kind: 'submenu',
                key: 'learning',
                title: '学习管理',
                icon: 'learning',
                children: [page(learningPath, '学习路线'), page(learningProgressPath, '学习情况')],
            },
            {
                kind: 'submenu',
                key: 'people',
                title: '人员管理',
                icon: 'people',
                children: [
                    page('/people/members', '成员管理'),
                    page('/people/tutors', '助教管理'),
                    page('/people/departments', '部门管理'),
                    page('/people/seating', '座位表管理'),
                    page('/people/admins', '管理员管理'),
                ],
            },
            page('/notices', '消息通知', 'mail'),
        ],
    },
    {
        kind: 'section',
        key: 'management',
        title: 'MANAGEMENT · 管理',
        children: [
            page('/certifications', '工程师认定', 'certificate'),
            page('/badges', '徽章颁发', 'certificate'),
            page('/documents', '资料管理', 'folder'),
            page('/agents', 'Agent 管理', 'agent'),
        ],
    },
];

type PageMatch = { page: AdminPage; parents: string[]; submenuKey?: string; detailTitle?: string };

// 将导航节点展开为页面列表，保留子菜单上下文。
// 展开发生在模块加载时，因此页面只登记一次；后续查找复用同一份结果。
// @param item 页面、分组或子菜单。
// @returns 页面及其父级信息。
function collectPages(item: AdminNavItem): PageMatch[] {
    switch (item.kind) {
        case 'page':
            return [{ page: item, parents: [] }];
        case 'section':
            return item.children.flatMap(collectPages);
        case 'submenu':
            return item.children.map((child) => ({
                page: child,
                parents: [item.title],
                submenuKey: item.key,
            }));
    }
}

const pageMatches = [...adminNavigation, sidebarSettings].flatMap(collectPages);
// 已登记的页面列表，供路由表补齐尚未接入正文的栏目。
export const adminPages = pageMatches.map((entry) => entry.page);

// 按路径查找菜单和面包屑，忽略路径末尾斜杠。
// 匹配已登记页面与学员详情路径，未知地址仍由路由兜底。
// @param pathname 浏览器地址的路径部分。
// @returns 匹配的页面及其父级，未匹配时返回 undefined。
export function findAdminPage(pathname: string): PageMatch | undefined {
    const path = pathname.replace(/\/+$/, '');
    if (/^\/learning\/progress\/students\/[^/]+$/.test(path)) {
        const progress = pageMatches.find((entry) => entry.page.path === learningProgressPath);
        return progress && { ...progress, detailTitle: '学员学习详情' };
    }
    return pageMatches.find((entry) => entry.page.path === path);
}
