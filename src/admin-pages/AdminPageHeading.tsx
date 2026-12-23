/**
 * @fileoverview 提供待接入栏目共用的占位标题，以及未匹配路由的 404 反馈。
 *
 * 路由表按 adminPages 为尚未实现的栏目统一挂载 AdminPageHeading，见 app/AppRoutes.tsx；
 * 标题文案取自 app/navigation.ts 的菜单配置，侧栏、面包屑与本组件不会各写一遍。
 */

import { Result } from 'antd';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { dashboardPath } from '../app/navigation';
import styles from './AdminPageHeading.module.css';

/**
 * 渲染栏目标题占位，并把浏览器标题同步为“栏目名 · 卓工协会管理后台”。
 *
 * 栏目切换或卸载时恢复站点默认标题，避免离开占位页后仍带着上一个栏目名。
 *
 * @param props 当前栏目配置，title 为栏目的显示名称，与侧栏菜单文案一致。
 */
export function AdminPageHeading({ title }: { title: string }) {
    useEffect(() => {
        document.title = title + ' · 卓工协会管理后台';
        return () => {
            document.title = '卓工协会 · 综合管理后台';
        };
    }, [title]);

    return <h1 className={styles.heading}>{title}</h1>;
}

/**
 * 渲染后台未匹配地址的 404 提示。
 *
 * 只提供返回协会概览的入口而不自动跳转，便于用户确认地址确实失效而不是被静默重定向。
 */
export function AdminNotFound() {
    return <Result status="404" title="页面不存在" extra={<Link to={dashboardPath}>返回协会概览</Link>} />;
}
