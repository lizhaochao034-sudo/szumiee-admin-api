// 定义座位状态图例和本地卡槽的状态转换。
import type { Cell } from './seatingApi';

export const seatStates = {
    empty: '未分配',
    assigned: '未插卡',
    present: '已插卡',
    warning: '卡片异常',
    offline: '离线',
};
export type Slot = { card: string | null; offline: boolean; time: string };

// @param cell 带当年人员分配的座位。
// @param slot 浏览器内模拟状态。
// @returns 状态图例对应颜色和详细说明。
export function slotState(cell: Cell, slot?: Slot): [keyof typeof seatStates, string] {
    if (slot?.offline) return ['offline', '离线'];
    if (slot?.card === '') return ['warning', '未知卡'];
    if (slot?.card != null && !cell.assignment) return ['warning', '未分配座位插卡'];
    if (slot?.card != null && slot.card !== cell.assignment?.account_id) return ['warning', '错座插卡'];
    if (slot?.card != null) return ['present', '已插卡'];
    return cell.assignment ? ['assigned', '未插卡'] : ['empty', '未分配'];
}
