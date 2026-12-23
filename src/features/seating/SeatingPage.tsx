// 按参营年度和教室展示座位图，并协调地图上的操作。
import { lazy, Suspense, useEffect, useState } from 'react';
import { Modal } from 'antd';
import { useSearchParams } from 'react-router';
import { useAdminSession } from '../auth/session';
import { requestSeat, useSeatRead } from './seatingApi';
import type { CampYears, Cell, Layout, Room } from './seatingApi';
import { LayoutTools } from './LayoutTools';
import { SeatGrid } from './SeatGrid';
import { seatStates, slotState, type Slot } from './slotState';
import { SeatImportDialog } from './SeatImportDialog';
import { SeatAssignmentDialog } from './SeatAssignmentDialog';
import { SlotDialog } from './SlotDialog';
import './seating.css';

const MemberDetail = lazy(() =>
    import('../auth/MemberDetailDialog').then((module) => ({
        default: module.MemberDetailDialog,
    })),
);
const enc = encodeURIComponent;
type Dialog = 'assign' | 'layout' | 'import' | 'insert' | 'clear' | 'member' | '';

// @returns 当前营期的教室与座位详情工作区。
export function SeatingPage() {
    const { identity } = useAdminSession();
    const hasBusinessAccess = identity.write_capabilities?.['business_admin'] === true;
    const hasSeatAccess = hasBusinessAccess && identity.write_capabilities?.['seating_write'] === true;
    const [params, setParams] = useSearchParams();
    const [version, refresh] = useState(0);
    const [dialog, setDialog] = useState<Dialog>('');
    const [slotsByYear, setSlots] = useState<Record<string, Record<string, Slot>>>({});
    const [feedback, setFeedback] = useState('');
    const [isError, setError] = useState(false);
    const [busy, setBusy] = useState(false);
    const rooms = useSeatRead<{ items: Room[] }>('/classrooms', version);
    const [campAttempt, retryCamps] = useState(0);
    const camps = useSeatRead<CampYears>('/camps', campAttempt);
    const yearOptions = camps.data?.years ?? [];
    const preferredYear = Number(params.get('camp_year'));
    const year = yearOptions.includes(preferredYear) ? preferredYear : yearOptions[0];
    const yearKey = String(year ?? '');
    const roomList = rooms.data?.items ?? [];
    const roomId = params.get('classroom_id');
    const room = roomList.find((item) => item.classroom_id === roomId) ?? roomList[0];
    const cellId = params.get('seat_id') ?? '';
    const layout = useSeatRead<Layout>(
        room && year ? '/classrooms/' + enc(room.classroom_id) + '/layout?camp_year=' + year : '',
        version,
    );
    const cell = layout.data?.cells.find((item) => item.cell_id === cellId && item.is_active);
    const slots = slotsByYear[yearKey] ?? {};
    const slot = cell ? slots[cell.cell_id] : undefined;
    const inserted =
        layout.data?.cells.filter((item) => {
            const state = slots[item.cell_id];

            return item.is_active && state?.card != null && !state.offline;
        }).length ?? 0;
    const person = cell?.assignment;
    const waiting = rooms.data == null || camps.data == null;

    useEffect(() => {
        if (!cell) return;
        document
            .getElementById('seat-work-map')
            ?.querySelector<HTMLElement>('[data-seat-id="' + CSS.escape(cell.cell_id) + '"]')
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [cell]);

    function select(nextYear: number | undefined, nextRoom: string | undefined, nextSeat?: string) {
        const query = new URLSearchParams();

        if (nextYear) query.set('camp_year', String(nextYear));
        if (nextRoom) query.set('classroom_id', nextRoom);
        if (nextSeat) query.set('seat_id', nextSeat);
        setParams(query, { replace: true });
    }

    // 年度失败时单独恢复，保留已读教室。若两项都失败，同一次操作重试两项。
    function retryReads() {
        if (camps.error) retryCamps((value) => value + 1);
        if (!camps.error || rooms.error) refresh((value) => value + 1);
    }

    function report(message: string, error = false) {
        setFeedback(message);
        setError(error);
    }

    function showDialog(next: Dialog) {
        if (next && next !== 'member' && next !== 'insert' && !hasSeatAccess) {
            report('当前仅可查看座位，未开放导入、布局调整和排座。', true);
            return;
        }
        setDialog(next);
    }

    async function apply(action: () => Promise<void>, message: string) {
        setBusy(true);
        try {
            await action();
            report(message);
            return true;
        } catch (error) {
            report(String(error) + '。请核对回读状态后再操作。', true);
            return false;
        } finally {
            showDialog('');
            refresh((value) => value + 1);
            setBusy(false);
        }
    }

    async function download() {
        try {
            const response = await requestSeat('/layout-imports/template');
            const url = URL.createObjectURL(await response.blob());
            const anchor = document.createElement('a');

            anchor.href = url;
            anchor.download = '座位表导入模板.xlsx';
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            report(String(error), true);
        }
    }

    function updateSlot(nextCell: Cell, fields: Partial<Slot>) {
        setSlots((previous) => ({
            ...previous,
            [yearKey]: {
                ...previous[yearKey],
                [nextCell.cell_id]: {
                    ...(previous[yearKey]?.[nextCell.cell_id] ?? { card: null, offline: false }),
                    ...fields,
                    time: new Date().toLocaleString('zh-CN'),
                },
            },
        }));
    }

    function close() {
        showDialog('');
    }

    return (
        <main className="seat-work seat-module">
            <header className="seat-heading">
                <div>
                    <h1>座位表管理</h1>
                </div>
                <div className="seat-actions">
                    <button onClick={() => void download()}>下载空白模板</button>
                    <button
                        className="seat-primary"
                        disabled={!hasBusinessAccess || !rooms.data || busy}
                        onClick={() => showDialog('import')}
                    >
                        导入 Excel
                    </button>
                </div>
            </header>
            <section className="seat-bar seat-card">
                <div className="seat-fields">
                    <label>
                        训练营
                        <select
                            aria-label="训练营"
                            value={year ?? ''}
                            disabled={busy || !yearOptions.length}
                            onChange={(event) => select(Number(event.target.value), room?.classroom_id)}
                        >
                            {!yearOptions.length && <option value="">暂无参营期次</option>}
                            {yearOptions.map((option) => (
                                <option value={option} key={option}>
                                    {option} 年卓工训练营
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        教室
                        <select
                            aria-label="教室"
                            value={room?.classroom_id ?? ''}
                            disabled={busy || !roomList.length}
                            onChange={(event) => select(year, event.target.value)}
                        >
                            {!roomList.length && <option value="">暂无教室</option>}
                            {roomList.map((item) => (
                                <option key={item.classroom_id} value={item.classroom_id}>
                                    {item.name}
                                    {!item.has_layout && ' · 待补座位图'}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                <div className="seat-stats" role="group" aria-label="座位统计">
                    <span>
                        座位 <b>{layout.data?.seat_count ?? '—'}</b>
                    </span>
                    <span>
                        已分配 <b>{layout.data?.assigned_count ?? '—'}</b>
                    </span>
                    <span title="统计当前教室和年度的在线模拟插卡，包含异常卡片">
                        模拟已插卡 <b>{layout.data ? inserted : '—'}</b>
                    </span>
                    {Boolean(layout.data?.layout_revision) && (
                        <button disabled={!hasBusinessAccess || busy} onClick={() => showDialog('layout')}>
                            布局编辑
                        </button>
                    )}
                </div>
            </section>
            {(rooms.error || camps.error || layout.error || (feedback && isError)) && (
                <p role="alert">
                    {rooms.error || camps.error || layout.error || feedback}{' '}
                    <button disabled={busy} onClick={retryReads}>
                        重新读取
                    </button>
                </p>
            )}
            {feedback && !isError && <p role="status">{feedback}</p>}
            <div className="seat-columns">
                <section className="seat-card" id="seat-work-map" aria-label="教室座位图">
                    <h2>{room?.name ?? '教室座位图'}</h2>
                    {layout.data?.cells.length ? (
                        <>
                            <div className="seat-legend" aria-label="卡槽状态图例">
                                {Object.entries(seatStates).map(([key, label]) => (
                                    <span key={key} className={'seat-' + key}>
                                        {label}
                                    </span>
                                ))}
                            </div>
                            <SeatGrid
                                cells={layout.data.cells}
                                selected={cellId}
                                slots={slots}
                                onSelect={(id) => select(year, room?.classroom_id, id)}
                            />
                        </>
                    ) : (
                        !rooms.error &&
                        !layout.error &&
                        !camps.error && (
                            <p className="seat-muted">
                                {waiting || (year && room?.has_layout && !layout.data)
                                    ? '正在读取座位图…'
                                    : !room
                                      ? '暂无教室'
                                      : !room.has_layout
                                        ? '待补座位图。导入此教室的 Excel 布局后即可分配座位。'
                                        : '暂无参营期次'}
                            </p>
                        )
                    )}
                </section>
                <section className="seat-card seat-detail" aria-label="座位详情">
                    <h2>{cell ? room?.name + ' / ' + cell.seat_no : '座位详情'}</h2>
                    {cell && (
                        <>
                            <dl>
                                <dt>分配人员</dt>
                                <dd>{person?.name ?? '未分配'}</dd>
                                <dt>模拟卡槽</dt>
                                <dd>
                                    {room?.classroom_id}/{cell.seat_no}
                                </dd>
                                <dt>卡槽状态</dt>
                                <dd>{slotState(cell, slot)[1]}</dd>
                                <dt>更新时间</dt>
                                <dd>{slot?.time || '—'}</dd>
                            </dl>
                            <div className="seat-actions">
                                <button
                                    className="seat-primary"
                                    disabled={!hasBusinessAccess || busy}
                                    onClick={() => showDialog('assign')}
                                >
                                    分配成员 / 换座
                                </button>
                                {person && <button onClick={() => showDialog('member')}>查看成员</button>}
                                {person && (
                                    <button
                                        data-admin-remove
                                        disabled={!hasBusinessAccess || busy}
                                        onClick={() => showDialog('clear')}
                                    >
                                        清空座位
                                    </button>
                                )}
                            </div>
                            <h3>NFC 模拟</h3>
                            <p className="seat-muted">刷新页面后清除模拟状态。现场设备待接入。</p>
                            <div className="seat-actions">
                                <button disabled={slot?.offline} onClick={() => showDialog('insert')}>
                                    模拟插卡
                                </button>
                                <button
                                    disabled={slot?.card == null || slot.offline}
                                    onClick={() => updateSlot(cell, { card: null })}
                                >
                                    模拟拔卡
                                </button>
                                <button onClick={() => updateSlot(cell, { offline: !slot?.offline })}>
                                    {slot?.offline ? '模拟恢复' : '模拟离线'}
                                </button>
                            </div>
                        </>
                    )}
                </section>
            </div>
            {hasSeatAccess && dialog === 'assign' && room && cell && year && (
                <SeatAssignmentDialog
                    year={year}
                    room={room}
                    cell={cell}
                    busy={busy}
                    version={version}
                    close={close}
                    apply={apply}
                />
            )}
            {hasSeatAccess && dialog === 'layout' && room && layout.data && (
                <LayoutTools
                    room={room}
                    layout={layout.data}
                    slots={Object.assign(
                        {},
                        ...Object.values(slotsByYear).map((values) =>
                            Object.fromEntries(
                                Object.entries(values).filter(([, value]) => value.offline || value.card !== null),
                            ),
                        ),
                    )}
                    close={close}
                    reload={() => {
                        close();
                        report('已放弃过期草稿，正在读取最新布局。');
                        refresh((value) => value + 1);
                    }}
                    saved={() => {
                        close();
                        report('布局已保存');
                        refresh((value) => value + 1);
                    }}
                />
            )}
            {hasSeatAccess && dialog === 'import' && (
                <SeatImportDialog
                    rooms={roomList}
                    current={room}
                    close={close}
                    imported={(id) => {
                        close();
                        if (id === null) {
                            report('导入结果未确认，请先核对教室和座位图，避免重复导入。', true);
                        } else {
                            select(year, id);
                            report('教室座位图已生成');
                        }
                        refresh((value) => value + 1);
                    }}
                />
            )}
            {dialog === 'insert' && room && year && cell && (
                <SlotDialog
                    room={room}
                    year={year}
                    cell={cell}
                    close={close}
                    insert={(card) => {
                        updateSlot(cell, { card });
                        close();
                    }}
                />
            )}
            {dialog === 'member' && person && (
                <Suspense fallback={<p>正在读取成员详情…</p>}>
                    <MemberDetail
                        accountId={person.account_id}
                        onClose={() => {
                            close();
                            refresh((value) => value + 1);
                        }}
                    />
                </Suspense>
            )}
            {hasSeatAccess && dialog === 'clear' && person && cell && (
                <Modal
                    open
                    centered
                    title="清空座位"
                    onCancel={close}
                    closable={!busy}
                    keyboard={!busy}
                    mask={{ closable: false }}
                    footer={
                        <div className="seat-module seat-actions">
                            <button disabled={busy} onClick={close}>
                                取消
                            </button>
                            <button
                                disabled={busy}
                                className="seat-primary admin-remove-solid"
                                onClick={() =>
                                    void apply(async () => {
                                        await requestSeat(
                                            '/camps/' +
                                                year +
                                                '/members/' +
                                                enc(person.account_id) +
                                                '/seat?expected_seat_id=' +
                                                enc(cell.cell_id),
                                            { method: 'DELETE' },
                                        );
                                    }, '座位已清空')
                                }
                            >
                                确认清空
                            </button>
                        </div>
                    }
                >
                    <p>
                        确认解除 {room?.name} / {cell.seat_no} 与 {person.name} 的座位分配？
                    </p>
                </Modal>
            )}
        </main>
    );
}
