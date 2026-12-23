import { apiFetch } from '../../shared/http/client';

// 为账号工作区提交同源请求并保留服务端错误说明。
// @param path 账号工作区的同源接口路径。
// @param method HTTP 请求方法。
// @param body 需要提交的数据。
// @param signal 用于取消过期请求。
// @returns 服务端返回的业务数据。
export async function requestAccount<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    signal?: AbortSignal,
): Promise<T> {
    const response = await apiFetch('/' + path, {
        method,
        signal,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);

    if (!response.ok) {
        const fallback: Record<number, string> = {
            401: '会话已过期，请重新登录',
            403: '当前身份没有操作权限',
            404: '对象或绑定已不可用',
            409: '记录已变化，请重新读取',
            422: '请检查填写内容',
            503: '服务或写入功能暂不可用',
        };
        const detail = result?.['detail'];
        throw new Error(
            [fallback[response.status] || '请求失败', typeof detail === 'string' && detail].filter(Boolean).join('：'),
        );
    }
    return result as T;
}
