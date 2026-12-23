// 按已发布版本核对学员、依据及教师确认逐项回执。
import { Alert, Button, Checkbox, Input, Modal, Select } from 'antd';
import { useRef, useState } from 'react';
import type { StudentRosterRow } from './model';
import { apiFetch } from '../../shared/http/client';

type Item = { account_id: string; result: keyof typeof labels };
const labels = {
    confirmed: '已确认',
    already_completed: '此前已完成',
    not_enrolled: '未报名此课程',
    version_mismatch: '报名版本不符',
};

// @param props 当前课程版本和筛选后的候选学员。
// @returns 含教师确认依据、提交范围和逐人回执的操作窗口。
export default function CourseConfirmation({
    course,
    rows,
    fixedAccountId,
    onClose,
    onSaved,
}: {
    course: { course_id: string; version_id: string; name: string; version_number: number | null };
    rows: StudentRosterRow[];
    fixedAccountId?: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const [accounts, setAccounts] = useState<string[]>(fixedAccountId ? [fixedAccountId] : []);
    const [evidence, setEvidence] = useState('');
    const [checked, setChecked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [items, setItems] = useState<Item[]>([]);
    const retry = useRef({ fingerprint: '', key: '' });
    const inFlight = useRef(false);
    const names = new Map(rows.map((row) => [row.id, row.name]));

    async function submitConfirmation() {
        if (inFlight.current || !checked || !evidence.trim() || !accounts.length) return;
        inFlight.current = true;
        setBusy(true);
        setError('');
        const payload = {
            account_ids: accounts,
            course_id: course.course_id,
            version_id: course.version_id,
            evidence: evidence.trim(),
        };
        const fingerprint = JSON.stringify(payload);
        if (retry.current.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
        try {
            const response = await apiFetch('/learning/course-confirmations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...payload, idempotency_key: retry.current.key }),
            });
            if (!response.ok) {
                const body = await response.json().catch(() => ({}));
                if (response.status === 409 && typeof body.detail === 'string') {
                    throw new Error(body.detail);
                }
                throw new Error('HTTP ' + response.status + ' · ' + (body.detail ?? '教师确认失败'));
            }
            const body: { items: Item[] } = await response.json();
            setItems(body.items);
            if (!fixedAccountId)
                setAccounts(
                    body.items
                        .filter((item) => ['not_enrolled', 'version_mismatch'].includes(item.result))
                        .map((item) => item.account_id),
                );
            setChecked(false);
            onSaved();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '请核对报名和服务状态后重试');
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            title="教师确认课程完成"
            onCancel={() => {
                if (!busy) onClose();
            }}
            footer={null}
        >
            <p>
                {course.name} · v{course.version_number} · {course.version_id}
            </p>
            <Select
                mode="multiple"
                aria-label="确认学员"
                style={{ width: '100%' }}
                disabled={busy || Boolean(fixedAccountId)}
                value={accounts}
                maxCount={100}
                optionFilterProp="label"
                options={rows.map((row) => ({
                    value: row.id,
                    label: row.name + ' · ' + (row.account || row.id),
                }))}
                onChange={(value) => {
                    setAccounts(value);
                    setChecked(false);
                }}
            />
            <label>
                确认依据
                <Input.TextArea
                    value={evidence}
                    maxLength={2000}
                    disabled={busy}
                    onChange={(event) => {
                        setEvidence(event.target.value);
                        setChecked(false);
                    }}
                />
            </label>
            <Checkbox checked={checked} disabled={busy} onChange={(event) => setChecked(event.target.checked)}>
                已核对学员、报名版本和确认依据
            </Checkbox>
            <Button
                loading={busy}
                disabled={!accounts.length || !checked || !evidence.trim()}
                onClick={() => void submitConfirmation()}
            >
                提交课程确认
            </Button>
            {error && <Alert type="error" title={error} />}
            {items.length > 0 && (
                <ul aria-label="确认回执">
                    {items.map((item) => (
                        <li key={item.account_id}>
                            {names.get(item.account_id) ?? item.account_id} · {labels[item.result]}
                        </li>
                    ))}
                </ul>
            )}
        </Modal>
    );
}
