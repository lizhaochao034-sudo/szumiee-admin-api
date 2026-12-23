// 管理端独立账号操作。临时口令只保留在开户回执中。
import { Alert, Button, Form, Input, Modal, Space } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { apiFetch } from '../../shared/http/client';

type Props = { close: () => void; refresh: () => void };
type Entry = { name: string; account: string };
type Receipt = Entry & { temporary_password: string; expires_at: string };
type Target = Entry & { admin_account_id: string; status: 'active' | 'disabled' };
const directory = '/admin-accounts';
const primary = 'admin-primary-gradient';

function write(path: string, body: object, method = 'POST') {
    return apiFetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        timeoutMs: 15000,
    });
}

function failure(status: number) {
    if (status === 401) return '登录已失效，请重新登录。';
    if (status === 403) return '当前账号无权执行该操作。';
    if (status === 422) return '请检查输入内容。';
    return '当前操作未完成，请稍后重试。';
}

/** 开户仅发送姓名和独立登录名。 */
export function CreateAccount({ close, refresh }: Props) {
    const [form] = Form.useForm<Entry>();
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);
    const [receipt, setReceipt] = useState<Receipt>();
    const [error, setError] = useState('');
    const [uncertain, setUncertain] = useState(false);
    const [notice, setNotice] = useState('');
    const value = receipt;
    async function copy(all: boolean) {
        if (!value) return;
        const until = new Date(value.expires_at).toLocaleString();
        try {
            await navigator.clipboard.writeText(
                all
                    ? [
                          '姓名：' + value.name,
                          '后台账号：' + value.account,
                          '初始密码：' + value.temporary_password,
                          '有效期至 ' + until,
                      ].join('\n')
                    : value.temporary_password,
            );
            setNotice(all ? '已复制账号信息' : '已复制初始密码');
        } catch {
            setNotice('复制失败，请手动复制。');
        }
    }
    async function submit(fields: Entry) {
        if (lock.current || receipt || uncertain) return;
        lock.current = true;
        setBusy(true);
        setError('');
        const account = fields.account.trim(),
            name = fields.name.trim();
        try {
            const res = await write(directory, { name, account });
            if (res.status === 409) {
                setError('后台账号已存在，请检查在任及已停用账号。');
                return;
            }
            if (res.status >= 500) throw new Error();
            if (!res.ok) {
                setError(failure(res.status));
                return;
            }
            const data = await res.json();
            if (!/^\d{6}$/.test(data.temporary_password) || !Number.isFinite(Date.parse(data.expires_at)))
                throw new Error();
            setReceipt({ name, account, temporary_password: data.temporary_password, expires_at: data.expires_at });
            refresh();
        } catch {
            setUncertain(true);
            refresh();
            setError('无法确认开户结果，请关闭后按账号搜索核对。如已生成且未取得口令，请联系超级管理员重置密码。');
        } finally {
            setBusy(false);
            lock.current = false;
        }
    }
    const rules = [
        { required: true, whitespace: true, message: '请填写此项' },
        { max: 128, message: '最多 128 个字符' },
    ];
    return (
        <Modal
            open
            centered
            width={520}
            title={receipt ? '账号生成成功' : '生成管理员账号'}
            mask={{ closable: false }}
            keyboard={!busy}
            closable={!busy}
            onCancel={close}
            footer={
                receipt ? (
                    <Space>
                        <Button onClick={() => copy(true)}>复制账号信息</Button>
                        <Button className={primary} type="primary" onClick={close}>
                            完成
                        </Button>
                    </Space>
                ) : (
                    <Space>
                        <Button disabled={busy} onClick={close}>
                            取消
                        </Button>
                        <Button
                            disabled={uncertain}
                            loading={busy}
                            type="primary"
                            className={primary}
                            onClick={() => form.submit()}
                        >
                            生成账号
                        </Button>
                    </Space>
                )
            }
        >
            {receipt ? (
                <Space orientation="vertical" style={{ width: '100%', overflowWrap: 'anywhere' }}>
                    <div>姓名　{receipt.name}</div>
                    <div>后台账号　{receipt.account}</div>
                    <div>身份　普通管理员</div>
                    <div>初始密码</div>
                    <Space>
                        <strong
                            data-initial-password
                            style={{ fontFamily: 'monospace', fontSize: 28, letterSpacing: '.18em' }}
                        >
                            {receipt.temporary_password}
                        </strong>
                        <Button onClick={() => copy(false)}>复制</Button>
                    </Space>
                    <div>有效期至 {new Date(receipt.expires_at).toLocaleString()}</div>
                    <div>初始密码仅显示一次，请妥善保存。首次登录后需修改密码。</div>
                    {notice && (
                        <Space wrap>
                            <span role="status">{notice}</span>
                        </Space>
                    )}
                </Space>
            ) : (
                <Form layout="vertical" form={form} disabled={busy || uncertain} onFinish={submit} autoComplete="off">
                    <Form.Item name="name" label="姓名" rules={rules}>
                        <Input placeholder="请输入管理员姓名" maxLength={128} />
                    </Form.Item>
                    <Form.Item name="account" label="后台账号" rules={rules}>
                        <Input placeholder="请输入后台登录账号" maxLength={128} />
                    </Form.Item>
                    <Form.Item label="身份">
                        <Input disabled value="普通管理员" />
                    </Form.Item>
                    初始密码由系统自动生成，首次登录后需修改密码。
                    {error && <Alert type="error" showIcon title={error} />}
                </Form>
            )}
        </Modal>
    );
}

/** 先读版本再提交，发生冲突时必须关闭并重新核对。 */
export function AccountStatus({ row, close, refresh }: Props & { row: Target }) {
    const off = row.status === 'active',
        action = off ? '停用' : '启用',
        next = off ? 'disabled' : 'active';
    const path = directory + '/' + encodeURIComponent(row.admin_account_id);
    const [version, setVersion] = useState<number>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState(false);
    const lock = useRef(false);
    const conflict = '该账号状态已发生变化，请刷新后重新操作。';
    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            const res = await apiFetch(path, { signal: controller.signal, timeoutMs: 10000 });
            if (!res.ok) throw new Error();
            const detail = await res.json();
            if (controller.signal.aborted) return;
            if (
                detail.status !== row.status ||
                detail.role !== 'admin' ||
                detail.account !== row.account ||
                !detail.role_version
            ) {
                setError(conflict);
                return;
            }
            setVersion(detail.role_version);
        }
        void load().catch(() => {
            if (!controller.signal.aborted) setError('无法读取最新状态，请关闭后重试。');
        });
        return () => controller.abort();
    }, [path, row]);
    async function submit() {
        if (!version || lock.current) return;
        lock.current = true;
        setBusy(true);
        setVersion(undefined);
        try {
            const res = await write(path + '/status', { status: next, expected_role_version: version }, 'PATCH');
            if (!res.ok) {
                setError(res.status === 409 ? conflict : failure(res.status));
                return;
            }
            const current = await apiFetch(path, { timeoutMs: 10000 });
            if (!current.ok || (await current.json()).status !== next) throw new Error();
            setDone(true);
        } catch {
            setError('无法确认操作结果，请关闭并核对最新账号状态。');
        } finally {
            refresh();
            setBusy(false);
            lock.current = false;
        }
    }
    return (
        <Modal
            open
            centered
            width={520}
            title={action + '管理员账号'}
            mask={{ closable: false }}
            keyboard={!busy}
            closable={!busy}
            onCancel={close}
            footer={
                <Space>
                    <Button disabled={busy} onClick={close}>
                        {done ? '完成' : '取消'}
                    </Button>
                    {!done && (
                        <Button
                            type="primary"
                            className={off ? 'admin-remove-solid' : primary}
                            disabled={!version && !busy}
                            loading={busy}
                            onClick={submit}
                        >
                            确认{action}
                        </Button>
                    )}
                </Space>
            }
        >
            <div style={{ overflowWrap: 'anywhere', marginBottom: 16 }}>
                <p>姓名：{row.name}</p>
                <p>后台账号：{row.account}</p>
            </div>
            {done ? (
                <Alert type="success" showIcon title={'账号已' + action} />
            ) : (
                <>
                    <p style={{ marginBottom: 8, fontWeight: 600 }}>确定{action}该管理员账号吗？</p>
                    <p>
                        {off
                            ? '停用后无法登录，现有会话立即失效。账号信息和历史操作记录将保留。'
                            : '启用后可重新登录，原有密码状态和历史记录保持不变，旧会话不会恢复。'}
                    </p>
                    {error && <Alert type="error" showIcon title={error} />}
                </>
            )}
        </Modal>
    );
}

/** 本人改密独立于管理员代重置。 */
export function PersonalPassword({ close, dirty }: { close: () => void; dirty: boolean }) {
    const navigate = useNavigate();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [form] = Form.useForm();
    const lock = useRef(false);
    async function submit({ current, newPassword }: { current: string; newPassword: string }) {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setError('');
        try {
            const res = await write('/me/password', { current_password: current, new_password: newPassword });
            if (res.status !== 204) {
                setError(res.status === 403 ? '当前密码错误，请重新输入。' : failure(res.status));
                return;
            }
            form.resetFields();
            await apiFetch('/logout', { method: 'POST', timeoutMs: 3000 }).catch(() => undefined);
            navigate('/login', { replace: true, state: { passwordChanged: true } });
        } catch {
            setError('无法确认结果，请重新登录核对。');
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }
    const required = { required: true, message: '请输入密码' };
    return (
        <Modal
            open
            centered
            width={520}
            title="修改密码"
            mask={{ closable: false }}
            keyboard={!busy}
            closable={!busy}
            onCancel={close}
            cancelText="取消"
            cancelButtonProps={{ disabled: busy }}
            okText="确认修改"
            okButtonProps={{ className: primary }}
            confirmLoading={busy}
            onOk={() => form.submit()}
        >
            <Form form={form} layout="vertical" disabled={busy} onFinish={submit}>
                <Form.Item name="current" label="当前密码" rules={[required]}>
                    <Input.Password autoComplete="current-password" placeholder="请输入当前密码" />
                </Form.Item>
                <Form.Item
                    name="newPassword"
                    label="新密码"
                    dependencies={['current']}
                    rules={[
                        required,
                        { min: 12, max: 128, message: '新密码需要 12–128 个字符。' },
                        ({ getFieldValue }) => ({
                            async validator(_, v) {
                                if (v && v === getFieldValue('current')) throw new Error('新密码不能与当前密码相同');
                            },
                        }),
                    ]}
                >
                    <Input.Password autoComplete="new-password" placeholder="请输入12至128个字符" />
                </Form.Item>
                <Form.Item
                    name="confirm"
                    label="确认新密码"
                    dependencies={['newPassword']}
                    rules={[
                        required,
                        ({ getFieldValue }) => ({
                            async validator(_, v) {
                                if (v && v !== getFieldValue('newPassword')) throw new Error('两次输入的密码不一致');
                            },
                        }),
                    ]}
                >
                    <Input.Password autoComplete="new-password" placeholder="请再次输入新密码" />
                </Form.Item>
                修改成功后请使用新密码重新登录。
                {dirty && <Alert type="warning" showIcon title="未保存的个人资料将丢失，请先保存或取消本次改密。" />}
                {error && <Alert type="error" showIcon title={error} />}
            </Form>
        </Modal>
    );
}
