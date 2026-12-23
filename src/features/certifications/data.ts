// 处理本模块的同源请求、临时错误与分页回读。
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, readDetail } from '../../shared/http/client';

export type Page<T> = { items: T[]; next_offset: number | null };
export const LEVELS = ['初阶', '中阶', '高阶', '卓越'];
export const CERT = 'certification/';
export const PAGE_SIZE = 20;

// @param path 管理接口相对路径。
// @param body 写入正文，缺省表示查询。
// @param method 请求方法。
// @param signal 用于取消过时读取。
// @returns 已检查状态码的响应，支持 JSON 与附件。
export async function request(path: string, body?: unknown, method = body ? 'POST' : 'GET', signal?: AbortSignal) {
    const result = await apiFetch(path, {
        method,
        signal,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!result.ok) {
        if (result.status === 401) window.location.assign('/login');
        const detail = await readDetail(result, '服务暂不可用，请刷新重试');

        throw Object.assign(new Error(result.status + ' · ' + detail), { status: result.status });
    }
    return result;
}

function readJson(response: Response) {
    return response.json();
}

// @param path 本次读取的相对路径，null 暂停读取。
// @param revision 写后刷新序号。
// @param decode 稳定的响应解析函数，默认读取 JSON。
// @returns 与当前请求严格对应的结果与错误。
export function useRead<T>(path: string | null, revision = 0, decode: (response: Response) => Promise<T> = readJson) {
    // 清空筛选会回到原路径，按本轮读取区分两次相同的查询。
    const key = useMemo(() => ({ path, revision, decode }), [path, revision, decode]);
    const [state, setState] = useState<{ key: typeof key; data?: T; error?: string }>();

    useEffect(() => {
        if (!path) return;
        const controller = new AbortController();

        request(path, undefined, 'GET', controller.signal)
            .then(decode)
            .then((data) => {
                if (!controller.signal.aborted) setState({ key, data });
            })
            .catch((e) => {
                if (!controller.signal.aborted) setState({ key, error: String(e.message || e) });
            });
        return () => controller.abort();
    }, [key, path, decode]);
    return state?.key === key ? state : { key };
}

// @returns 操作互斥锁、反馈及统一错误处理。
export function useAction() {
    const lock = useRef(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    async function run(action: () => Promise<string>) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setMessage('');
        try {
            setMessage(await action());
        } catch (error) {
            setMessage(error instanceof Error ? error.message : '操作结果待核对，请先刷新');
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }
    return { busy, message, run, clearMessage: () => setMessage('') };
}

// @param filters 过滤条件。
// @param offset 服务端翻页位置。
// @returns 查询字符串。
export function query(filters: Record<string, string>, offset = 0) {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    Object.entries(filters).forEach(([key, value]) => {
        if (value.trim()) params.set(key, value.trim());
    });
    return '?' + params.toString();
}
