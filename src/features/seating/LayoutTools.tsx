// 在弹窗暂存教室布局，按读取时的版本一次提交。
import { useState } from 'react';
import { Modal } from 'antd';
import { jsonBody, requestSeat } from './seatingApi';
import { SeatGrid } from './SeatGrid';
import type { Slot } from './slotState';
import type { Cell, Layout, Room } from './seatingApi';

type Change =
    | { operation: 'add_seat'; row_no: number; col_no: number; is_active: boolean }
    | { operation: 'move_seat'; cell_id: string; row_no: number; col_no: number }
    | { operation: 'set_seat_active'; cell_id: string; is_active: boolean };

// @param props 教室、版本化布局、模拟状态及提交回调。
// @returns 支持增设、移动、停用与取消的布局草稿弹窗。
export function LayoutTools({
    room,
    layout,
    slots,
    close,
    reload,
    saved,
}: {
    room: Room;
    layout: Layout;
    slots: Record<string, Slot>;
    close: () => void;
    reload: () => void;
    saved: () => void;
}) {
    const [state, setState] = useState(() => ({ base: layout, cells: layout.cells }));
    const [selected, setSelected] = useState('');
    const [row, setRow] = useState('1');
    const [column, setColumn] = useState('1');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [stale, setStale] = useState(false);
    const { base, cells } = state;
    const cell = cells.find((item) => item.cell_id === selected);
    const seats = cells.filter((item) => item.cell_type === 'seat');
    const originals = new Map(base.cells.map((item) => [item.cell_id, item]));
    const changes: Change[] = [];

    for (const item of seats) {
        const original = originals.get(item.cell_id);
        const coordinates = { row_no: item.row_no, col_no: item.col_no };

        if (!original) changes.push({ operation: 'add_seat', ...coordinates, is_active: Boolean(item.is_active) });
        else {
            if (item.row_no !== original.row_no || item.col_no !== original.col_no) {
                changes.push({ operation: 'move_seat', cell_id: item.cell_id, ...coordinates });
            }

            if (item.is_active !== original.is_active) {
                changes.push({
                    operation: 'set_seat_active',
                    cell_id: item.cell_id,
                    is_active: Boolean(item.is_active),
                });
            }
        }
    }

    function applyCoordinates() {
        const [nextRow, nextColumn] = [Number(row), Number(column)];

        if (![nextRow, nextColumn].every((value) => Number.isInteger(value) && value >= 1 && value <= 40)) {
            setMessage('行、列应在 1 到 40 之间');
            return;
        }

        if (cells.some((item) => item.cell_id !== selected && item.row_no === nextRow && item.col_no === nextColumn)) {
            setMessage('该坐标已有座位或布局标记');
            return;
        }

        const coordinate = { row_no: nextRow, col_no: nextColumn };

        if (cell) setState({ base, cells: cells.map((item) => (item === cell ? { ...item, ...coordinate } : item)) });
        else {
            const number = Math.max(0, ...seats.map((item) => Number(item.seat_no))) + 1;
            const added: Cell = {
                ...coordinate,
                cell_type: 'seat',
                seat_no: String(number).padStart(2, '0'),
                cell_id: 'draft:' + number,
                is_active: true,
                assignment: null,
            };

            setState({ base, cells: [...cells, added] });
            setSelected(added.cell_id);
        }

        setMessage('');
    }

    function toggleActive() {
        if (!cell) return;
        const slot = slots[cell.cell_id];

        if (cell.is_active && cell.assignment) setMessage('请先清空座位分配');
        else if (cell.is_active && (slot?.offline || slot?.card != null)) {
            setMessage('请先拔出模拟卡片并恢复卡槽在线');
        } else {
            setState({
                base,
                cells: cells.map((item) => (item === cell ? { ...item, is_active: !item.is_active } : item)),
            });
            setMessage('');
        }
    }

    async function save() {
        setMessage('');
        setBusy(true);
        try {
            await requestSeat(
                '/classrooms/' + encodeURIComponent(room.classroom_id) + '/layout',
                jsonBody('PATCH', {
                    expected_layout_revision: base.layout_revision,
                    changes,
                }),
            );
            saved();
        } catch (error) {
            // 连接中断或超时不能证明写入失败，回读前不允许重放草稿。
            const isInterrupted = error instanceof TypeError || error instanceof DOMException;
            const feedback = isInterrupted ? '未收到布局保存结果' : String(error);

            setMessage(feedback);
            setStale(isInterrupted || feedback.includes('布局版本已变化') || feedback.includes('请刷新后重试'));
        } finally {
            setBusy(false);
        }
    }

    // 关闭过期草稿时同步刷新外层地图，避免再次打开旧版本。
    const dismiss = stale ? reload : close;

    return (
        <Modal
            open
            centered
            width={900}
            title={'布局编辑 · ' + room.name}
            mask={{ closable: false }}
            onCancel={busy ? undefined : dismiss}
            closable={!busy}
            keyboard={!busy}
            footer={
                <div className="seat-module seat-actions">
                    <button disabled={busy} onClick={dismiss}>
                        取消
                    </button>
                    {stale && (
                        <button disabled={busy} onClick={reload}>
                            放弃草稿并读取最新布局
                        </button>
                    )}
                    <button
                        className="seat-primary"
                        disabled={busy || stale || !changes.length}
                        onClick={() => void save()}
                    >
                        保存布局
                    </button>
                </div>
            }
        >
            <div className="seat-module">
                <SeatGrid cells={cells} />
                <fieldset className="seat-fields seat-layout-fields" disabled={busy || stale}>
                    <label>
                        座位
                        <select
                            aria-label="座位"
                            value={selected}
                            onChange={(event) => {
                                const id = event.target.value;
                                const item = cells.find((candidate) => candidate.cell_id === id);

                                setSelected(id);
                                setRow(String(item?.row_no ?? 1));
                                setColumn(String(item?.col_no ?? 1));
                                setMessage('');
                            }}
                        >
                            <option value="">新增座位</option>
                            {seats.map((item) => (
                                <option key={item.cell_id} value={item.cell_id}>
                                    {item.seat_no}
                                    {!item.is_active && ' · 停用'}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        行
                        <input
                            type="number"
                            min="1"
                            max="40"
                            value={row}
                            onChange={(event) => setRow(event.target.value)}
                        />
                    </label>
                    <label>
                        列
                        <input
                            type="number"
                            min="1"
                            max="40"
                            value={column}
                            onChange={(event) => setColumn(event.target.value)}
                        />
                    </label>
                    <button onClick={applyCoordinates}>应用坐标</button>
                    <button data-admin-remove={cell?.is_active !== false} disabled={!cell} onClick={toggleActive}>
                        {cell?.is_active === false ? '启用' : '停用'}
                    </button>
                </fieldset>
                {message && (
                    <p role="alert">
                        {message}
                        {stale && '。请读取最新布局后重新编辑。'}
                    </p>
                )}
            </div>
        </Modal>
    );
}
