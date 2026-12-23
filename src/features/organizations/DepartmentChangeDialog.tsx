// 规划并确认单部门成员变更，按读取版本原子提交职务和任期调整。
import { useRef, useState } from 'react';
import { Alert, Button, Modal, Select } from 'antd';
import { MemberChoices } from '../../shared/MemberChoices';
import { useDirectory } from '../../shared/useDirectory';
import { requestData } from './data';
import type { Detail, Member } from './data';
import { getDepartmentTitles } from './departmentRoster';

export type DepartmentAction = { kind: 'add' } | { kind: 'set_role' | 'remove'; member: Member };
type Role = 'member' | 'department_officer' | 'department_head';
type Change = { account_id: string; action: DepartmentAction['kind']; role?: Role; title?: string };
type Batch = { expected_revision: string; changes: Change[] };
type Result = { updated_account_ids: string[]; unchanged_account_ids: string[] };
type Props = {
    action: DepartmentAction;
    detail: Detail;
    roster?: Member[];
    close: () => void;
    reload: () => void;
    onSaved: (notice: string) => void;
};

const LABELS = { add: '添加部门成员', set_role: '设置职务', remove: '移出部门' };
const ROLES: Record<Role, string> = { member: '成员', department_officer: '干事', department_head: '部长' };

function formatMember(member: Member) {
    return member['name'] ? member['name'] + '（' + member['account_id'] + '）' : member['account_id'];
}

// @param props 目标动作、成员和该动作绑定的只读版本。
// @returns 上下文编辑与二次确认弹窗。
export function DepartmentChangeDialog({ action, detail, roster, close, reload, onSaved }: Props) {
    const kind = action['kind'];
    const department = detail['name'];
    const member = kind === 'add' ? undefined : action['member'];
    const current = member ? getDepartmentTitles(member, department).join('、') : '';
    const [ids, setIds] = useState<string[]>([]);
    const [names, setNames] = useState<string[]>([]);
    const candidate = ids[0] ?? '';
    const [role, setRole] = useState<Role>();
    const [confirmation, setConfirmation] = useState<{ batch: Batch; summary: string }>();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<{ text: string; isConflict: boolean }>();
    const lock = useRef(false);
    const id = member?.['account_id'] ?? candidate;
    const selectedRole = kind === 'add' ? 'member' : role;
    const heads = roster?.filter((row) => getDepartmentTitles(row, department).includes('部长'));
    const previousHead = heads?.find((row) => row['account_id'] !== id);
    const isAlreadyMember = kind === 'add' && roster?.some((row) => row['account_id'] === id);
    const issue =
        selectedRole === 'department_head' && !detail['titles_available']
            ? '现任职务数据暂缺。'
            : selectedRole === 'department_head' && !heads
              ? '暂时无法核对完整名单，不能任命部长。'
              : selectedRole === 'department_head' && heads && heads.length > 1
                ? '检测到多位部长，请先核对现任职务。'
                : isAlreadyMember
                  ? '该账号已在本部门。'
                  : '';

    function prepareChange() {
        const revision = detail['revision'];

        if (!revision || !id || issue || (kind !== 'remove' && !selectedRole)) return;
        if (kind === 'remove' && detail['member_count'] <= 1) return;
        const target = member ? formatMember(member) : id;
        const changes: Change[] =
            kind === 'add'
                ? ids.map((account_id) => ({ account_id, action: 'add', role: 'member' }))
                : [{ account_id: id, action: kind }];
        if (selectedRole) changes[0]['role'] = selectedRole;

        let summary = '将 ' + ids.length + ' 位成员添加至' + department + '。';

        if (kind === 'remove') {
            summary =
                '将' + target + '移出' + department + '。仅解除本部门归属、结束本部门职务任期，保留账号和学习记录。';
        } else if (kind === 'set_role' && selectedRole) {
            const label = ROLES[selectedRole];

            summary = '将' + target + '在' + department + '的职务设为' + label + '。';
            if (selectedRole !== 'member') changes[0]['title'] = department + label;
            if (selectedRole === 'department_head' && previousHead) {
                changes.push({ account_id: previousHead['account_id'], action: 'set_role', role: 'member' });
                summary += '现任部长' + formatMember(previousHead) + '将同时转为普通成员，两项调整一次提交。';
            }
        }

        setConfirmation({ batch: { expected_revision: revision, changes }, summary });
    }

    async function submitChange() {
        if (!confirmation || lock.current || failure) return;
        lock.current = true;
        setBusy(true);

        try {
            const path = 'departments/' + encodeURIComponent(detail['organization_id']) + '/members';
            const result = await requestData<Result>(path, {
                method: 'PATCH',
                body: JSON.stringify(confirmation.batch),
            });

            onSaved(result['updated_account_ids'].length ? LABELS[kind] + '成功。' : '部门名单与职务未发生变化。');
        } catch (cause) {
            const text = cause instanceof Error ? cause.message : '无法确认操作结果，请重新读取名单。';

            setFailure({ text, isConflict: text.startsWith('409 · ') });
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            centered
            width={kind === 'add' ? 900 : undefined}
            rootClassName={kind === 'add' ? 'zg-member-modal' : undefined}
            title={confirmation ? '确认' + LABELS[kind] : LABELS[kind]}
            okText={confirmation ? '确认提交' : kind === 'add' ? '确认添加' : '下一步'}
            cancelText="取消"
            confirmLoading={busy}
            okButtonProps={{
                className:
                    kind === 'set_role'
                        ? 'admin-primary-gradient'
                        : kind === 'remove' && confirmation
                          ? 'admin-remove-solid'
                          : undefined,
                disabled: Boolean(issue || failure || !id || (kind === 'set_role' && !role)),
                danger: kind === 'remove' && Boolean(confirmation),
            }}
            mask={{ closable: false }}
            onCancel={() => {
                if (!lock.current) close();
            }}
            onOk={confirmation ? submitChange : prepareChange}
        >
            {confirmation ? (
                <>
                    <p>{confirmation.summary}</p>
                    {kind === 'add' && <p style={{ maxHeight: '40vh', overflow: 'auto' }}>{names.join('、')}</p>}
                </>
            ) : (
                <div className="department-change-fields">
                    {kind === 'add' && (
                        <>
                            <DepartmentCandidates
                                department={department}
                                roster={roster}
                                ids={ids}
                                change={(ids, names) => {
                                    setIds(ids);
                                    setNames(names);
                                }}
                            />
                        </>
                    )}
                    {kind === 'set_role' && (
                        <>
                            <p>
                                {member && formatMember(member)} · 当前职务 {current}
                            </p>
                            <label>
                                部门职务{' '}
                                <Select
                                    aria-label="部门职务"
                                    value={role}
                                    onChange={setRole}
                                    placeholder="请选择职务"
                                    popupMatchSelectWidth={false}
                                    options={[
                                        { value: 'member', label: '成员' },
                                        { value: 'department_officer', label: '干事' },
                                        { value: 'department_head', label: '部长' },
                                        { value: 'deputy', label: '副部长（暂不可设置）', disabled: true },
                                    ]}
                                />
                            </label>
                            <p className="department-note">副部长仅展示已有职称，当前服务暂不支持保存该职务。</p>
                        </>
                    )}
                    {kind === 'remove' && (
                        <p>
                            拟移出{department}：{member && formatMember(member)}。
                        </p>
                    )}
                    {issue && <Alert type="warning" title={issue} />}
                </div>
            )}
            {failure && (
                <Alert
                    type={failure.isConflict ? 'warning' : 'error'}
                    title={failure.isConflict ? '部门调整发生冲突，请重新读取后再操作' : '未能确认部门调整'}
                    description={failure.text}
                    action={<Button onClick={reload}>重新读取</Button>}
                />
            )}
        </Modal>
    );
}

function DepartmentCandidates({
    department,
    roster,
    ids,
    change,
}: {
    department: string;
    roster?: Member[];
    ids: string[];
    change: (ids: string[], names: string[]) => void;
}) {
    const { rows, error } = useDirectory();
    return (
        <>
            <p>请选择要加入{department}的成员。已有其他部门归属的成员需先处理原部门归属。</p>
            <MemberChoices
                rows={rows}
                error={error}
                ids={ids}
                change={(next) =>
                    change(
                        next,
                        rows
                            ?.filter((m) => next.includes(m.account_id))
                            .map((m) => m.name + '（' + (m.username || m.account_id) + '）') ?? [],
                    )
                }
                limit={100}
                blocked={(m) => {
                    if (roster?.some((row) => row.account_id === m.account_id) || m.department === department)
                        return '已在本部门';
                    if (m.department && !m.camp_departments.includes(m.department)) return m.department + ' · 已归属';
                    return '';
                }}
            />
        </>
    );
}
