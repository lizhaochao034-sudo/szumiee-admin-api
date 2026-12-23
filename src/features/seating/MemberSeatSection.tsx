// 成员档案中的参营座位、地图定位与二次核对分配。
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from 'antd';
import { Link } from 'react-router';
import { useAdminSession } from '../auth/session';
import { buildPlan, saveAssignment, seatAddress, useSeatRead } from './seatingApi';
import type { CampYears, Layout, Person, Room, Seat } from './seatingApi';
import './seating.css';

type Props = {
    editing: boolean;
    memberId: string;
    name?: string;
    username?: string;
    onViewSeat?: () => void;
    actionTarget?: HTMLElement | null;
};

// @param props 成员账号 ID、显示信息和可选地图跳转回调。
// @returns 当前选择年度的座位字段及分配入口。
export function MemberSeatSection(props: Props) {
    return <MemberSeats key={props['memberId']} {...props} />;
}

function MemberSeats({ editing, memberId, name, username, onViewSeat, actionTarget }: Props) {
    const [preferred, setPreferred] = useState(0);
    const [version, refresh] = useState(0);
    const [isOpen, setOpen] = useState(false);
    const [notice, setNotice] = useState('');
    const account = encodeURIComponent(memberId);
    const [campAttempt, retryCamps] = useState(0);
    const camps = useSeatRead<CampYears>('/members/' + account + '/camps', campAttempt);
    const years = camps.data?.years ?? [];
    const year = years.includes(preferred) ? preferred : years[0];
    const path = year ? '/camps/' + year + '/members/' + account + '/seat' : '';
    const read = useSeatRead<{ seat_assignment: Seat | null }>(path, version);
    const seat = read.data?.seat_assignment;
    const isWritable = useAdminSession().identity.write_capabilities?.['business_admin'] === true;
    const error = camps.error || read.error;
    let placeholder = '读取中…';

    if (error) placeholder = '暂不可用';
    else if (camps.data && !year) placeholder = '暂无参营年度';
    else if (read.data) placeholder = '未分配';
    const location =
        seat &&
        '/people/seating?' +
            new URLSearchParams({
                camp_year: String(year),
                classroom_id: seat.classroom_id,
                seat_id: seat.seat_id,
            });
    const member: Person = { account_id: memberId, name: name || memberId, username: username || '', school: null };

    return (
        <section className="seat-module seat-member" aria-label="训练营座位">
            <dl className="member-profile-fields member-seat-grid">
                <div>
                    <dt>座位所属年度</dt>
                    <dd>
                        {years.length > 1 ? (
                            <select
                                aria-label="座位所属年度"
                                value={year}
                                onChange={(event) => {
                                    setPreferred(Number(event.target.value));
                                    setNotice('');
                                }}
                            >
                                {years.map((option) => (
                                    <option key={option} value={option}>
                                        {option} 年卓工训练营
                                    </option>
                                ))}
                            </select>
                        ) : year ? (
                            year + ' 年卓工训练营'
                        ) : (
                            placeholder
                        )}
                    </dd>
                </div>
                <div>
                    <dt>教室</dt>
                    <dd>{seat?.classroom_name ?? placeholder}</dd>
                </div>
                <div>
                    <dt>座位号</dt>
                    <dd>{seat?.seat_no ?? placeholder}</dd>
                </div>
            </dl>
            {error && (
                <div className="seat-actions">
                    <p role="alert">座位信息读取失败：{error}</p>
                    <button
                        type="button"
                        onClick={() => {
                            if (camps.error) retryCamps((value) => value + 1);
                            else refresh((value) => value + 1);
                        }}
                    >
                        重试座位读取
                    </button>
                </div>
            )}
            {notice && <p role="status">{notice}</p>}
            <div className="seat-actions">
                {!editing && location && (
                    <Link to={location} onClick={onViewSeat}>
                        查看座位
                    </Link>
                )}
            </div>
            {!editing &&
                isWritable &&
                year &&
                read.data &&
                actionTarget &&
                createPortal(
                    <button type="button" className="member-profile-seat-button" onClick={() => setOpen(true)}>
                        分配座位
                    </button>,
                    actionTarget,
                )}
            {isOpen && (
                <MemberSeatDialog
                    year={year}
                    path={path}
                    current={seat ?? null}
                    member={member}
                    close={() => setOpen(false)}
                    saved={() => {
                        setOpen(false);
                        refresh((value) => value + 1);
                        setNotice('座位分配已更新');
                    }}
                />
            )}
        </section>
    );
}

function MemberSeatDialog({
    year,
    path,
    current,
    member,
    close,
    saved,
}: {
    year: number;
    path: string;
    current: Seat | null;
    member: Person;
    close: () => void;
    saved: () => void;
}) {
    const [roomId, setRoom] = useState(current?.classroom_id ?? '');
    const [seatId, setSeat] = useState('');
    const [isReview, setReview] = useState(false);
    const [isSaving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const hasSeatAccess = useAdminSession().identity.write_capabilities?.['seating_write'] === true;
    const [version, refresh] = useState(0);
    const rooms = useSeatRead<{ items: Room[] }>('/classrooms', 0);
    const options = rooms.data?.items.filter((room) => room.has_layout) ?? [];
    const room = options.find((item) => item.classroom_id === roomId) ?? options[0];
    const layout = useSeatRead<Layout>(
        room ? '/classrooms/' + encodeURIComponent(room.classroom_id) + '/layout?camp_year=' + year : '',
        version,
    );
    const latest = useSeatRead<{ seat_assignment: Seat | null }>(version ? path : '', version);
    const source = version ? latest.data?.seat_assignment : current;
    const seats = layout.data?.cells.filter((cell) => cell.is_active) ?? [];
    const target = seats.find((cell) => cell.cell_id === seatId);
    const plan =
        target && room && source !== undefined
            ? buildPlan({ ...member, seat_assignment: source }, target, room.name, room.classroom_id)
            : { error: '请选择可用座位' };

    async function confirm() {
        if (!target || plan.error || source === undefined) return;
        if (!hasSeatAccess) {
            setError('当前仅可查看座位，未开放导入、布局调整和排座。');
            setReview(false);
            return;
        }

        setSaving(true);
        try {
            await saveAssignment(path, target, source);
            saved();
        } catch (reason) {
            setError(String(reason));
            setReview(false);
            refresh((value) => value + 1);
        } finally {
            setSaving(false);
        }
    }

    return (
        <Modal
            open
            centered
            title={isReview ? '核对座位分配' : '为成员分配座位'}
            mask={{ closable: false }}
            onCancel={isSaving ? undefined : close}
            closable={!isSaving}
            keyboard={!isSaving}
            footer={
                <div className="seat-module seat-actions">
                    <button disabled={isSaving} onClick={close}>
                        取消
                    </button>
                    <button
                        className="seat-primary admin-primary-gradient"
                        disabled={Boolean(plan.error) || isSaving}
                        onClick={() => (isReview ? void confirm() : (setError(''), setReview(true)))}
                    >
                        {isReview ? '确认分配' : '核对分配'}
                    </button>
                </div>
            }
        >
            <div className="seat-module">
                <p>
                    {member.name}
                    {member.username && ' · ' + member.username}
                </p>
                {!isReview && (
                    <div className="seat-fields">
                        <label>
                            教室
                            <select
                                aria-label="教室"
                                value={room?.classroom_id ?? ''}
                                onChange={(event) => {
                                    setRoom(event.target.value);
                                    setSeat('');
                                }}
                            >
                                {!options.length && <option value="">暂无座位图</option>}
                                {options.map((item) => (
                                    <option key={item.classroom_id} value={item.classroom_id}>
                                        {item.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            座位
                            <select aria-label="座位" value={seatId} onChange={(event) => setSeat(event.target.value)}>
                                <option value="">请选择座位</option>
                                {seats.map((item) => (
                                    <option key={item.cell_id} value={item.cell_id}>
                                        {item.seat_no} · {item.assignment?.name || '未分配'}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                )}
                {(error || layout.error || rooms.error || latest.error) && (
                    <p role="alert">{error || layout.error || rooms.error || latest.error}</p>
                )}
                <p role="status">{plan.error ?? plan.text}</p>
                {!isReview && source && <p>当前座位：{seatAddress(source)}</p>}
            </div>
        </Modal>
    );
}
