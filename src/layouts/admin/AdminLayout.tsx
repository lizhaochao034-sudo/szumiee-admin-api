// 组织后台框架，协调桌面侧栏、移动导航、面包屑、账号菜单与 Agent 浮窗。
// 菜单层级、路由路径和栏目文案全部来自 app/navigation.ts，本文件只负责把它们转换成菜单项；
// 页面正文由 react-router 的 Outlet 渲染，受保护路由的注册见 app/AppRoutes.tsx。
// 桌面侧栏和移动抽屉共用同一份菜单数据，避免两套导航各写一遍文案。

import { Alert, Avatar, Breadcrumb, Button, Drawer, Dropdown, Layout, Menu, Modal } from 'antd';
import type { MenuProps } from 'antd';
import { isLearningPrototypePreview } from '../../features/learning-progress/previewMode';
import {
    BellOutlined,
    BookOutlined,
    ContactsOutlined,
    DashboardOutlined,
    FolderOpenOutlined,
    LogoutOutlined,
    MailOutlined,
    MenuOutlined,
    MenuFoldOutlined,
    MenuUnfoldOutlined,
    QuestionCircleOutlined,
    SafetyCertificateOutlined,
    SettingOutlined,
    TeamOutlined,
    UserOutlined,
} from '@ant-design/icons';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import {
    adminNavigation,
    dashboardPath,
    findAdminPage,
    sidebarSettings,
    type AdminNavItem,
    type AdminPage,
} from '../../app/navigation';
import { useAdminSession } from '../../features/auth/session';
const logo = '/association-logo.jpg';
import AdminAgentChat from './AdminAgentChat';
import styles from './AdminLayout.module.css';

const { Header, Sider, Content } = Layout;

const widePagePaths = new Set([
    '/dashboard',
    '/learning/routes',
    '/learning/shared',
    '/learning/progress',
    '/people/members',
    '/people/tutors',
    '/people/seating',
    '/people/admins',
    '/people/departments',
    '/documents',
    '/notices',
    '/certifications',
    '/badges',
]);

// 按当前页面的横向空间需求选择正文容器。
// @param pathname 当前路由路径。
// @param search 当前路由查询参数。
// @returns 标准或宽版正文布局。
function resolvePageWidth(pathname: string, search: string): 'standard' | 'wide' {
    const path = pathname.replace(/\/+$/, '');
    if (path === '/certifications' && new URLSearchParams(search).get('application')) return 'standard';
    if (path.startsWith('/learning/progress/students/')) return 'wide';
    return widePagePaths.has(path) ? 'wide' : 'standard';
}
// 菜单图标键，取值须与 app/navigation.ts 的 AdminIcon 一致，iconMap 要覆盖全部键。
type IconName = 'dashboard' | 'learning' | 'people' | 'mail' | 'certificate' | 'folder' | 'agent' | 'settings';
// 菜单图标表，把导航配置中的图标名解析成图标组件，桌面侧栏和移动抽屉共用。
const iconMap: Record<IconName, ReactNode> = {
    dashboard: <DashboardOutlined />,
    learning: <BookOutlined />,
    people: <TeamOutlined />,
    mail: <MailOutlined />,
    certificate: <SafetyCertificateOutlined />,
    folder: <FolderOpenOutlined />,
    agent: <ContactsOutlined />,
    settings: <SettingOutlined />,
};

// 将单个页面配置转换为菜单项，key 直接使用路由路径。
// 路径同时承担选中判定与点击跳转，无需另建一份菜单键到路由的映射。
// @param page 后台页面及其路由路径。
// @returns 以路由路径为键的 Ant Design 菜单项。
function pageMenuItem(page: AdminPage) {
    return {
        key: page.path,
        icon: page.icon ? iconMap[page.icon as IconName] : undefined,
        label: page.title,
    };
}

// 单个菜单项的类型，用于约束递归转换函数的返回值。
type MenuItem = NonNullable<NonNullable<MenuProps['items']>[number]>;

// 递归转换导航节点，保留分组与可展开子菜单的差异。
// 页面节点以路径为 key；分组交给 Ant Design 渲染成不可点击的标题；子菜单保留自身 key，
// 供受控的 openKeys 在进入子页面时自动展开。转换只在模块加载时执行一次。
// @param item 后台导航树中的任一节点。
// @returns 供桌面侧栏和移动抽屉共用的菜单项。
function buildMenuItem(item: AdminNavItem): MenuItem {
    if (item.kind === 'page') return pageMenuItem(item);
    const children = item.children.map(buildMenuItem);
    if (item.kind === 'section') return { key: item.key, type: 'group', label: item.title, children };
    return { key: item.key, icon: iconMap[item.icon], label: item.title, children };
}

// 模块加载时展开一次导航树，侧栏、折叠态和移动抽屉复用同一份结果。
const menuItems = adminNavigation.map(buildMenuItem);
// 个人设置不参与主导航的展开状态，单独成组固定在侧栏底部。
const settingsMenuItems = [pageMenuItem(sidebarSettings)];

// 渲染管理员后台的统一页面框架。
// 桌面端使用可折叠侧栏，窄屏改用抽屉复用同一份菜单；顶栏显示由导航配置推导的面包屑，
// 登出失败的提示也挂在顶栏。右侧正文由 react-router 的 Outlet 渲染，
// 右下角的 Agent 浮窗跟随框架常驻。
export default function AdminLayout() {
    const location = useLocation();
    const navigate = useNavigate();
    const [logoutError, setLogoutError] = useState('');
    const { identity, logout } = useAdminSession();
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const current = findAdminPage(location.pathname);
    const pageWidth = resolvePageWidth(location.pathname, location.search);
    const learningProgress = current?.page.path === '/learning/progress';
    const organization = new URLSearchParams(location.search).get('organization');
    const departmentDetail = current?.page.path === '/people/departments' && organization?.startsWith('department:');
    const prototypePreview = learningProgress && isLearningPrototypePreview();
    const [previewInfo, setPreviewInfo] = useState<'todos' | 'guide'>();
    // 受控展开的分组与当前路径一起保存，路由变化时据此补开目标分组。
    const [menuState, setMenuState] = useState(() => ({
        pathname: location.pathname,
        keys: current?.submenuKey ? [current.submenuKey] : [],
    }));
    const selectedKeys = current ? [current.page.path] : [];
    const { keys: openKeys } = menuState;

    // 路由切换只补开目标分组，保留用户已经展开的其他分组。
    if (menuState.pathname !== location.pathname) {
        const targetGroup = current?.submenuKey;
        const keys = targetGroup && !openKeys.includes(targetGroup) ? [...openKeys, targetGroup] : openKeys;
        setMenuState({ pathname: location.pathname, keys });
    }
    // 面包屑固定从“管理后台”根节点开始，再接栏目父级和当前页；未登记路径与 AdminNotFound 一样显示“页面不存在”。
    const breadcrumbItems =
        learningProgress || departmentDetail
            ? [
                  { title: <Link to={dashboardPath}>管理后台</Link> },
                  { title: departmentDetail ? '部门人员' : (current?.detailTitle ?? current?.page.title) },
              ]
            : current
              ? [
                    { title: <Link to={dashboardPath}>管理后台</Link> },
                    ...current.parents.map((title) => ({ title })),
                    { title: current.page.title },
                    ...(current.detailTitle ? [{ title: current.detailTitle }] : []),
                ]
              : [{ title: <Link to={dashboardPath}>管理后台</Link> }, { title: '页面不存在' }];

    // 跳转到点击的菜单项对应的页面，移动端同时收起抽屉。
    // 分组节点没有路由，查找失败时直接忽略，避免把分组 key 当成地址。
    // @param event 菜单点击事件，key 为候选页面路径。
    function handleMenuClick({ key }: { key: string }) {
        const destination = findAdminPage(key)?.page.path;
        if (!destination) return;
        navigate(destination);
        setDrawerOpen(false);
    }

    // 提交登出，失败时把错误留在顶栏提示里。
    // 组件不在此处清空身份，登出成功的跳转由会话层完成，失败后菜单仍可继续操作。
    async function handleLogout() {
        setLogoutError('');
        try {
            await logout();
        } catch {
            setLogoutError('退出登录失败，请稍后重试。');
        }
    }

    // 账号下拉菜单：身份只读展示，退出登录就地处理失败。
    const accountMenu: MenuProps['items'] = [
        { key: 'identity', disabled: true, label: identity['role'], icon: <UserOutlined /> },
        {
            key: 'profile',
            label: '个人设置',
            icon: <SettingOutlined />,
            onClick: () => navigate('/settings'),
        },
        { type: 'divider' },
        {
            key: 'logout',
            className: 'admin-remove-menu',
            label: '退出登录',
            icon: <LogoutOutlined />,
            onClick: handleLogout,
        },
    ];
    // 渲染主导航菜单，展开状态由 menuState 控制。
    // 折叠态不传 openKeys，子菜单改由 Ant Design 浮层展示，避免展开的分组撑开窄侧栏。
    // @param compact 是否按折叠侧栏布局展示。
    function renderNavigation(compact = false) {
        return (
            <Menu
                className={styles.navigation}
                mode="inline"
                inlineCollapsed={compact}
                items={menuItems}
                selectedKeys={selectedKeys}
                openKeys={compact ? undefined : openKeys}
                onOpenChange={(keys) => {
                    if (!compact) setMenuState({ pathname: location.pathname, keys });
                }}
                onClick={handleMenuClick}
                aria-label="主导航"
            />
        );
    }

    // 渲染与主导航独立的个人设置菜单，选中态与主导航共用当前路径。
    // @param compact 是否按折叠侧栏布局展示。
    function renderSettings(compact = false) {
        return (
            <Menu
                className={styles.settings}
                mode="inline"
                inlineCollapsed={compact}
                items={settingsMenuItems}
                selectedKeys={selectedKeys}
                onClick={handleMenuClick}
                aria-label="个人导航"
            />
        );
    }

    // 品牌区和账号入口同时出现在侧栏与移动抽屉，抽成变量复用同一套文案和结构。
    const brand = (
        <div className={styles.brand}>
            <img src={logo} alt="卓越医学工程师协会会标" />
            <div>
                <strong>卓工协会</strong>
                <small>ADMIN CONSOLE</small>
            </div>
        </div>
    );
    const profile = (
        <Dropdown menu={{ items: accountMenu }} trigger={['click']}>
            <Button className={styles.profile} aria-label="管理员账号菜单">
                <Avatar size={36} icon={<UserOutlined />} />
                <span className={styles.profileText}>
                    <strong>{identity.name}</strong>
                    <small>{identity['role'] === 'super_admin' ? '超级管理员' : '普通管理员'}</small>
                </span>
            </Button>
        </Dropdown>
    );

    // 侧栏只挂桌面端；移动抽屉复用同一份菜单和账号入口，二者开合状态互不影响。
    return (
        <Layout
            className={[
                styles.layout,
                learningProgress && styles.learningProgress,
                current?.detailTitle && learningProgress && styles.learningDetail,
                prototypePreview && styles.prototypePreview,
            ]
                .filter(Boolean)
                .join(' ')}
        >
            <Sider
                id="admin-sidebar"
                className={styles.sidebar}
                width={224}
                collapsedWidth={76}
                collapsed={collapsed}
                theme="light"
                trigger={null}
            >
                <div className={collapsed ? styles.compact : undefined}>
                    <div className={styles.sidebarHeading}>
                        {brand}
                        <Button
                            className={styles.desktopToggle}
                            type="text"
                            aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
                            aria-expanded={!collapsed}
                            aria-controls="admin-sidebar"
                            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                            onClick={() => setCollapsed(!collapsed)}
                        />
                    </div>
                    {profile}
                    <div className={styles.scroll}>{renderNavigation(collapsed)}</div>
                    <div className={styles.footer}>{renderSettings(collapsed)}</div>
                </div>
            </Sider>
            <Layout className={styles.main}>
                <Header className={styles.header}>
                    {logoutError && <Alert className={styles.alert} type="error" showIcon title={logoutError} />}
                    <Button
                        className={styles.mobileToggle}
                        type="text"
                        aria-label="打开导航菜单"
                        icon={<MenuOutlined />}
                        onClick={() => setDrawerOpen(true)}
                    />
                    <Breadcrumb items={breadcrumbItems} />
                    {prototypePreview && (
                        <div className={styles.prototypeMeta}>
                            <span>UI 展示原型</span>
                            <time dateTime="2026-10-20">2026 年 10 月 20 日 · 周二</time>
                            <Button
                                type="text"
                                aria-label="查看管理待办"
                                icon={<BellOutlined />}
                                onClick={() => setPreviewInfo('todos')}
                            />
                            <Button
                                type="text"
                                aria-label="原型导览"
                                icon={<QuestionCircleOutlined />}
                                onClick={() => setPreviewInfo('guide')}
                            />
                        </div>
                    )}
                </Header>
                <Content className={styles.content}>
                    <main className={styles.pageFrame} data-page-width={pageWidth}>
                        <Outlet />
                    </main>
                </Content>
            </Layout>
            {/* 管理员身份改变时重建浮窗，避免沿用上一位管理员的草稿。 */}
            {!prototypePreview && <AdminAgentChat key={identity.id} />}
            {prototypePreview && (
                <Modal
                    open={Boolean(previewInfo)}
                    title={previewInfo === 'todos' ? '管理待办' : '原型导览'}
                    footer={null}
                    onCancel={() => setPreviewInfo(undefined)}
                >
                    {previewInfo === 'todos'
                        ? '样例暂无待办事项。'
                        : '可从学习情况名单进入学员详情，查看课程、学习动态和徽章。'}
                </Modal>
            )}
            <Drawer
                className={styles.drawer}
                title="卓工协会"
                placement="left"
                size={280}
                open={drawerOpen}
                onClose={() => setDrawerOpen(false)}
            >
                {profile}
                {renderNavigation()}
                {renderSettings()}
            </Drawer>
        </Layout>
    );
}
