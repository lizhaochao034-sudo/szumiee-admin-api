/**
 * @fileoverview 定义受保护页面共享的管理员会话上下文与读取 Hook。
 *
 * RequireAdmin 在 /api/auth/me 校验通过后写入上下文，AdminLayout 与学习资源面板
 * 通过 useAdminSession 读取身份和登出操作，二者因此不直接调用认证接口。
 */

import { createContext, useContext } from 'react';
import type { AdminIdentity } from './api';

/**
 * 保存已校验身份和登出操作的上下文，默认 null 表示不在会话守卫内。
 *
 * 该值只由 RequireAdmin 通过 value 属性提供，读取方用 useAdminSession 取得非空结果。
 */
export type ProfileDraft = { name: string; contact: string; avatar?: File; uploadedAvatarId?: string };

export const AdminSessionContext = createContext<{
    identity: AdminIdentity;
    logout: () => Promise<void>;
    updateName: (name: string) => void;
    reminders: boolean;
    setReminders: (enabled: boolean) => void;
    profileDraft: ProfileDraft | null;
    setProfileDraft: (draft: ProfileDraft | null) => void;
} | null>(null);

/**
 * 读取管理员身份与服务端登出函数。
 *
 * 没有 Provider 时立即抛错，让“在守卫外使用”在开发阶段暴露，而不是渲染出空身份。
 *
 * @returns 当前管理员身份与登出函数。
 * @throws 在 RequireAdmin 之外调用时抛出错误。
 */
export function useAdminSession() {
    const session = useContext(AdminSessionContext);
    if (!session) throw new Error('管理员会话只能在受保护的路由中使用。');
    return session;
}
