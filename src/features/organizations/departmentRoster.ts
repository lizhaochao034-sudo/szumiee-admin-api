// 读取可核对的全量部门轻量名单，供跨页筛选、职称摘要和换届确认使用。
import { useEffect, useState } from 'react';
import { requestData } from './data';
import type { Detail, Member } from './data';

const INDEX_PAGE_SIZE = 100;
const MAX_INDEX_ROWS = 5000;
const MAX_INDEX_PAGES = MAX_INDEX_ROWS / INDEX_PAGE_SIZE;

export const GROUPS = [
    { id: 'functional', title: '职能部', names: ['组织部', '宣传部', '培训部'] },
    { id: 'business', title: '业务部', names: ['硬件部', '软件算法部', '系统部', '嵌入式软件部'] },
];

// @param member 接口返回的当前部门成员与职称。
// @param department 部门名称，用于识别服务端补写的前缀。
// @returns 归一后的真实职称，保留无法归类的明文。
export function getDepartmentTitles(member: Member, department: string): string[] {
    const roles = ['部长', '副部长', '干事'];
    const titles = member['titles'].map(
        (title) =>
            roles.find(
                (role) =>
                    title === role ||
                    [department + role, department + ' ' + role, department + '·' + role].includes(title),
            ) ?? title,
    );

    return [...new Set(titles.length ? titles : ['成员'])];
}

async function readRoster(path: string, firstPage: Detail, signal: AbortSignal): Promise<Member[]> {
    const count = firstPage['member_count'];

    if (count > MAX_INDEX_ROWS) throw new Error('本部门超过 5000 人，暂无法进行全量筛选。');
    if (firstPage['members']['next_offset'] === null && firstPage['members']['items'].length === count) {
        return firstPage['members']['items'];
    }

    const members = new Map<string, Member>();
    let offset = 0;

    for (let page = 0; page < MAX_INDEX_PAGES; page += 1) {
        const data = await requestData<Detail>(path + '?offset=' + offset + '&limit=' + INDEX_PAGE_SIZE, { signal });

        if (data['revision'] !== firstPage['revision'] || data['member_count'] !== count) break;
        for (const member of data['members']['items']) members.set(member['account_id'], member);
        const next = data['members']['next_offset'];

        if (next === null && members.size === count) return [...members.values()];
        if (next === null || next !== offset + INDEX_PAGE_SIZE) break;
        offset = next;
    }

    throw new Error('无法核对完整部门名单，可能有成员变动，请重新读取。');
}

type Roster = { firstPage: Detail; data?: Member[]; error?: string };

// @param path 组织详情请求路径。
// @param firstPage 当前版本的首屏数据及总人数。
// @returns 同版本完整名单或错误，路由离开或版本更新时中止旧请求。
export function useDepartmentRoster(path: string, firstPage?: Detail): Omit<Roster, 'firstPage'> {
    const [result, setResult] = useState<Roster>();

    useEffect(() => {
        if (!firstPage) return;
        const controller = new AbortController();

        readRoster(path, firstPage, controller.signal)
            .then((data) => {
                if (!controller.signal.aborted) setResult({ firstPage, data });
            })
            .catch((error: Error) => {
                if (!controller.signal.aborted) setResult({ firstPage, error: error.message });
            });

        return () => controller.abort();
    }, [path, firstPage]);

    return result?.['firstPage'] === firstPage && result ? result : {};
}
