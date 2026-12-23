// 渲染教室布局、方位标记及模拟卡槽状态。
import type { Cell, Tile } from './seatingApi';
import { slotState, type Slot } from './slotState';

const markers: Record<string, string> = {
    podium: '讲台',
    door: '门',
    front_door: '前门',
    back_door: '后门',
    window: '窗',
    blocked: '不可用',
};
// @param props 布局格和可选的实时选座交互。
// @returns 保留真实坐标及通道的可滚动地图。
export function SeatGrid({
    tiles,
    cells,
    selected,
    slots,
    onSelect,
}: {
    tiles?: Tile[];
    cells?: Cell[];
    selected?: string;
    slots?: Record<string, Slot>;
    onSelect?: (id: string) => void;
}) {
    return (
        <div className="seat-scroll">
            <div className="seat-grid">
                {(cells ?? tiles ?? []).map((tile) => {
                    const position = { gridRow: tile.row_no, gridColumn: tile.col_no };
                    const key = tile.row_no + ':' + tile.col_no;

                    if (tile.cell_type !== 'seat')
                        return (
                            <span className="seat-marker" key={key} style={position}>
                                {markers[tile.cell_type] ?? tile.cell_type}
                            </span>
                        );

                    const cell = 'cell_id' in tile ? (tile as Cell) : undefined;
                    const id = cell?.cell_id;
                    const person = onSelect && cell ? cell.assignment?.name : null;
                    const [state, detail] =
                        tile.is_active === false
                            ? ['disabled', '已停用']
                            : onSelect && cell
                              ? slotState(cell, slots?.[cell.cell_id])
                              : ['empty', ''];
                    const content = (
                        <>
                            <strong>{tile.seat_no}</strong>
                            {person && <span title={person}>{person}</span>}
                            {detail && <small>{state === 'warning' ? '卡片异常' : detail}</small>}
                        </>
                    );

                    return onSelect && id && state !== 'disabled' ? (
                        <button
                            type="button"
                            className={'seat-tile seat-' + state}
                            key={id}
                            style={position}
                            aria-pressed={id === selected}
                            data-seat-id={id}
                            data-seat-no={tile.seat_no}
                            onClick={() => onSelect(id)}
                        >
                            {content}
                        </button>
                    ) : (
                        <span key={id ?? key} style={position} className={'seat-tile seat-' + state}>
                            {content}
                        </span>
                    );
                })}
            </div>
        </div>
    );
}
