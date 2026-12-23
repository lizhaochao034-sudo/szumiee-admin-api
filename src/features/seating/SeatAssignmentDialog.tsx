// 从座位图选择参营成员，核对初次分配、移座或双向换座。
import { useState } from 'react';
import { Modal } from 'antd';
import { buildPlan, saveAssignment, seatAddress, useSeatRead } from './seatingApi';
import type { Cell, Member, Room } from './seatingApi';

// @param props 锁定的教室、目标座位、年度和提交回调。
// @returns 带组合筛选及原分页规则的分配弹窗。
export function SeatAssignmentDialog({
    year,
    room,
    cell,
    busy,
    version,
    close,
    apply,
}: {
    year: number;
    room: Room;
    cell: Cell;
    busy: boolean;
    version: number;
    close: () => void;
    apply: (action: () => Promise<void>, message: string) => Promise<boolean>;
}) {
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('');
    const [offset, setOffset] = useState(0);
    const [memberId, setMember] = useState('');
    const path = '/camps/' + year;
    const params = new URLSearchParams({ q: query, offset: String(offset), limit: '20' });

    if (filter === 'missing') params.set('school_missing', 'true');
    else if (filter) params.set('school', filter.slice(7));

    const schools = useSeatRead<{ schools: (string | null)[] }>(path + '/schools', 0);
    const roster = useSeatRead<{ items: Member[]; next_offset: number | null }>(path + '/members?' + params, version);
    const person = roster.data?.items.find((item) => item.account_id === memberId);
    const plan = person ? buildPlan(person, cell, room.name, room.classroom_id) : { error: '请选择训练营成员' };

    async function confirm() {
        if (!person || plan.error) return;
        const saved = await apply(async () => {
            await saveAssignment(
                path + '/members/' + encodeURIComponent(person.account_id) + '/seat',
                cell,
                person.seat_assignment,
            );
        }, '座位分配已更新');

        if (saved) close();
        else setMember('');
    }

    return (
        <Modal
            open
            centered
            width={900}
            title="分配成员 / 换座"
            mask={{ closable: false }}
            onCancel={busy ? undefined : close}
            keyboard={!busy}
            closable={!busy}
            footer={
                <div className="seat-module seat-actions">
                    <button disabled={busy} onClick={close}>
                        取消
                    </button>
                    <button
                        className="seat-primary"
                        disabled={busy || Boolean(plan.error)}
                        onClick={() => void confirm()}
                    >
                        确认分配
                    </button>
                </div>
            }
        >
            <div className="seat-module">
                <p>
                    <strong>目标座位</strong> {room.name} / {cell.seat_no} · {cell.assignment?.name ?? '未分配'}
                </p>
                <div className="seat-fields">
                    <label>
                        搜索成员
                        <input
                            type="search"
                            placeholder="姓名或账号"
                            value={query}
                            maxLength={128}
                            disabled={busy}
                            onChange={(event) => {
                                setQuery(event.target.value);
                                setOffset(0);
                                setMember('');
                            }}
                        />
                    </label>
                    <label>
                        学校
                        <select
                            aria-label="学校"
                            value={filter}
                            disabled={busy}
                            onChange={(event) => {
                                setFilter(event.target.value);
                                setOffset(0);
                                setMember('');
                            }}
                        >
                            <option value="">全部学校</option>
                            {schools.data?.schools.map((school) => (
                                <option
                                    key={school ?? 'missing'}
                                    value={school === null ? 'missing' : 'school:' + school}
                                >
                                    {school ?? '未填写学校'}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                {(schools.error || roster.error) && <p role="alert">{schools.error || roster.error}</p>}
                <label>
                    训练营成员
                    <select
                        aria-label="训练营成员"
                        className="seat-people"
                        size={6}
                        value={memberId}
                        disabled={busy}
                        onChange={(event) => setMember(event.target.value)}
                    >
                        {roster.data?.items.map((item) => (
                            <option key={item.account_id} value={item.account_id}>
                                {[
                                    item.name,
                                    item.username,
                                    item.school ?? '未填写学校',
                                    seatAddress(item.seat_assignment),
                                ].join(' · ')}
                            </option>
                        ))}
                    </select>
                </label>
                <div className="seat-actions">
                    <button
                        disabled={busy || offset === 0}
                        onClick={() => {
                            setOffset(offset - 20);
                            setMember('');
                        }}
                    >
                        上一页
                    </button>
                    <button
                        disabled={busy || roster.data?.next_offset == null}
                        onClick={() => {
                            setOffset(roster.data?.next_offset ?? offset);
                            setMember('');
                        }}
                    >
                        下一页
                    </button>
                </div>
                <p role="status" className="seat-plan">
                    {roster.data?.items.length === 0
                        ? '没有匹配的训练营成员'
                        : !roster.data && !roster.error
                          ? '正在读取训练营成员…'
                          : (plan.error ?? plan.text)}
                </p>
            </div>
        </Modal>
    );
}
