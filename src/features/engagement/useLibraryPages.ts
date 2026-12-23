// 累积当前目录或搜索结果，并保留失败批次供重试。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { requestResource, type Page } from './transport';

interface Listing<T> {
    offset: number;
    items: T[];
    next: number | null;
    pending: boolean;
    error?: string;
}

// @param path 当前目录或搜索接口路径，null 表示停用。
// @param revision 写入或刷新时递增的版本。
// @param identify 行的稳定标识。
// @returns 已读取的行、末尾状态及继续读取操作。
export function useLibraryPages<T>(path: string | null, revision: number, identify: (item: T) => string) {
    const scope = useMemo(() => ({ path, revision }), [path, revision]);
    const initial = useMemo<Listing<T>>(() => ({ offset: 0, items: [], next: null, pending: true }), []);
    const [result, setResult] = useState<{ scope: typeof scope; list: Listing<T> }>();
    const list = result?.['scope'] === scope ? result['list'] : initial;

    useEffect(() => {
        if (!scope['path'] || !list['pending']) return;
        const controller = new AbortController();
        const offset = list['offset'];

        requestResource(scope['path'] + '&offset=' + offset, { signal: controller.signal })
            .then(async (response) => {
                const page: Page<T> = await response.json();
                const next = page['next_offset'];

                if (next != null && (!Number.isInteger(next) || next <= offset)) {
                    throw new Error('分页游标未前进，请重试');
                }

                if (controller.signal.aborted) return;
                const rows = new Map(list['items'].map((item) => [identify(item), item]));

                for (const item of page['items']) rows.set(identify(item), item);
                setResult({ scope, list: { offset, items: [...rows.values()], next, pending: false } });
            })
            .catch((error) => {
                if (!controller.signal.aborted) {
                    setResult({ scope, list: { ...list, pending: false, error: String(error) } });
                }
            });

        return () => controller.abort();
    }, [identify, list, scope]);

    const load = useCallback(() => {
        const offset = list['error'] ? list['offset'] : list['next'];

        if (!scope['path'] || list['pending'] || offset == null) return;
        setResult({ scope, list: { ...list, offset, error: undefined, pending: true } });
    }, [list, scope]);

    return {
        items: list['items'],
        pending: !!path && list['pending'],
        error: list['error'],
        hasMore: !!path && list['next'] != null,
        loadedAll: !path || (!list['pending'] && !list['error'] && list['next'] == null),
        load,
    };
}
