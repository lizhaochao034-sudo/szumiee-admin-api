/**
 * @fileoverview 封装管理员登录、身份查询与登出三个同源认证请求。
 *
 * 路径对应后端 szumiee-admin-api 的 app/auth/router.py：POST /api/auth/login、
 * GET /api/auth/me、POST /api/auth/logout。Cookie 由浏览器同源携带，前端不保存令牌；
 * 会话是否有效一律以服务端 401 为准，本模块不做本地推测。
 */

import { apiFetch } from '../../shared/http/client';

/**
 * 登录表单提交的凭据。
 *
 * account 最长 128 字符，与后端 LoginBody 的限制对齐；password 原样上传，
 * 前端不裁剪空格，也不做强度校验。
 */
export interface LoginValues {
    account: string;
    password: string;
}

/**
 * 服务端返回的最小管理员身份，字段与 app/auth/schemas.py 的 Identity 一致。
 *
 * 写入入口以 /me 返回的明确布尔授权为准，服务端在提交时再次校验。
 */
export interface AdminIdentity {
    id: string;
    name: string;
    role: string;
    write_capabilities?: Partial<Record<string, boolean>>;
}

/**
 * 提交管理员凭据，返回原始响应由调用方解释结果。
 *
 * POST /api/auth/login，成功后服务端写入 HttpOnly 会话 Cookie，前端读取不到令牌，
 * 普通登录返回身份，临时密码登录返回改密挑战。401 表示凭据无效，503 表示认证服务不可用，由登录页分支出
 * 不同提示，本函数不把状态码转换成异常。
 *
 * @param values 表单收集的账号与原始密码。
 * @returns 未经解析的 HTTP 响应，调用方按状态处理并解析成功正文。
 * @throws 网络中断或请求被浏览器拒绝时抛出 fetch 异常。
 */
export function loginAdmin(values: LoginValues): Promise<Response> {
    return apiFetch('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
    });
}

/**
 * 查询当前管理员身份，并把 401 归一化为未登录。
 *
 * GET /api/auth/me，同源携带 Cookie 且禁用缓存，保证每次守卫挂载都向服务端确认会话。
 * 只有 401 表示确实没有会话；网络异常、其他错误状态和字段不符都抛出，让守卫进入可
 * 重试的 unavailable 状态，避免把服务故障误判成未登录而反复弹回登录页。
 *
 * @param signal 离开守卫或重新校验时中止请求的信号。
 * @returns 通过字段校验的身份；服务端返回 401 时返回 null。
 * @throws 请求失败、非 401 的错误状态，或身份缺字段、字段类型不符时抛出。
 */
export async function fetchAdminIdentity(signal: AbortSignal): Promise<AdminIdentity | null> {
    const response = await apiFetch('/me', { signal });
    // 401 表示没有可用会话，其余失败响应进入守卫的重试分支。
    if (response.status === 401) return null;
    if (!response.ok) throw new Error('无法验证登录状态');
    const identity: unknown = await response.json();
    // 缺失的能力按只读处理，字符串或数字不得被当成授权。
    if (
        typeof identity !== 'object' ||
        identity === null ||
        !('id' in identity) ||
        !('name' in identity) ||
        !('role' in identity) ||
        typeof identity.id !== 'string' ||
        typeof identity.name !== 'string' ||
        typeof identity.role !== 'string'
    ) {
        throw new Error('管理员身份格式错误');
    }
    const permissions = 'write_capabilities' in identity ? identity.write_capabilities : null;

    const granted =
        permissions && typeof permissions === 'object' && !Array.isArray(permissions)
            ? Object.fromEntries(Object.entries(permissions).map(([key, enabled]) => [key, enabled === true]))
            : {};

    return { id: identity.id, name: identity.name, role: identity.role, write_capabilities: granted };
}

/**
 * 撤销服务端会话，已失效的会话视为退出成功。
 *
 * POST /api/auth/logout，服务端允许重复调用并返回 204 空正文。401 说明会话已过期，
 * 本地同样按成功处理，避免用户卡在无法退出的状态。
 *
 * @throws 网络异常或服务端拒绝退出时抛出，由账号菜单提示并保留当前界面。
 */
export async function logoutAdmin(): Promise<void> {
    const response = await apiFetch('/logout', { method: 'POST' });
    if (!response.ok && response.status !== 401) throw new Error('退出失败，请稍后重试。');
}
