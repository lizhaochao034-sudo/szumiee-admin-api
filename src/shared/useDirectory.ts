import { useEffect, useState } from 'react';
import { requestData } from '../features/organizations/data';
export type DirectoryRow = {
    account_id: string;
    name: string;
    username: string;
    department: string | null;
    roles: string[];
    association_status: string;
    camp_departments: string[];
};
type Result = { items: DirectoryRow[]; matched_count: number; next_offset: number | null };

// 只有在全部分页读取一致后才允许按组选择。
export function useDirectory() {
    const [rows, setRows] = useState<DirectoryRow[]>();
    const [error, setError] = useState('');
    useEffect(() => {
        const ctl = new AbortController();
        async function read() {
            const byId = new Map<string, DirectoryRow>();
            let offset = 0,
                total: number | undefined;
            for (;;) {
                const data = await requestData<Result>('members?limit=100&offset=' + offset, { signal: ctl.signal });
                ctl.signal.throwIfAborted();
                total ??= data.matched_count;
                if (total !== data.matched_count) throw Error('名单发生变化，请重新打开。');
                for (const item of data.items) {
                    if (
                        !item.account_id ||
                        !item.association_status ||
                        !Array.isArray(item.roles) ||
                        byId.has(item.account_id)
                    )
                        throw Error('名单不完整，请重新打开。');
                    byId.set(item.account_id, item);
                }
                if (data.next_offset == null) break;
                if (!data.items.length || data.next_offset <= offset) throw Error('成员分页异常');
                offset = data.next_offset;
            }
            if (byId.size !== total) throw Error('人数变化，请重新打开。');
            setRows([...byId.values()]);
        }
        void read().catch((e) => {
            if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : '读取名单失败');
        });
        return () => ctl.abort();
    }, []);
    return { rows, error };
}
