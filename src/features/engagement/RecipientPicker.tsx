import { Modal, Button, Checkbox, Input, Alert, Spin } from 'antd';
import { TeamOutlined } from '@ant-design/icons';
import { useState, useEffect } from 'react';
import { MemberChoices } from '../../shared/MemberChoices';
import { useDirectory, type DirectoryRow } from '../../shared/useDirectory';
import { requestResource } from './transport';

export interface Member {
    account_id: string;
    name: string;
    username: string;
}
const groups = ['全部学员', '部分学员', '全部助教', '部分助教', '退出协会成员', '指定个人'];
const pairs = [1, 0, 3, 2];
export type Selection = { enabled: number[]; byGroup: Record<number, string[]>; typed: string };
type Props = { selected?: Selection; onConfirm: (rows: Member[], saved: Selection) => void; onCancel: () => void };

function eligible(m: DirectoryRow, g: number) {
    if (g === 4) return m.association_status === 'withdrawn';
    if (g === 5) return true;
    return m.association_status !== 'withdrawn' && m.roles.includes(g < 2 ? 'student' : 'ta');
}

function resolve(rows: DirectoryRow[], draft: Selection) {
    const ids = new Set<string>();
    const errors: string[] = [];
    for (const g of draft.enabled) {
        const group = rows.filter((row) => eligible(row, g));
        const list = g === 0 || g === 2 ? group.map((m) => m.account_id) : (draft.byGroup[g] ?? []);
        if (!list.length && g !== 5) errors.push(groups[g] + '尚未选择可用人员');
        const valid = new Set(group.map((m) => m.account_id));
        for (const id of list) {
            if (!valid.has(id)) errors.push('成员身份有变化，请重新选择' + groups[g]);
            else ids.add(id);
        }
    }
    if (draft.enabled.includes(5)) {
        const terms = [
            ...new Set(
                draft.typed
                    .split(/[、,，;；\n]+/)
                    .map((t) => t.trim().toLowerCase())
                    .filter(Boolean),
            ),
        ];
        if (!terms.length && !draft.byGroup[5]?.length) errors.push('请填写姓名、账号或从成员名单选择');
        if (terms.length > 25 || terms.some((t) => Array.from(t).length > 120))
            errors.push('最多输入25个姓名或账号，每项不超过120字');
        else
            for (const term of terms) {
                const accounts = rows.filter((m) => m.username?.toLowerCase() === term);
                const matches = accounts.length ? accounts : rows.filter((m) => m.name?.toLowerCase() === term);
                if (matches.length !== 1)
                    errors.push(term + (matches.length ? '：姓名重复，请输入唯一登录账号' : '：未找到完全匹配的成员'));
                else ids.add(matches[0]!.account_id);
            }
    }
    if (ids.size > 500) errors.push('当前名单超过500人，请缩小范围后再确认。');
    return { members: rows.filter((m) => ids.has(m.account_id)), error: errors[0] };
}

export function RecipientPicker({ selected, onConfirm, onCancel }: Props) {
    const { rows, error } = useDirectory();
    const [draft, setDraft] = useState<Selection>(selected ?? { enabled: [], byGroup: {}, typed: '' });
    const [editing, edit] = useState<number>();
    const [temp, choose] = useState<string[]>([]);
    const [impact, setImpact] = useState<{ key: string; count?: number; error?: string }>();
    const { members, error: invalid } = resolve(rows ?? [], draft);
    const key =
        rows && !invalid && members.length
            ? JSON.stringify({ account_ids: members.map((m) => m.account_id), roles: [], department: null })
            : '';
    useEffect(() => {
        if (!key) return;
        const ctl = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const response = await requestResource('notifications/recipients/preview', {
                    signal: ctl.signal,
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: key,
                });
                const result = await response.json();
                if (
                    !response.ok ||
                    result.unreachable_account_ids?.length ||
                    result.recipient_count !== JSON.parse(key).account_ids.length
                )
                    throw Error('接收人数与选择不一致，请重新核对。');
                if (!ctl.signal.aborted) setImpact({ key, count: result.recipient_count });
            } catch (e) {
                if (!ctl.signal.aborted) setImpact({ key, error: e instanceof Error ? e.message : '试算失败' });
            }
        }, 280);
        return () => {
            clearTimeout(timer);
            ctl.abort();
        };
    }, [key]);
    const current = impact?.key === key ? impact : undefined;
    function update(g: number, on: boolean, ids?: string[], typed?: string) {
        const enabled = draft.enabled.filter((i) => i !== g && (!on || i !== pairs[g]));
        if (on) enabled.push(g);
        const byGroup = { ...draft.byGroup };
        if (ids) byGroup[g] = ids;
        if (!on) delete byGroup[g];
        if (on && pairs[g] !== undefined) delete byGroup[pairs[g]!];
        setDraft({ enabled, byGroup, typed: g === 5 && !on ? '' : (typed ?? draft.typed) });
    }
    function open(g: number) {
        edit(g);
        choose(draft.byGroup[g] ?? []);
    }
    function names(g: number) {
        return rows
            ?.filter((m) => draft.byGroup[g]?.includes(m.account_id))
            .map((m) => m.name || m.username)
            .join('、');
    }
    const problem = error || (rows && invalid) || current?.error;
    return (
        <>
            <Modal
                open
                centered
                width={900}
                rootClassName="zg-member-modal"
                title={<div>选择通知接收对象</div>}
                onCancel={onCancel}
                cancelText="取消"
                okText="确认选择"
                okButtonProps={{ disabled: !current?.count || !!problem }}
                onOk={() => {
                    if (current?.count && !problem) onConfirm(members, draft);
                }}
            >
                <div className="zg-audience">
                    <div>发送范围</div>
                    <div className="zg-groups">
                        {groups.map((label, i) => (
                            <Checkbox
                                key={label}
                                checked={draft.enabled.includes(i)}
                                onChange={(e) => update(i, e.target.checked)}
                            >
                                {label}
                            </Checkbox>
                        ))}
                    </div>
                    <div className="zg-cards">
                        {[1, 3, 4].map((g) => (
                            <div className="zg-category" key={g}>
                                <div>
                                    <strong>{groups[g]}</strong>
                                    <Button icon={<TeamOutlined />} onClick={() => open(g)}>
                                        选择人员
                                    </Button>
                                </div>
                                <div>{names(g) || '尚未选择人员'}</div>
                                <small>已选 {draft.byGroup[g]?.length ?? 0} 人</small>
                            </div>
                        ))}
                    </div>
                    <label>
                        指定账号
                        <Input.TextArea
                            autoSize={{ minRows: 1, maxRows: 3 }}
                            value={draft.typed}
                            onChange={(e) =>
                                update(5, !!(e.target.value || draft.byGroup[5]?.length), undefined, e.target.value)
                            }
                            placeholder="输入姓名或账号"
                        />
                    </label>
                    <small>
                        填写后自动选中“指定个人”，取消勾选将清空输入和所选人员。可用顿号、逗号或换行分隔多个姓名或账号。
                    </small>
                    <Button icon={<TeamOutlined />} onClick={() => open(5)}>
                        从成员名单选择
                    </Button>
                    <div>{names(5) || '名单尚未选择人员'}</div>
                    {problem && <Alert type="warning" title={problem} />}
                    <div className="zg-category">
                        <div>
                            预计影响范围
                            <small role="status">
                                {!rows && !error ? (
                                    <Spin size="small" />
                                ) : current?.count ? (
                                    current.count + ' 人'
                                ) : problem ? (
                                    '待核对'
                                ) : key ? (
                                    '试算中'
                                ) : (
                                    '0 人'
                                )}
                            </small>
                        </div>
                        常规学员和助教范围不含退出协会成员。退出成员请单独选择，同一人合并计数。
                    </div>
                </div>
            </Modal>
            {editing !== undefined && (
                <Modal
                    open
                    centered
                    width={900}
                    rootClassName="zg-member-modal"
                    title={'选择人员 · ' + groups[editing]}
                    cancelText="取消"
                    okText="确认选择"
                    onCancel={() => edit(undefined)}
                    onOk={() => {
                        update(editing, !!temp.length || (editing === 5 && !!draft.typed), temp);
                        edit(undefined);
                    }}
                >
                    <MemberChoices
                        hideEmptyHint={editing === 1}
                        rows={rows?.filter((row) => eligible(row, editing))}
                        error={error}
                        limit={500}
                        ids={temp}
                        change={choose}
                    />
                </Modal>
            )}
        </>
    );
}
