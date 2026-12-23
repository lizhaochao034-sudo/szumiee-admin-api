// 提供真实成员的批量任命弹窗，类别在任命时登记，课程与教室延后到新增分配。
import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Select, Space } from 'antd';

import { OrganizationRejection, requestData, requestDirectoryItems } from './data';

type Candidate = { account_id: string; username: string; name: string; department: string | null };
type Outcome = { account_id: string; status: 'appointed' | 'unchanged' | 'failed' | 'unknown'; detail?: string };
type AppointmentReceipt = {
    account_id: string;
    assistant_id: string;
    assistant_type: 'association' | 'camp';
    camp_year?: number | null;
    result: 'appointed' | 'unchanged';
    started_at: string;
};
const outcomes: Record<Exclude<Outcome['status'], 'failed'>, string> = {
    appointed: '已任命',
    unchanged: '已是助教',
    unknown: '提交结果未知，请先核对助教名单',
};

// @param props 关闭、保存后回读及页面回执。
// @returns 可跨搜索勾选并逐人显示回执的任命弹窗。
export function TutorAppointmentDialog(props: {
    close: () => void;
    refresh: () => void;
    report: (message: string) => void;
}) {
    const [members, setMembers] = useState<Candidate[]>();
    const [appointed, setAppointed] = useState<Set<string>>(new Set());
    const [loadError, setLoadError] = useState('');
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState<string[]>([]);
    const [results, setResults] = useState<Outcome[]>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [kind, setKind] = useState<'association' | 'camp'>('association');
    const [year, setYear] = useState('');
    const [years, setYears] = useState<string[] | null>();
    const yearHint = years === undefined ? '正在读取…' : years === null ? '服务暂不可用' : '暂无参营期次';
    const locked = new Set(results?.filter((item) => item['status'] !== 'failed').map((item) => item['account_id']));
    const term = query.trim().toLowerCase();
    const visible = (members ?? []).filter(
        (member) =>
            (member['name'] + ' ' + member['username']).toLowerCase().includes(term) &&
            !appointed.has(member['account_id']),
    );

    useEffect(() => {
        const controller = new AbortController();

        void Promise.all([
            requestDirectoryItems<Candidate>('members', 'account_id', controller.signal),
            requestDirectoryItems<{ account_id: string }>('teaching-assistants', 'account_id', controller.signal),
        ])
            .then(([data, directory]) => {
                if (controller.signal.aborted) return;
                setMembers(data);
                setAppointed(new Set(directory.map((row) => row['account_id'])));
            })
            .catch((error) => {
                if (!controller.signal.aborted) setLoadError(String(error.message));
            });
        return () => controller.abort();
    }, []);

    useEffect(() => {
        const controller = new AbortController();

        void requestData<{ rooms: unknown }>('teaching-assistants/options', {
            signal: controller.signal,
        })
            .then((data) => {
                if (controller.signal.aborted) return;
                const rooms = data['rooms'];

                // 只有成功读取的年度映射才能判定期次为空。
                setYears(rooms && typeof rooms === 'object' && !Array.isArray(rooms) ? Object.keys(rooms) : null);
            })
            .catch(() => {
                if (!controller.signal.aborted) setYears(null);
            });
        return () => controller.abort();
    }, []);

    async function submit() {
        setBusy(true);
        setError('');
        const receipts: Outcome[] = [];
        for (const account_id of selected) {
            try {
                const payload =
                    kind === 'camp'
                        ? { account_id, assistant_type: kind, camp_year: Number(year) }
                        : { account_id, assistant_type: kind };
                const body = await requestData<AppointmentReceipt>('teaching-assistant-appointments', {
                    method: 'POST',
                    body: JSON.stringify(payload),
                });
                const isMatch =
                    body['account_id'] === account_id &&
                    body['assistant_type'] === kind &&
                    (body['camp_year'] ?? null) === (kind === 'camp' ? Number(year) : null) &&
                    typeof body['assistant_id'] === 'string' &&
                    body['assistant_id'].length > 0 &&
                    typeof body['started_at'] === 'string' &&
                    Number.isFinite(Date.parse(body['started_at'])) &&
                    (body['result'] === 'appointed' || body['result'] === 'unchanged');

                receipts.push({ account_id, status: isMatch ? body['result'] : 'unknown' });
            } catch (error) {
                if (error instanceof OrganizationRejection) {
                    receipts.push({ account_id, status: 'failed', detail: error.message });
                } else {
                    receipts.push({ account_id, status: 'unknown' });
                }
            }
        }
        const retained = results?.filter((item) => !selected.includes(item['account_id'])) ?? [];
        const combined = [...retained, ...receipts];

        setResults(combined);
        setSelected(receipts.filter((item) => item['status'] === 'failed').map((item) => item['account_id']));
        setBusy(false);
        props.refresh();
        props.report(
            combined
                .map((item) => {
                    const name =
                        (members ?? []).find((member) => member['account_id'] === item['account_id'])?.['name'] ??
                        item['account_id'];

                    return (
                        name +
                        '：' +
                        (item['status'] === 'failed' ? '任命失败 · ' + item['detail'] : outcomes[item['status']])
                    );
                })
                .join('；'),
        );
    }

    return (
        <Modal
            open
            width={900}
            className="tutor-assignment-dialog"
            title="任命助教"
            onCancel={props.close}
            closable={!busy}
            maskClosable={!busy}
            keyboard={!busy}
            footer={
                <Space>
                    <Button disabled={busy} onClick={props.close}>
                        {results ? '完成' : '取消'}
                    </Button>
                    <Button
                        type="primary"
                        disabled={!selected.length || (kind === 'camp' && !year)}
                        loading={busy}
                        onClick={() => void submit()}
                    >
                        {results ? '重试所选' : '确认任命'}
                    </Button>
                </Space>
            }
        >
            <p className="tutor-assignment-note">先选类别；协会课程与训练营教室仍在新增分配中安排。</p>
            <Input.Search
                aria-label="搜索姓名或账号"
                placeholder="搜索姓名或账号"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
            />
            <Space wrap className="tutor-assignment-kind">
                <Select
                    aria-label="任命类别"
                    value={kind}
                    onChange={(value: 'association' | 'camp') => setKind(value)}
                    options={[
                        { value: 'association', label: '协会助教' },
                        { value: 'camp', label: '训练营助教' },
                    ]}
                    style={{ width: 150 }}
                />
                {kind === 'camp' && (
                    <Select
                        aria-label="训练营期次"
                        placeholder="选择期次"
                        value={year || undefined}
                        onChange={(value: string) => setYear(value)}
                        options={(years ?? []).map((item) => ({ value: item, label: item + '年' }))}
                        style={{ width: 130 }}
                        notFoundContent={yearHint}
                    />
                )}
            </Space>
            <div className="demo-tutor-candidates" aria-label="候选学员">
                {visible.map((member) => (
                    <label key={member['account_id']}>
                        <input
                            type="checkbox"
                            checked={selected.includes(member['account_id'])}
                            disabled={busy || locked.has(member['account_id'])}
                            onChange={(event) =>
                                setSelected((previous) =>
                                    event.target.checked
                                        ? [...previous, member['account_id']]
                                        : previous.filter((id) => id !== member['account_id']),
                                )
                            }
                        />
                        <span className="demo-tutor-avatar">{Array.from(member['name']).slice(-2).join('')}</span>
                        <span>
                            <strong>{member['name']}</strong>
                            <small>{member['username']}</small>
                        </span>
                        <small>{member['department'] || '未加入部门'}</small>
                    </label>
                ))}
                {!members && !loadError && <p>正在读取成员名单…</p>}
                {members && !visible.length && <p>没有匹配学员</p>}
            </div>
            <p className="tutor-assignment-note">已勾选 {selected.length} 人</p>
            {results && (
                <ul aria-label="任命回执">
                    {results.map((receipt) => (
                        <li key={receipt['account_id']}>
                            {(members ?? []).find((member) => member['account_id'] === receipt['account_id'])?.[
                                'name'
                            ] ?? receipt['account_id']}
                            ：
                            {receipt['status'] === 'failed'
                                ? '任命失败 · ' + receipt['detail']
                                : outcomes[receipt['status']]}
                        </li>
                    ))}
                </ul>
            )}
            {loadError && <Alert type="error" title={loadError} />}
            {error && <Alert type="error" title={error} />}
        </Modal>
    );
}
