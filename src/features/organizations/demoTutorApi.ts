// 定义隔离助教样例的字段和请求。
import { sameFetch } from '../../shared/http/client';

export type Member = {
    id: string;
    name: string;
    account: string;
    department: string;
    school: string;
    grade: string;
    camp_year: number | null;
};
export type Assignment = {
    id: number;
    owner_id: number;
    revision: number;
    kind: 'association' | 'camp';
    period: string;
    target: string;
    label: string;
};
export type Term = Member & { term_id: number; ended: boolean; assignments: Assignment[] };
export type Options = {
    members: Member[];
    grades: string[];
    courses: Record<string, string>;
    rooms: Record<string, Record<string, string>>;
};

const root = '/api/auth/demo-teaching-assistants/';

// @param path 样例路由的相对路径。
// @param method HTTP 方法。
// @param body 可选 JSON 正文。
// @param signal 页面当前目录读取的取消信号。
// @returns 样例响应，撤任没有正文。
export async function requestDemo<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await sameFetch(root + path, {
        method,
        signal,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        const problem = await response.json().catch(() => ({}));
        throw new Error(typeof problem['detail'] === 'string' ? problem['detail'] : '请求失败，请重试');
    }
    return response.status === 204 ? (undefined as T) : response.json();
}
