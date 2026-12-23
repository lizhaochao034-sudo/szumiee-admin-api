/**
 * @fileoverview 装配管理后台的 Ant Design 全局配置与浏览器路由。
 *
 * 语言包、主题 token 和 router 在此一处确定，页面组件不必各自包裹 ConfigProvider。
 * 路由表来自 app/AppRoutes.tsx，会话校验和后台框架同样由该文件组织。
 */

import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { RouterProvider } from 'react-router';
import { router } from './app/AppRoutes';

/**
 * 渲染带全局组件配置的路由入口。
 *
 * ConfigProvider 固定简体中文，日期、分页与空状态文案随之统一；theme token 把品牌
 * 主色 #68498f 和 9px 圆角下发给所有 Ant Design 组件，登录按钮、侧栏与表格无需各自
 * 重复声明。本组件不读取会话，需要登录的地址由 app/AppRoutes.tsx 的 RequireAdmin 判断。
 */
export default function App() {
    return (
        <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#68498f', borderRadius: 9 } }}>
            <RouterProvider router={router} />
        </ConfigProvider>
    );
}
