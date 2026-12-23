// 发送站内通知并核对接收人和历史回执。
import { ColumnFilter, FilterChips } from '../../shared/RosterControls';
import { ArrowLeftOutlined, EyeOutlined, FileTextOutlined, MailOutlined } from '@ant-design/icons';
import { Modal, Select, Button } from 'antd';
import { Pagination } from '../../shared/Pagination';
import { useAdminSession } from '../auth/session';
import { useEffect, useRef, useState } from 'react';
import { readData, requestResource, useListing } from './transport';
import { RecipientPicker, type Member, type Selection } from './RecipientPicker';
import './engagement.css';

interface Preview {
    recipients: { account_id: string; name: string }[];
    recipient_count: number;
    unreachable_account_ids: string[];
}
interface Notice {
    id: string;
    title: string;
    content: string;
    sender_id: string;
    sent_at: number;
    sender_name?: string | null;
    recipient_count: number;
    read_count: number;
    status: string;
}
interface Receipt {
    account_id: string;
    name: string;
    is_read: boolean;
    is_deleted: boolean;
}

function RecipientReceipts({ id }: { id: string }) {
    const [offset, setOffset] = useState(0);
    const [revision, setRevision] = useState(0);
    const result = useListing<Receipt>(
        'notifications/' + encodeURIComponent(id) + '/recipients?limit=20&offset=' + offset,
        revision,
    );
    return (
        <section aria-label="实际收件回执">
            <h4>实际收件回执</h4>
            {!result ? (
                <p>正在读取收件回执…</p>
            ) : result.error ? (
                <p role="alert">
                    {result.error} <button onClick={() => setRevision((value) => value + 1)}>重试</button>
                </p>
            ) : result.page?.items.length ? (
                <ul>
                    {result.page.items.map((row) => (
                        <li key={row['account_id']}>
                            {row['name'] === row['account_id']
                                ? row['account_id']
                                : row['name'] + '（' + row['account_id'] + '）'}
                            {' · '}
                            {row['is_read'] ? '已读' : '未读'}
                            {row['is_deleted'] && ' · 已删除'}
                        </li>
                    ))}
                </ul>
            ) : (
                <p>暂无收件回执</p>
            )}
            <button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>
                上一页收件人
            </button>{' '}
            <button
                disabled={result?.page?.next_offset == null}
                onClick={() => setOffset(result?.page?.next_offset ?? 0)}
            >
                下一页收件人
            </button>
        </section>
    );
}

const HISTORY_PAGE_SIZE = 20;

const statuses: Record<string, string> = { sent: '已发送', partially_sent: '部分发送', no_recipients: '无接收人' };

// 发送当刻可能有人已不可达，按实际回执核对，不能用预览人数推断结果。
async function readSendReceipt(response: Response) {
    if (response.status !== 201) return;
    const result = await response.json();
    const row = result?.['notification'];
    const missing: unknown = result?.['unreachable_account_ids'];

    if (!Array.isArray(missing) || !missing.every((id) => typeof id === 'string' && id.trim())) return;
    if (typeof row?.['id'] !== 'string' || !row['id'].trim()) return;
    const count = row['recipient_count'];
    const status = missing.length ? 'partially_sent' : 'sent';

    if (!Number.isSafeInteger(count) || count < 1) return;
    if (row['status'] !== status || row['unreachable_count'] !== missing.length) return;
    const suffix = missing.length ? '不可达：' + missing.join('、') : '';

    return statuses[status] + ' · 站内收件 ' + count + ' 人。' + suffix;
}

// @returns 编辑通知、预览收件人及查阅历史的页面。
export function NotificationsPage() {
    const { identity } = useAdminSession();
    const canSend = identity.write_capabilities?.['notification_write'] === true;
    const [tab, setTab] = useState('发送通知');
    const [isWeekly, setWeekly] = useState(false);
    const [historyDetail, showHistory] = useState<Notice>();
    const [messagePreview, showMessagePreview] = useState(false);
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [members, setMembers] = useState<Member[]>([]);
    const [picking, setPicking] = useState(false);
    const [isVerified, setVerified] = useState(false);
    const [selection, saveSelection] = useState<Selection>();

    const [kind, setKind] = useState('notification');
    const [deadline, setDeadline] = useState('');
    const [preview, setPreview] = useState<Preview>();
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [revision, setRevision] = useState(0);
    const [offset, setOffset] = useState(0);
    const [filter, setFilter] = useState('');
    const requestKey = useRef('');
    const pendingPreview = useRef<AbortController | null>(null);
    const history = useListing<Notice>(
        tab === '通知历史' && !isWeekly
            ? 'notifications?offset=' + offset + '&limit=' + HISTORY_PAGE_SIZE + filter
            : null,
        revision,
    );
    const historyItems = history?.page?.items ?? [];
    const nextOffset = history?.page?.next_offset;
    const historyPage = Math.floor(offset / HISTORY_PAGE_SIZE) + 1;
    const audience = {
        account_ids: members.map((row) => row['account_id']),
        roles: [],
        department: null,
    };

    // 预览虽用 POST 但只读。已确认的发送不随页面卸载一起取消。
    useEffect(() => () => pendingPreview.current?.abort(), []);

    function resetPreview() {
        requestKey.current = '';
        setVerified(false);
        setPreview(undefined);
        setMessage('');
    }

    async function previewRecipients() {
        if (!canSend) return setMessage('当前会话未开放通知发送');
        if (busy || pendingPreview.current) return;
        const controller = new AbortController();
        const { signal } = controller;

        pendingPreview.current = controller;
        setBusy(true);
        setMessage('');
        setVerified(false);
        try {
            const result = await readData<Preview>('notifications/recipients/preview', 'POST', audience, signal);

            signal.throwIfAborted();
            setPreview(result);
            setVerified(true);
            if (!requestKey.current) requestKey.current = crypto.randomUUID();
        } catch (error) {
            if (!signal.aborted) setMessage(String(error));
        } finally {
            pendingPreview.current = null;
            if (!signal.aborted) setBusy(false);
        }
    }

    function readLatestHistory() {
        setOffset(0);
        setFilter('');
        setRevision((value) => value + 1);
        setTab('通知历史');
    }

    async function sendNotice() {
        if (!canSend) return setMessage('当前会话未开放通知发送');
        if (!isVerified || !preview?.recipient_count || busy || !title.trim() || !content.trim()) return;
        setBusy(true);
        try {
            const response = await requestResource('notifications', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title,
                    content,
                    kind,
                    audience,
                    idempotency_key: requestKey.current,
                    deadline_at: kind === 'ta_task' ? new Date(deadline).getTime() : null,
                }),
            });
            const receipt = await readSendReceipt(response);

            if (receipt) {
                resetPreview();
                setTitle('');
                setContent('');
                setMessage(receipt);
                readLatestHistory();
                return;
            }
        } catch (error) {
            if (error instanceof Error && 'status' in error && [401, 403, 409, 422].includes(Number(error.status))) {
                setMessage(error.message);
                return;
            }
        } finally {
            setBusy(false);
        }

        // 历史没有幂等键，不能按标题认定成功。保留草稿与原键，等待人工核对。
        setMessage('结果不明时先核对通知历史，再用同一草稿重试。');
        readLatestHistory();
    }

    const noticeCard = (
        <article className="eng-notice-message" aria-label="学员端消息卡">
            <header>
                <span>
                    <MailOutlined aria-hidden="true" /> 我的消息
                </span>
                <span>通知</span>
            </header>
            <div>
                <span className="eng-notice-category">
                    {kind === 'ta_task' ? '助教任务' : kind === 'ta_message' ? '助教消息' : '协会通知'}
                </span>
                <h3>{title || '通知标题'}</h3>
                <small>{identity['name'] || identity['id']} · 通知预览</small>
                <p>{content || '通知内容将在这里展示。'}</p>
            </div>
        </article>
    );
    const hasAudience = members.length > 0;

    return (
        <main className="eng-page">
            {isWeekly ? (
                <header className="eng-bar eng-weekly-header">
                    <div>
                        <small>WEEKLY DIGEST</small>
                        <h1>周报样例</h1>
                    </div>
                    <button data-admin-back="" onClick={() => setWeekly(false)}>
                        <ArrowLeftOutlined aria-hidden="true" /> 返回通知
                    </button>
                </header>
            ) : (
                <header className="eng-bar eng-notice-heading">
                    <div>
                        <small>NOTIFICATIONS</small>
                        <h1>消息通知</h1>
                    </div>
                    <button disabled={busy} onClick={() => setWeekly(true)}>
                        周报样例
                    </button>
                </header>
            )}
            <fieldset disabled={busy} className={isWeekly ? undefined : 'eng-notice-panel'}>
                {!isWeekly && (
                    <nav className="eng-notice-tabs" aria-label="消息通知视图">
                        {['发送通知', '通知历史'].map((item) => (
                            <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>
                                {item}
                            </button>
                        ))}
                    </nav>
                )}
                {!isWeekly && tab === '发送通知' && (
                    <section className="eng-split eng-notice-compose" aria-label="编辑通知">
                        <div onChange={resetPreview}>
                            <label>
                                消息类型
                                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                                    <option value="notification">协会通知</option>
                                    <option value="ta_message">助教消息</option>
                                    <option value="ta_task">助教任务</option>
                                </select>
                            </label>
                            {kind === 'ta_task' && (
                                <label>
                                    截止时间
                                    <input
                                        type="datetime-local"
                                        value={deadline}
                                        onChange={(e) => setDeadline(e.target.value)}
                                    />
                                </label>
                            )}
                            <label>
                                <span>
                                    通知标题{' '}
                                    <span className="eng-notice-required" aria-hidden="true">
                                        *
                                    </span>
                                </span>
                                <input
                                    required
                                    maxLength={60}
                                    value={title}
                                    onChange={(e) => setTitle(e.target.value)}
                                />
                            </label>
                            <label>
                                <span>
                                    通知正文{' '}
                                    <span className="eng-notice-required" aria-hidden="true">
                                        *
                                    </span>
                                </span>
                                <textarea
                                    required
                                    rows={7}
                                    maxLength={10000}
                                    value={content}
                                    onChange={(e) => setContent(e.target.value)}
                                />
                            </label>
                            <div>接收对象</div>
                            <div className="eng-notice-audience">
                                <span>
                                    {members.length ? members.map((row) => row['name']).join('、') : '尚未选择成员'}
                                </span>
                                <button onClick={() => setPicking(true)}>选择对象</button>
                            </div>
                            <div className="eng-notice-actions">
                                <button onClick={() => showMessagePreview(true)}>预览通知</button>
                                <button
                                    className="eng-primary"
                                    onClick={previewRecipients}
                                    disabled={!hasAudience}
                                    aria-disabled={!canSend || undefined}
                                >
                                    发送通知
                                </button>
                            </div>

                            {preview && (
                                <section aria-label="确认接收人">
                                    <h3>确认接收人 · {preview['recipient_count']} 人</h3>
                                    <p>
                                        {preview['recipients']
                                            .map((row) => row['name'] + '（' + row['account_id'] + '）')
                                            .join('、')}
                                    </p>
                                    {!!preview['unreachable_account_ids'].length && (
                                        <p>不可达：{preview['unreachable_account_ids'].join('、')}</p>
                                    )}
                                    <button onClick={resetPreview}>取消确认</button>{' '}
                                    <button
                                        className="eng-primary"
                                        aria-disabled={!canSend || undefined}
                                        onClick={sendNotice}
                                        disabled={
                                            !isVerified ||
                                            !title.trim() ||
                                            !content.trim() ||
                                            !preview['recipient_count'] ||
                                            !!preview['unreachable_account_ids'].length ||
                                            (kind === 'ta_task' && !deadline)
                                        }
                                    >
                                        确认发送
                                    </button>
                                </section>
                            )}
                        </div>
                        <aside className="eng-notice-preview" aria-label="学员端消息展示示意">
                            <small>学员端 · 消息展示示意</small>
                            {noticeCard}
                        </aside>
                    </section>
                )}
                {!isWeekly && tab === '通知历史' && (
                    <section className="eng-notice-history-panel roster-panel" aria-label="通知历史">
                        <div className="roster-toolbar">
                            <span role="status">{history?.page && '本页显示 ' + historyItems.length + ' 条记录'}</span>
                            <div className="roster-summary">
                                <Button
                                    disabled={!filter}
                                    onClick={() => {
                                        setOffset(0);
                                        setFilter('');
                                    }}
                                >
                                    清空筛选
                                </Button>
                                <Button onClick={() => setRevision((value) => value + 1)}>刷新记录</Button>
                            </div>
                        </div>
                        <FilterChips
                            items={[
                                [
                                    '发送状态',
                                    statuses[filter.slice(8)],
                                    () => {
                                        setFilter('');
                                        setOffset(0);
                                    },
                                ],
                            ]}
                        />
                        <div className="eng-notice-history-table-wrap">
                            <table className="eng-notice-history roster-table">
                                <thead>
                                    <tr>
                                        {['通知标题', '接收对象', '发送人', '发送时间', '状态', '操作'].map((label) => (
                                            <th key={label} scope="col">
                                                {label === '状态' ? (
                                                    <ColumnFilter label="状态" active={!!filter}>
                                                        <Select
                                                            aria-label="发送状态"
                                                            style={{ width: 190 }}
                                                            placeholder="全部"
                                                            allowClear
                                                            value={filter || undefined}
                                                            onChange={(value) => {
                                                                setOffset(0);
                                                                setFilter(value || '');
                                                            }}
                                                            options={Object.entries(statuses).map(([key, label]) => ({
                                                                value: '&status=' + key,
                                                                label,
                                                            }))}
                                                        />
                                                    </ColumnFilter>
                                                ) : (
                                                    label
                                                )}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {!history && (
                                        <tr>
                                            <td colSpan={6}>正在读取…</td>
                                        </tr>
                                    )}
                                    {history?.error && (
                                        <tr>
                                            <td colSpan={6}>
                                                <span role="alert">{history.error}</span>
                                            </td>
                                        </tr>
                                    )}
                                    {history?.page && historyItems.length === 0 && (
                                        <tr>
                                            <td colSpan={6}>暂无记录</td>
                                        </tr>
                                    )}
                                    {historyItems.map((row) => (
                                        <tr key={row['id']}>
                                            <td>
                                                <strong>{row['title']}</strong>
                                            </td>
                                            <td>实发 {row['recipient_count']} 人</td>
                                            <td>{row['sender_name'] || row['sender_id']}</td>
                                            <td>{new Date(row['sent_at']).toLocaleString()}</td>
                                            <td>
                                                <span className="eng-notice-state" data-state={row['status']}>
                                                    {statuses[row['status']] || row['status']}
                                                </span>
                                            </td>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="eng-notice-detail"
                                                    onClick={() => showHistory(row)}
                                                >
                                                    查看详情
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <footer className="eng-notice-history-footer">
                            <Pagination
                                page={historyPage}
                                label="通知历史分页"
                                disabled={!history}
                                hasNext={nextOffset != null}
                                onChange={(page) =>
                                    setOffset(
                                        page > historyPage && nextOffset != null
                                            ? nextOffset
                                            : (page - 1) * HISTORY_PAGE_SIZE,
                                    )
                                }
                            />
                        </footer>
                    </section>
                )}
                {isWeekly && (
                    <article className="eng-panel eng-weekly" aria-label="协会学习周报样例">
                        <p className="eng-weekly-note">
                            <FileTextOutlined aria-hidden="true" />
                            演示数据 · 统计周期、内容及生成方式待确认。
                        </p>
                        <small>WEEKLY LEARNING DIGEST</small>
                        <h2>让每一步成长都有迹可循</h2>
                        <p>卓工协会 · 学习周报样例</p>
                        <dl className="eng-weekly-stats">
                            {[
                                ['课程完成人数', 31],
                                ['新增工程师认定', 6],
                                ['参与学习人数', 86],
                            ].map(([label, count]) => (
                                <div key={label}>
                                    <dt>{label}</dt>
                                    <dd>
                                        <strong>{count}</strong> 人
                                    </dd>
                                </div>
                            ))}
                        </dl>
                        <h3>本周学习动态</h3>
                        <p>
                            初阶学员持续推进 C 语言与单片机课程，中阶学员开展三参模块和算法实践。
                            助教已提交部分学员的课程审核结果，等待管理员最终确认。
                        </p>
                        <footer>
                            <button className="eng-primary" onClick={() => showMessagePreview(true)}>
                                <EyeOutlined aria-hidden="true" /> 查看消息展示
                            </button>
                        </footer>
                    </article>
                )}
            </fieldset>
            <Modal
                open={messagePreview}
                title={isWeekly ? '周报消息样例' : '消息展示'}
                footer={null}
                onCancel={() => showMessagePreview(false)}
            >
                {isWeekly ? (
                    <article className="eng-notice-message">
                        <header>
                            <span>
                                <MailOutlined aria-hidden="true" /> 我的消息 · 协会周报
                            </span>
                        </header>
                        <div>
                            <h3>本周学习进展</h3>
                            <p>31 位学员完成 51 单片机课程，6 位学员获得新的工程师认定。查看汇总，了解本周学习动态。</p>
                            <span className="eng-notice-category">仅作样例 · 内容待确认</span>
                        </div>
                    </article>
                ) : (
                    noticeCard
                )}
            </Modal>
            <Modal open={!!historyDetail} title="通知详情" footer={null} onCancel={() => showHistory(undefined)}>
                {historyDetail && (
                    <article>
                        <h3>{historyDetail['title']}</h3>
                        <p style={{ whiteSpace: 'pre-wrap' }}>{historyDetail['content']}</p>
                        <p>
                            发送人 {historyDetail['sender_name'] || historyDetail['sender_id']} ·{' '}
                            {new Date(historyDetail['sent_at']).toLocaleString()}
                        </p>
                        <p>
                            收件 {historyDetail['recipient_count']} 人 · 已读 {historyDetail['read_count']} 人
                        </p>
                        <RecipientReceipts key={historyDetail['id']} id={historyDetail['id']} />
                    </article>
                )}
            </Modal>
            {picking && (
                <RecipientPicker
                    selected={selection}
                    onCancel={() => setPicking(false)}
                    onConfirm={(rows, saved) => {
                        saveSelection(saved);
                        setMembers(rows);
                        setPicking(false);
                        resetPreview();
                    }}
                />
            )}
            <p role="status" className="eng-status">
                {busy ? '处理中…' : message}
            </p>
        </main>
    );
}
