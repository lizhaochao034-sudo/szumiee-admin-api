// 展示成员档案修改、任免和培训状态的确认回执。
import { Alert, Button, Input, Modal, Select, Space } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { requestAccount } from './accountRequests';

export type DirectoryRow = {
    account_id?: string;
    admin_account_id?: string;
    account?: string;
    username?: string;
    name: string;
    role?: string;
    roles?: string[];
    school?: string | null;
    training_status?: string | null;
    association_status?: 'in_association' | 'withdrawn' | 'graduated' | 'non_association';
    department?: string | null;
    camp_departments?: string[];
    status?: string;
    grade?: string | null;
    major?: string | null;
    student_number?: string | null;
    revision?: string | null;
};
type Mode = 'edit' | 'appoint' | 'revoke' | 'training';
const labels = {
    edit: '编辑档案',
    appoint: '任命后台管理员',
    revoke: '撤任后台管理员',
    training: '调整培训状态',
};
const fields = {
    name: '姓名',
    school: '院校',
    major: '专业',
    grade: '年级',
    student_number: '学号',
} as const;

// @param props 本次操作、已核对的目标和名单回读入口。
// @returns 提交前的资料核对和服务端结果。
export function AccountCommands(props: { mode: Mode; rows: DirectoryRow[]; close: () => void; refresh: () => void }) {
    const { mode, rows, close, refresh } = props;
    const row = rows[0];
    const memberPath = 'members/' + encodeURIComponent(row.account_id || '');
    const [original, setOriginal] = useState<DirectoryRow | null>(null);
    const [draft, setDraft] = useState<DirectoryRow | null>(null);
    const [password, setPassword] = useState('');
    const [target, setTarget] = useState('active');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [retryIds, setRetryIds] = useState<string[] | null>(null);
    const [attempt, setAttempt] = useState(0);
    const submitting = useRef(false);

    useEffect(() => {
        if (mode !== 'edit') return;
        const controller = new AbortController();
        requestAccount<DirectoryRow>(memberPath, 'GET', undefined, controller.signal)
            .then((data) => {
                setOriginal(data);
                setDraft(data);
                setError('');
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setError(String(reason));
            });
        return () => controller.abort();
    }, [mode, memberPath, attempt]);

    async function submitChange() {
        if (submitting.current) return;
        submitting.current = true;
        setBusy(true);
        setError('');
        try {
            if (mode === 'edit' && draft && original) {
                const body: Record<string, unknown> = { expected_revision: original.revision };
                for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
                    if (draft[key] !== original[key]) body[key] = draft[key]?.trim() || null;
                }
                await requestAccount(memberPath, 'PATCH', body);
                const current = await requestAccount<DirectoryRow>(memberPath);
                setMessage('已回读档案：' + current.name);
            } else if (mode === 'appoint') {
                await requestAccount('admin-appointments', 'POST', {
                    items: [{ member_account_id: row.account_id, initial_password: password }],
                });
                setPassword('');
                setMessage('已开通普通后台管理员账号。');
            } else if (mode === 'revoke') {
                const id = encodeURIComponent(row.admin_account_id || '');
                const receipt = await requestAccount<{ result: 'revoked' | 'unchanged' }>(
                    'admin-appointments/' + id,
                    'DELETE',
                );
                setMessage(receipt['result'] === 'unchanged' ? '该后台账号已停用。' : '后台身份已撤任。');
            } else if (mode === 'training') {
                const ids = retryIds ?? rows.map((item) => item.account_id!);
                const result = await requestAccount<{ items: { account_id: string; result: string }[] }>(
                    'members/training-status-changes',
                    'POST',
                    { account_ids: ids, target_status: target },
                );
                const states: Record<string, string> = {
                    updated: '已更新',
                    unchanged: '无需修改',
                    not_found: '查无成员',
                    not_student: '无当前学员任期',
                };
                setMessage(
                    result.items
                        .map((item) => item.account_id + '：' + (states[item.result] || item.result))
                        .join('；'),
                );
                setRetryIds(
                    result.items
                        .filter((item) => !['updated', 'unchanged'].includes(item.result))
                        .map((item) => item.account_id),
                );
            }
            refresh();
        } catch (reason) {
            setError(String(reason));
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    }

    const ready =
        mode === 'edit'
            ? Boolean(original?.revision && draft?.name.trim() && JSON.stringify(original) !== JSON.stringify(draft))
            : mode !== 'appoint' || password.length >= 12;
    return (
        <Modal
            open
            title={labels[mode]}
            onCancel={busy ? undefined : close}
            closable={!busy}
            keyboard={!busy}
            mask={{ closable: false }}
            footer={
                <Space>
                    <Button disabled={busy} onClick={close}>
                        关闭
                    </Button>
                    {(!message || Boolean(retryIds?.length)) && (
                        <Button
                            className={mode === 'revoke' ? 'admin-remove-solid' : undefined}
                            type="primary"
                            disabled={!ready}
                            loading={busy}
                            onClick={submitChange}
                        >
                            {retryIds?.length ? '仅重试失败项' : '确认提交'}
                        </Button>
                    )}
                </Space>
            }
        >
            <p>
                操作对象：
                {rows.map((item) => item.name + '（' + (item.username || item.account) + '）').join('、')}
            </p>
            {mode === 'edit' && draft && (
                <Space orientation="vertical">
                    {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => (
                        <label key={key}>
                            {fields[key]}
                            <Input
                                disabled={busy || !!message}
                                value={draft[key] || ''}
                                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                            />
                        </label>
                    ))}
                </Space>
            )}
            {mode === 'appoint' && !message && (
                <label>
                    初始口令
                    <Input.Password
                        disabled={busy}
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="12 至 1024 个字符"
                        maxLength={1024}
                    />
                </label>
            )}
            {mode === 'revoke' && <p>停用后台账号并撤销后台会话，保留培养端身份和学习记录。</p>}
            {mode === 'training' && (
                <Select
                    aria-label="目标培训状态"
                    value={target}
                    onChange={setTarget}
                    disabled={busy || !!message}
                    options={[
                        { value: 'active', label: '在训' },
                        { value: 'withdrawn', label: '退出培训' },
                    ]}
                />
            )}
            {error && (
                <Alert
                    type="error"
                    title={error}
                    action={mode === 'edit' && <Button onClick={() => setAttempt(attempt + 1)}>重新读取档案</Button>}
                />
            )}
            {message && <Alert type={retryIds?.length ? 'warning' : 'success'} title={message} />}
        </Modal>
    );
}
