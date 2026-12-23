// 选择要插入当前座位卡槽的模拟卡片。
import { useState } from 'react';
import { Modal } from 'antd';
import { useSeatRead, type Cell, type Member, type Room } from './seatingApi';

// @param props 当前座位及修改本地模拟状态的回调。
// @returns 插卡场景及其他年度成员卡片的选择弹窗。
export function SlotDialog({
    room,
    year,
    cell,
    close,
    insert,
}: {
    room: Room;
    year: number;
    cell: Cell;
    close: () => void;
    insert: (accountId: string) => void;
}) {
    const [kind, setKind] = useState(cell.assignment ? 'assigned' : 'unknown');
    const [query, setQuery] = useState('');
    const [other, setOther] = useState('');
    const members = useSeatRead<{ items: Member[] }>(
        kind === 'other' ? '/camps/' + year + '/members?q=' + encodeURIComponent(query.trim()) : '',
        0,
    );
    const candidates = members.data?.items.filter((item) => item.account_id !== cell.assignment?.account_id) ?? [];
    const selected =
        kind === 'unknown'
            ? ''
            : kind === 'assigned'
              ? cell.assignment?.account_id
              : candidates.find((item) => item.account_id === other)?.account_id;

    return (
        <Modal
            open
            centered
            title="模拟插卡"
            onCancel={close}
            mask={{ closable: false }}
            footer={
                <div className="seat-module seat-actions">
                    <button onClick={close}>取消</button>
                    <button
                        className="seat-primary"
                        disabled={selected === undefined}
                        onClick={() => {
                            if (selected !== undefined) insert(selected);
                        }}
                    >
                        确认插卡
                    </button>
                </div>
            }
        >
            <div className="seat-module">
                <p>
                    {room.name} / {cell.seat_no}
                </p>
                <fieldset className="seat-fields">
                    <label>
                        卡片
                        <select aria-label="卡片" value={kind} onChange={(event) => setKind(event.target.value)}>
                            {cell.assignment && <option value="assigned">分配成员卡 · {cell.assignment.name}</option>}
                            <option value="other">其他成员卡</option>
                            <option value="unknown">未知卡</option>
                        </select>
                    </label>
                    {kind === 'other' && (
                        <>
                            <label>
                                搜索成员
                                <input
                                    value={query}
                                    onChange={(event) => {
                                        setQuery(event.target.value);
                                        setOther('');
                                    }}
                                />
                            </label>
                            <label>
                                成员
                                <select
                                    aria-label="成员"
                                    value={other}
                                    onChange={(event) => setOther(event.target.value)}
                                >
                                    <option value="">请选择</option>
                                    {candidates.map((item) => (
                                        <option key={item.account_id} value={item.account_id}>
                                            {item.name} · {item.username}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </>
                    )}
                </fieldset>
                {members.error && <p role="alert">{members.error}</p>}
            </div>
        </Modal>
    );
}
