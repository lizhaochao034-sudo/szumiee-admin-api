/**
 * @fileoverview 校验管理员会话，为受保护路由提供身份上下文与登出操作。
 *
 * 挂载时请求 GET /api/auth/me：401 视为未登录并跳转 /login，网络或服务异常保留原地重试。
 * 校验通过后向子路由提供 AdminSessionContext，AdminLayout 与学习资源面板由此读取身份。
 */

import { Button, Result, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router';
import { fetchAdminIdentity, logoutAdmin, type AdminIdentity } from './api';
import { AdminSessionContext, type ProfileDraft } from './session';

/**
 * 会话守卫的内部状态。
 *
 * loading 表示校验进行中，anonymous 表示服务端明确返回 401，unavailable 表示请求失败但
 * 仍可重试；ready 携带已通过字段校验的身份。
 */
type SessionState = { status: 'loading' | 'anonymous' | 'unavailable' } | { status: 'ready'; identity: AdminIdentity };

/**
 * 渲染会话校验的中间界面，通过后向下嵌套受保护路由。
 *
 * 校验只认最新一次请求：effect 在重试或卸载时 abort 旧信号，回调内再判断 aborted，
 * 晚到的响应不会覆盖当前会话。loading 用 role="status" 告知屏幕阅读器等待原因；
 * unavailable 提供重试按钮，点击后先回到 loading 再递增 attempt 重新触发校验。
 * ready 时把 identity 和 logout 写入 AdminSessionContext，子路由由 Outlet 渲染。
 */
export default function RequireAdmin() {
    const [session, setSession] = useState<SessionState>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const [profileDraft, setProfileDraft] = useState<ProfileDraft | null>(null);
    const [reminders, setReminders] = useState(true);

    useEffect(() => {
        if (session.status !== 'ready') return;
        const controller = new AbortController();
        let checking = false;
        async function verify() {
            if (checking || controller.signal.aborted) return;
            checking = true;
            try {
                const current = await fetchAdminIdentity(controller.signal);
                if (controller.signal.aborted || session.status !== 'ready') return;
                if (!current) {
                    setProfileDraft(null);
                    setSession({ status: 'anonymous' });
                } else if (current.id !== session.identity.id || current.role !== session.identity.role) {
                    window.location.reload();
                }
            } catch {
                // 网络异常由下一次请求复核，不当作已退出。
            } finally {
                checking = false;
            }
        }
        window.addEventListener('focus', verify);
        window.addEventListener('admin-session-check', verify);
        const timer = window.setInterval(verify, 60000);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            window.removeEventListener('focus', verify);
            window.removeEventListener('admin-session-check', verify);
        };
    }, [session]);

    function updateName(name: string) {
        setSession((current) =>
            current.status === 'ready' ? { status: 'ready', identity: { ...current.identity, name } } : current,
        );
    }

    useEffect(() => {
        // 离开守卫或重试时取消旧校验，避免迟到的结果覆盖当前会话。
        const controller = new AbortController();
        void fetchAdminIdentity(controller.signal)
            .then((identity) => {
                if (!controller.signal.aborted)
                    setSession(identity ? { status: 'ready', identity } : { status: 'anonymous' });
            })
            .catch(() => {
                if (!controller.signal.aborted) setSession({ status: 'unavailable' });
            });
        return () => controller.abort();
    }, [attempt]);

    /**
     * 撤销服务端会话，并把守卫切换为匿名状态。
     *
     * 请求失败时不清空本地身份，由调用方（AdminLayout 的账号菜单）提示错误并允许重试；
     * 成功后守卫立即以 replace 跳转 /login，返回键不会回到受保护页面。
     *
     * @throws 撤销接口失败或网络异常时抛出，由账号菜单展示提示文案。
     */
    async function logout() {
        await logoutAdmin();
        setProfileDraft(null);
        setReminders(true);
        setSession({ status: 'anonymous' });
    }

    // 未登录时跳转，服务暂不可用时保留当前位置供用户重试。
    switch (session.status) {
        case 'loading':
            return (
                <main className="route-message" role="status">
                    <Spin /> 正在验证登录状态…
                </main>
            );
        case 'anonymous':
            return <Navigate to="/login" replace />;
        case 'unavailable':
            return (
                <main>
                    <Result
                        status="warning"
                        title="登录服务暂不可用"
                        extra={
                            <Button
                                type="primary"
                                onClick={() => {
                                    setSession({ status: 'loading' });
                                    setAttempt(attempt + 1);
                                }}
                            >
                                重试
                            </Button>
                        }
                    />
                </main>
            );
        case 'ready':
            return (
                <AdminSessionContext
                    value={{
                        identity: session.identity,
                        logout,
                        updateName,
                        reminders,
                        setReminders,
                        profileDraft,
                        setProfileDraft,
                    }}
                >
                    <Outlet />
                </AdminSessionContext>
            );
    }
}
