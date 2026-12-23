// 统一处理本模块的同源响应、错误与翻页。
import { useEffect, useMemo, useState } from 'react';
import { apiFetch, readDetail } from '../../shared/http/client';

export interface Page<T> {
    items: T[];
    next_offset: number | null;
}

// @param path 管理接口下的相对路径。
// @param init 请求体、HTTP 方法与取消信号。
// @returns 已校验 HTTP 状态的响应，正文可为 JSON 或二进制。
export async function requestResource(path: string, init: RequestInit = {}) {
    const response = await apiFetch(path, init);

    init['signal']?.throwIfAborted();
    if (!response.ok) {
        if (response.status === 401) window.location.assign('/login');
        const detail = await readDetail(response, '请求失败，请重新读取');

        throw Object.assign(new Error(response.status + ' · ' + detail), { status: response.status });
    }

    return response;
}

// @param path 资源路径。
// @param method 请求方法。
// @param value 可选 JSON 数据或 multipart 表单。
// @param signal 只读查询在调用方卸载时传入的取消信号。
// @returns 契约声明的响应对象。
export async function readData<T>(path: string, method = 'GET', value?: unknown, signal?: AbortSignal): Promise<T> {
    const isForm = value instanceof FormData;
    const response = await requestResource(path, {
        method,
        signal,
        headers: value === undefined || isForm ? undefined : { 'Content-Type': 'application/json' },
        body: isForm ? value : JSON.stringify(value),
    });

    return response.json();
}

async function readListing<T>(path: string, signal: AbortSignal, allPages: boolean): Promise<Page<T>> {
    const response = await requestResource(path, { signal });
    const first: Page<T> = await response.json();

    if (!allPages) return first;
    const url = new URL(path, 'http://localhost/');
    const items = [...first['items']];
    let offset = first['next_offset'];

    while (offset != null) {
        signal.throwIfAborted();
        url.searchParams.set('offset', String(offset));
        const response = await requestResource(url.pathname.slice(1) + url.search, { signal });
        const page: Page<T> = await response.json();

        items.push(...page['items']);
        const next = page['next_offset'];

        if (next != null && next <= offset) throw new Error('分页游标未前进，请重新读取');
        offset = next;
    }

    return { items, next_offset: null };
}

// @param path 当前筛选与分页对应的路径。
// @param revision 成功写入后递增以回读。
// @param allPages 是否完整读取导航列表。
// @returns 当前查询的状态、结果和错误。
export function useListing<T>(path: string | null, revision: number, allPages = false) {
    // 切换或刷新使用新身份，避免 A → B → A 时显示前一次 A。
    const request = useMemo(() => ({ path, revision, allPages }), [path, revision, allPages]);
    const [result, setResult] = useState<{ request: typeof request; page?: Page<T>; error?: string }>();

    useEffect(() => {
        const path = request['path'];
        if (!path) return;
        const ctrl = new AbortController();
        readListing<T>(path, ctrl.signal, request['allPages'])
            .then((page) => {
                if (!ctrl.signal.aborted) setResult({ request, page });
            })
            .catch((error) => {
                if (!ctrl.signal.aborted) setResult({ request, error: String(error) });
            });

        return () => ctrl.abort();
    }, [request]);

    return result?.['request'] === request ? result : undefined;
}
