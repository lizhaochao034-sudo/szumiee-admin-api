// 座位服务的年度数据类型和同源管理请求。
import { useEffect, useMemo, useState } from 'react';
import { sameFetch } from '../../shared/http/client';

export type Room = { classroom_id: string; name: string; has_layout: boolean };
export type Person = { account_id: string; name: string; username: string; school: string | null };
export type Seat = { seat_id: string; seat_no: string; classroom_name: string; classroom_id: string };
export type Member = Person & { seat_assignment: Seat | null };
export type Tile = {
    row_no: number;
    col_no: number;
    cell_type: string;
    seat_no: string | null;
    is_active?: boolean | null;
};
export type Cell = Tile & { cell_id: string; is_active: boolean | null; assignment: Person | null };
export type Layout = { cells: Cell[]; layout_revision: number | null; seat_count: number; assigned_count: number };
export type Preview = {
    preview_id: string | null;
    errors: { cell: string | null; message: string }[];
    cells: Tile[];
    seat_count: number;
};

const seatBase = '/api/auth/seating';

// @param path 座位服务内的相对路径。
// @param init 写入或取消请求的选项。
// @returns 成功响应，保留文件和空正文。
export async function requestSeat(path: string, init?: RequestInit) {
    const response = await sameFetch(seatBase + path, init);

    if (!response['ok']) {
        const detail = await response.json().catch(() => ({}));

        if (response['status'] === 401) window.location.assign('/login');
        const message = response['status'] + ' · ' + (detail['detail'] || '座位服务暂不可用');
        throw Object.assign(new Error(message), { status: response['status'] });
    }

    return response;
}

// @param path 读取范围，空值表示等待用户选择。
// @param version 成功写入或手动刷新后的回读代数。
// @returns 仅返回当前范围对应的数据。
export function useSeatRead<T>(path: string, version: number) {
    // 切回相同年度和教室也要等本轮响应，防止用户操作上一轮座位。
    const key = useMemo(() => ({ path, version }), [path, version]);
    const [result, setResult] = useState<{ key: typeof key; data?: T; error?: string }>();

    useEffect(() => {
        if (!path) return;
        const controller = new AbortController();

        requestSeat(path, { signal: controller.signal })
            .then((response) => response.json())
            .then((data: T) => {
                if (!controller.signal.aborted) setResult({ key, data });
            })
            .catch((error: Error) => {
                if (!controller.signal.aborted) setResult({ key, error: error.message });
            });
        return () => controller.abort();
    }, [key, path]);

    return result?.key === key ? result : { key };
}

// @param method 管理接口的方法。
// @param body 契约定义的请求体。
// @returns 同源 JSON 请求选项。
export function jsonBody(method: string, body: unknown): RequestInit {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export type CampYears = { years: number[] };

// @param seat 已分配的座位，空值表示未分配。
// @returns 可用于分配预览的地址。
export function seatAddress(seat: Seat | null) {
    return seat ? seat['classroom_name'] + ' / ' + seat['seat_no'] : '未分配';
}

// @param member 当前已选成员及其年度原座。
// @param target 当前布局回读中的目标座位。
// @param roomName 目标教室名称。
// @param roomId 目标教室标识。
// @returns 同一套分配规则的变动预览或禁用原因。
export function buildPlan(member: Member, target: Cell, roomName: string, roomId: string) {
    const source = member['seat_assignment'];
    const occupant = target['assignment'];
    const address = roomName + ' / ' + target['seat_no'];

    if (!target['is_active']) return { error: '目标座位已停用' };
    if (occupant?.['account_id'] === member['account_id']) return { error: '该成员已在此座位' };
    if (occupant && !source) return { error: '目标座已分配。请先清空该座，或选择已有座位的成员交换。' };

    let text = member['name'] + '：' + seatAddress(source) + ' → ' + address;

    if (occupant) text += '；' + occupant['name'] + '：' + address + ' → ' + seatAddress(source);
    if (source && source['classroom_id'] !== roomId) text += '。本次仅调整座位，保留成员原有的训练营归属。';
    return { text };
}

// @param path 成员在所选年度的排座接口。
// @param target 已核对的目标座位。
// @param source 已核对的原座位。
// @returns 提交通过双方预期状态校验的分配结果。
export function saveAssignment(path: string, target: Cell, source: Seat | null) {
    return requestSeat(
        path,
        jsonBody('PUT', {
            seat_id: target['cell_id'],
            expected_current_seat_id: source?.['seat_id'] ?? null,
            expected_target_account_id: target['assignment']?.['account_id'] ?? null,
        }),
    );
}
