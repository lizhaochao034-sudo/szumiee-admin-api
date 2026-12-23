import { useEffect, useState } from 'react';
import { apiFetch } from './http/client';
// 无完整选项接口时，读取同一筛选条件的所有页。页码或总数异常时拒绝返回不完整数据。
export function usePagedRows<T>(
    path: string | null,
    revision = 0,
    nested = false,
    first?: { items: T[]; total: number; next_offset: number | null },
) {
    const key = JSON.stringify([path, revision, nested]);
    const [result, setResult] = useState<{ key: string; rows?: T[]; error?: string }>();
    useEffect(() => {
        if (!path) return;
        const ctl = new AbortController();
        const endpoint = path;
        async function read() {
            const rows: T[] = first ? [...first.items] : [];
            let offset = first?.next_offset ?? 0,
                total: number | undefined = first?.total;
            if (first && (!offset || offset !== rows.length)) throw Error('分页不完整，请刷新');
            for (;;) {
                const res = await apiFetch(
                    endpoint + (endpoint.includes('?') ? '&' : '?') + 'limit=20&offset=' + offset,
                    { signal: ctl.signal },
                );
                if (!res.ok) throw Error('读取失败（' + res.status + '）');
                const payload = await res.json();
                const page = nested ? payload.members : payload;
                const count = payload.matched_count ?? payload.total;
                if (typeof count === 'number') {
                    total ??= count;
                    if (total !== count) throw Error('名单已更新，请刷新');
                }
                rows.push(...page.items);
                if (page.next_offset == null) break;
                if (!page.items.length || page.next_offset !== rows.length) throw Error('分页不完整，请刷新');
                offset = page.next_offset;
            }
            if (total !== undefined && total !== rows.length) throw Error('数量已变化，请刷新');
            if (!ctl.signal.aborted) setResult({ key, rows });
        }
        void read().catch((e) => {
            if (!ctl.signal.aborted) setResult({ key, error: String(e.message || e) });
        });
        return () => ctl.abort();
    }, [path, key, nested, first]);
    return result?.key === key ? result : { rows: undefined, error: undefined };
}
export function choices(values: (string | null | undefined)[]) {
    return [...new Set(values.filter((v): v is string => !!v))]
        .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
        .map((value) => ({ value, label: value }));
}
