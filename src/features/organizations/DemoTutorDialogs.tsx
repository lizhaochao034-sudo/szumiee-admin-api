// 提供隔离样例的批量任命和逐项分配弹窗。
import { useState } from 'react';
import { Alert, Button, Input, Modal, Space } from 'antd';

import { requestDemo } from './demoTutorApi';
import type { Assignment, Member, Options, Term } from './demoTutorApi';

type Outcome = { member_id: string; status: 'appointed' | 'already_active' | 'ineligible' };
type DialogActions = { close: () => void; refresh: () => Promise<boolean> };

// @param props 可任命成员、关闭及保存后回读操作。
// @returns 可跨搜索勾选并显示逐项回执的弹窗。
export function DemoAppointment({ members, close, refresh }: DialogActions & { members: Member[] }) {
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState<string[]>([]);
    const [results, setResults] = useState<Outcome[]>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const term = query.trim().toLowerCase();
    const visible = members.filter((member) => (member['name'] + ' ' + member['account']).toLowerCase().includes(term));

    async function submit() {
        setBusy(true);
        setError('');
        try {
            const result = await requestDemo<{ items: Outcome[] }>('appointments', 'POST', { member_ids: selected });
            setResults(result['items']);
            setSelected(
                result['items'].filter((item) => item['status'] === 'ineligible').map((item) => item['member_id']),
            );
            await refresh();
        } catch (error) {
            setError(String(error instanceof Error ? error.message : error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            width={720}
            className="tutor-assignment-dialog"
            title="任命助教"
            onCancel={close}
            closable={!busy}
            maskClosable={!busy}
            keyboard={!busy}
            footer={
                <Space>
                    <Button disabled={busy} onClick={close}>
                        {results ? '完成' : '取消'}
                    </Button>
                    <Button type="primary" disabled={!selected.length} loading={busy} onClick={() => void submit()}>
                        {results ? '重试所选' : '确认任命'}
                    </Button>
                </Space>
            }
        >
            <p className="tutor-assignment-note">任命后，可在新增分配中安排协会课程与训练营教室。</p>
            <Input.Search
                aria-label="搜索姓名或账号"
                placeholder="搜索姓名或账号"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
            />
            <div className="demo-tutor-candidates" aria-label="候选学员">
                {visible.map((member) => (
                    <label key={member['id']}>
                        <input
                            type="checkbox"
                            checked={selected.includes(member['id'])}
                            disabled={busy}
                            onChange={(event) =>
                                setSelected((previous) =>
                                    event.target.checked
                                        ? [...previous, member['id']]
                                        : previous.filter((id) => id !== member['id']),
                                )
                            }
                        />
                        <span className="demo-tutor-avatar">{member['name'].slice(-2)}</span>
                        <span>
                            <strong>{member['name']}</strong>
                            <small>{member['account']}</small>
                        </span>
                        <small>{member['department'] || '未加入部门'}</small>
                    </label>
                ))}
                {!visible.length && <p>没有匹配学员</p>}
            </div>
            <p className="tutor-assignment-note">已勾选 {selected.length} 人</p>
            {results && (
                <ul aria-label="任命回执">
                    {results.map((result) => (
                        <li key={result['member_id']}>
                            {members.find((member) => member['id'] === result['member_id'])?.['name'] ??
                                result['member_id']}
                            ：
                            {
                                {
                                    appointed: '已任命',
                                    already_active: '已是助教',
                                    ineligible: '学员不存在或不符合任命资格',
                                }[result['status']]
                            }
                        </li>
                    ))}
                </ul>
            )}
            {error && <Alert type="error" title={error} />}
        </Modal>
    );
}

// @param props 分配选项、在任人员、待调整项及保存后回读操作。
// @returns 新增或调整唯一组合分配的弹窗。
export function DemoAssignment({
    options,
    active,
    assignment,
    close,
    refresh,
}: DialogActions & {
    options: Options;
    active: Term[];
    assignment?: Assignment;
}) {
    const [kind, setKind] = useState<Assignment['kind']>(assignment?.['kind'] ?? 'association');
    const [period, setPeriod] = useState(assignment?.['period'] ?? '');
    const [target, setTarget] = useState(assignment?.['target'] ?? '');
    const [owner, setOwner] = useState(assignment ? String(assignment['owner_id']) : '');
    const [busy, setBusy] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState('');
    const isCamp = kind === 'camp';
    const periods = isCamp ? Object.keys(options['rooms']) : options['grades'];
    const targets = isCamp ? (options['rooms'][period] ?? {}) : options['courses'];
    const eligible = active.filter((row) => (isCamp ? String(row['camp_year']) === period : row['department']));

    async function submit() {
        setBusy(true);
        setError('');
        try {
            if (!saved) {
                await requestDemo(
                    assignment ? 'assignments/' + assignment['id'] : 'assignments',
                    assignment ? 'PUT' : 'POST',
                    {
                        kind,
                        period,
                        target,
                        owner_id: Number(owner),
                        expected_revision: assignment?.['revision'],
                    },
                );
                setSaved(true);
            }
            if (await refresh()) close();
        } catch (error) {
            setError(String(error instanceof Error ? error.message : error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            width={720}
            className="tutor-assignment-dialog"
            title={assignment ? '调整助教分配' : '新增助教分配'}
            onCancel={close}
            closable={!busy}
            maskClosable={!busy}
            keyboard={!busy}
            footer={
                <Space>
                    <Button disabled={busy} onClick={close}>
                        取消
                    </Button>
                    <Button
                        type="primary"
                        loading={busy}
                        disabled={!period || !target || !owner}
                        onClick={() => void submit()}
                    >
                        {saved ? '重试回读' : '保存并核对'}
                    </Button>
                </Space>
            }
        >
            <p className="tutor-assignment-note">协会按负责年级与正式课程安排，训练营按营期年份与教室安排。</p>
            <fieldset className="tutor-assignment-grid demo-tutor-form" disabled={busy || saved}>
                <label>
                    分配类型
                    <select
                        value={kind}
                        onChange={(event) => {
                            setKind(event.target.value as Assignment['kind']);
                            setPeriod('');
                            setTarget('');
                            setOwner('');
                        }}
                    >
                        <option value="association">深大协会</option>
                        <option value="camp">卓工训练营</option>
                    </select>
                </label>
                <label>
                    {isCamp ? '营期年份' : '负责年级'}
                    <select
                        value={period}
                        onChange={(event) => {
                            setPeriod(event.target.value);
                            if (isCamp) {
                                setTarget('');
                                setOwner('');
                            }
                        }}
                    >
                        <option value="">请选择</option>
                        {periods.map((value) => (
                            <option key={value}>{value}</option>
                        ))}
                    </select>
                </label>
                <label>
                    {isCamp ? '训练营教室' : '正式已发布课程'}
                    <select value={target} onChange={(event) => setTarget(event.target.value)}>
                        <option value="">请选择</option>
                        {Object.entries(targets).map(([id, name]) => (
                            <option key={id} value={id}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    负责助教
                    <select value={owner} onChange={(event) => setOwner(event.target.value)}>
                        <option value="">请选择在任助教</option>
                        {eligible.map((row) => (
                            <option key={row['term_id']} value={row['term_id']}>
                                {row['name']} · {row['account']}
                            </option>
                        ))}
                    </select>
                </label>
            </fieldset>
            {error && <Alert type="error" title={error} />}
        </Modal>
    );
}
