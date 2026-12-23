// 管理组织接口的同源传输、过期查询和错误反馈。
import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../shared/http/client';

export type Page<T> = { items: T[]; next_offset: number | null };
export type Organization = {
    organization_id: string;
    name: string;
    kind: 'department' | 'camp';
    camp_year: number | null;
    member_count: number;
};
export type Member = {
    account_id: string;
    name: string | null;
    school: string | null;
    grade: string | null;
    titles: string[];
    username?: string | null;
    duties?: string[];
    training_status?: 'active' | 'withdrawn' | null;
    camp_role?: 'leader' | 'student' | null;
};
export type Group = {
    group_id: string;
    name: string;
    revision: number;
    leader_account_id: string | null;
    leader_name?: string | null;
    leader_username?: string | null;
};
export type Detail = Organization & {
    members: Page<Member>;
    groups: Group[] | null;
    revision: string | null;
    titles_available: boolean;
    active_count: number;
    school_count: number;
    matched_count: number;
};
export type Scope = {
    revision: string;
    course_ids: string[];
    route_ids: string[];
    grades: string[];
    classroom_ids: string[];
    course_names?: Record<string, string>;
    course_routes?: Record<string, string[]>;
    classroom_names?: Record<string, string>;
};
export type Term = {
    assistant_id: string;
    account_id: string;
    name: string;
    school: string | null;
    title: string;
    started_at: string | null;
    ended_at: string | null;
    assignments: Scope | null;
    active_course_ids: string[];
    username: string | null;
    grade?: string | null;
    department?: string | null;
    assistant_type?: 'association' | 'camp' | null;
    camp_year?: number | null;
};

// 仅在服务端明确拒绝业务输入时使用。连接中断无法证明写入未生效。
export class OrganizationRejection extends Error {}

// 传送 Cookie 并解析业务拒绝原因。
// @param path 管理会话下的相对业务路径。
// @param options 中止信号、方法与请求体。
// @returns 服务端真实回执。
export async function requestData<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await apiFetch(path, {
        ...options,
        headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    });
    if (response.status === 401) {
        window.location.replace('/login');
        throw new Error('会话已过期，请重新登录');
    }
    const body = await response.json();
    if (!response.ok) {
        const message = typeof body?.detail === 'string' ? body.detail : '服务暂不可用';
        const reason = response.status + ' · ' + message;

        if ([403, 404, 409, 422].includes(response.status)) throw new OrganizationRejection(reason);
        throw new Error(reason);
    }
    return body;
}

// 为助教弹窗读完所有候选，只有成员和在任名单都完整时才能展示任命候选。
// @param directory 成员或在任助教目录。
// @param key 跨页去重的账号或任期标识。
// @param signal 弹窗关闭时中止后续请求。
// @returns 按服务端顺序整理的完整名单。
// @throws 任意一页读取失败或分页起点无效时，拒绝返回部分名单。
export async function requestDirectoryItems<T>(
    directory: 'members' | 'teaching-assistants',
    key: keyof T,
    signal: AbortSignal,
): Promise<T[]> {
    const path = directory === 'members' ? 'members?limit=100' : 'teaching-assistants?state=active&limit=100';
    const items = new Map<string, T>();
    let offset = 0;

    while (true) {
        signal.throwIfAborted();
        const page = await requestData<Page<T>>(offset ? path + '&offset=' + offset : path, { signal });

        for (const item of page['items']) {
            const id = item[key];

            if (typeof id !== 'string' || !id) throw new Error('候选名单缺少标识，请刷新后重试');
            items.set(id, item);
        }

        const next = page['next_offset'];

        if (next === null) return [...items.values()];
        if (!Number.isSafeInteger(next) || next <= offset || next > 1_000_000) {
            throw new Error('候选名单分页异常，请刷新后重试');
        }

        offset = next;
    }
}

// 把页码对应到服务端返回的起点，向后翻页时保留已读路径。
// @returns 当前页码、查询起点与按已知起点导航的回调。
export function useOffsetPagination() {
    const [offsets, setOffsets] = useState([0]);
    const page = offsets.length;

    function changePage(target: number, nextOffset?: number | null) {
        if (target >= 1 && target < page) {
            setOffsets(offsets.slice(0, target));
        } else if (target === page + 1 && nextOffset != null) {
            setOffsets([...offsets, nextOffset]);
        }
    }

    function resetPage() {
        setOffsets([0]);
    }

    return { page, offset: offsets[page - 1], changePage, resetPage };
}

// 避免旧筛选或旧版本请求覆盖当前页。
// @param path 当前只读路径，null 表示该查询当前不需要执行。
// @param version 显式回读代数。
// @returns 当前查询的结果或错误。
export function useResource<T>(path: string | null, version: number): { data?: T; error?: string } {
    // 筛选清空后仍需区分两轮相同路径的目录与名单。
    const key = useMemo(() => ({ path, version }), [path, version]);
    const [result, setResult] = useState<{ key: typeof key; data?: T; error?: string }>();

    useEffect(() => {
        if (!path) return;
        const controller = new AbortController();

        requestData<T>(path, { signal: controller.signal })
            .then((data) => {
                if (!controller.signal.aborted) setResult({ key, data });
            })
            .catch((error) => {
                if (!controller.signal.aborted) setResult({ key, error: String(error.message) });
            });
        return () => controller.abort();
    }, [key, path]);

    return result?.key === key ? result : {};
}
