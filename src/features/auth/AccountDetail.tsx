// 复用成员和管理员的一次性密码重置流程。
import { Alert, Avatar, Button, Descriptions, Input, Select, Modal, Space, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { DirectoryRow } from './AccountCommands';
import { useAdminSession } from './session';
import { sameFetch } from '../../shared/http/client';

type Account = DirectoryRow & { role_version?: number; must_change_password?: boolean };
type TemporaryPassword = { temporary_password: string; expires_at: string };
type AccountKind = 'members' | 'admin-accounts';

// @param props 账号接口及确认、关闭回调。
// @returns 管理员资料或一次性密码确认流程。
export function AccountDetail({
    avatarFileId,
    kind,
    endpoint,
    onClose,
    onChanged,
    startAtReset = false,
    onBack,
}: {
    avatarFileId?: string | null;
    kind: AccountKind;
    endpoint: string;
    onClose: () => void;
    onChanged?: () => void;
    startAtReset?: boolean;
    onBack?: () => void;
}) {
    const members = kind === 'members';
    const [account, setAccount] = useState<Account | null>(null);
    const [detailError, setDetailError] = useState(false);
    const [phase, setPhase] = useState<'detail' | 'confirm' | 'issued'>(startAtReset ? 'confirm' : 'detail');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [secret, setSecret] = useState<TemporaryPassword | null>(null);
    const submitting = useRef(false);
    const { identity } = useAdminSession();
    const [draft, setDraft] = useState<'admin' | 'super_admin' | null>(null);
    const [stale, setStale] = useState(false);
    const editable =
        !members &&
        identity.write_capabilities?.['admin_role_change'] === true &&
        identity.role === 'super_admin' &&
        account?.admin_account_id !== identity.id &&
        account?.status === 'active' &&
        account.must_change_password === false &&
        !!account.role_version;
    const canReset =
        account &&
        (members || (identity.role === 'super_admin' && account['status'] === 'active' && account['role'] === 'admin'));

    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            try {
                const response = await sameFetch(endpoint, { signal: controller.signal });
                if (!response.ok) throw new Error();
                const data: Account = await response.json();
                if (!controller.signal.aborted) setAccount(data);
            } catch {
                if (!controller.signal.aborted) setDetailError(true);
            }
        }
        void load();
        return () => controller.abort();
    }, [endpoint]);

    async function refresh() {
        onChanged?.();
        const response = await sameFetch(endpoint, { timeoutMs: 10000 });
        if (!response.ok) throw new Error();
        const current: Account = await response.json();
        setAccount(current);
        return current;
    }

    async function submitRole() {
        if (!editable || !draft || !account || submitting.current || stale) return;
        submitting.current = true;
        setPending(true);
        setError('');
        try {
            const response = await sameFetch(endpoint + '/role', {
                method: 'PATCH',
                timeoutMs: 15000,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    expected_role: account.role,
                    expected_role_version: account.role_version,
                    role: draft,
                }),
            });
            if (!response.ok) {
                setStale(true);
                setError(
                    response.status === 409
                        ? '账号状态已变化，请返回详情重新核对。'
                        : '身份修改未完成，请返回详情重新核对。',
                );
                return;
            }
            const current = await refresh();
            if (current.role !== draft) throw new Error();
            setDraft(null);
            setPhase('detail');
        } catch {
            setStale(true);
            try {
                const current = await refresh();
                if (current.role === draft && current.role_version !== account.role_version) {
                    setStale(false);
                    setDraft(null);
                    setPhase('detail');
                    return;
                }
            } catch {
                // 保留待核对状态，禁止自动重试写入。
            }
            setError('无法确认结果，请返回详情核对。');
        } finally {
            submitting.current = false;
            setPending(false);
        }
    }

    async function backToDetail() {
        if (onBack) {
            onBack();
            return;
        }
        if (stale) {
            setPending(true);
            try {
                await refresh();
            } catch {
                setError('无法读取账号详情');
                return;
            } finally {
                setPending(false);
            }
        }
        setStale(false);
        setDraft(null);
        setPhase('detail');
        setError('');
    }

    /** 请求生成一次性展示的六位临时密码。 */
    async function reset() {
        if (!canReset || stale || submitting.current) return;
        const grant = members ? 'password_reset_member' : 'password_reset_admin';
        if (identity.write_capabilities?.[grant] !== true) {
            setError('当前会话没有重置此账号密码的权限。');
            return;
        }

        submitting.current = true;
        setPending(true);
        setError('');
        try {
            const response = await sameFetch(endpoint + '/password-reset', {
                method: 'POST',
                ...(!members
                    ? {
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ expected_role_version: account?.role_version }),
                      }
                    : {}),
            });
            if (!members && response.status === 409) {
                setStale(true);
                setError('账号状态已变化，请返回详情重新核对。');
                return;
            }
            if (response.status === 404) {
                setError(members ? '该成员没有关联的服务平台登录账号，或账号已不存在。' : '该账号当前不可重置。');
                return;
            }
            if (response.status === 401) {
                setError('当前会话已过期，请重新登录。');
                return;
            }
            if (response.status === 403) {
                setError('当前会话没有重置此账号密码的权限。');
                return;
            }
            if (!response.ok) throw new Error();
            const result: TemporaryPassword = await response.json();
            if (
                typeof result.temporary_password !== 'string' ||
                !/^\d{6}$/.test(result.temporary_password) ||
                typeof result.expires_at !== 'string' ||
                !Number.isFinite(Date.parse(result.expires_at))
            ) {
                setError('重置请求已提交，但无法显示临时密码。');
                return;
            }
            onChanged?.();
            setSecret(result);
            setPhase('issued');
        } catch {
            if (!members) setStale(true);
            setError('无法确认重置结果。请核对网络，重新签发将使上一份临时口令失效。');
        } finally {
            submitting.current = false;
            setPending(false);
        }
    }

    /** 关闭结果弹窗时销毁临时密码。 */
    function close() {
        if (submitting.current) return;
        setSecret(null);
        onClose();
    }

    if (!members && phase === 'detail') {
        const protectedAccount = account?.['role'] === 'super_admin';
        const role = protectedAccount ? '超级管理员' : account?.['role'] === 'admin' ? '普通管理员' : '身份未知';
        const disabled = account?.['status'] === 'disabled';

        return (
            <Modal
                open
                centered
                width={520}
                title="管理员账号详情"
                mask={{ closable: false }}
                onCancel={close}
                styles={{
                    mask: { backdropFilter: 'blur(3px)', background: 'rgba(38,28,59,.32)' },
                    container: { padding: 0, overflow: 'hidden', borderRadius: 16 },
                    header: { padding: '18px 24px', borderBottom: '1px solid #eae3f1', margin: 0 },
                    body: { padding: '22px 24px' },
                    footer: { padding: '14px 24px', borderTop: '1px solid #eae3f1', background: '#fcfbfd', margin: 0 },
                }}
                footer={<Button onClick={close}>关闭</Button>}
            >
                {detailError ? (
                    <Alert type="error" showIcon title="无法读取账号详情" />
                ) : !account ? (
                    <Spin />
                ) : (
                    <div style={{ display: 'grid', gap: 16 }}>
                        <Space wrap size={12}>
                            <Avatar
                                size={44}
                                style={{ background: '#eee7f6', color: '#68498f' }}
                                src={
                                    avatarFileId
                                        ? '/api/auth/library/files/' + encodeURIComponent(avatarFileId) + '/content'
                                        : undefined
                                }
                            >
                                {account.name.slice(-2)}
                            </Avatar>
                            <strong>{account.name}</strong>
                            <span
                                style={{
                                    background: '#eee7f6',
                                    color: '#68498f',
                                    borderRadius: 5,
                                    padding: '3px 8px',
                                    fontSize: 12,
                                }}
                            >
                                {role}
                            </span>
                            <span style={{ color: '#686479', fontSize: 13 }}>{disabled ? '已停用' : '在任'}</span>
                        </Space>
                        <div>
                            <label htmlFor="admin-login">后台账号</label>
                            <Input
                                id="admin-login"
                                style={{ marginTop: 6 }}
                                readOnly
                                value={account.username ?? account.account}
                            />
                        </div>
                        <div>
                            <label htmlFor="admin-role">身份</label>
                            <Select
                                id="admin-role"
                                style={{ width: '100%', margin: '6px 0 4px' }}
                                disabled={!editable}
                                onChange={(value: 'admin' | 'super_admin') => {
                                    if (!editable || value === account.role) return;
                                    setDraft(value);
                                    setPhase('confirm');
                                }}
                                value={
                                    account.role === 'admin' || account.role === 'super_admin'
                                        ? account.role
                                        : undefined
                                }
                                placeholder="身份未知"
                                options={[
                                    { label: '普通管理员', value: 'admin' },
                                    { label: '超级管理员', value: 'super_admin' },
                                ]}
                            />
                            <small style={{ color: '#686479' }}>
                                {editable
                                    ? '选择身份后需确认，修改后对方须重新登录。'
                                    : '当前仅可查看身份，暂不支持修改。'}
                            </small>
                        </div>
                        <div>
                            <label htmlFor="admin-password-status">后台密码</label>
                            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                                <Input
                                    id="admin-password-status"
                                    readOnly
                                    style={{ background: '#f9f8fc' }}
                                    value={
                                        disabled
                                            ? '账号已停用'
                                            : protectedAccount
                                              ? '受保护账号'
                                              : canReset
                                                ? '确认后签发临时密码'
                                                : '无重置权限'
                                    }
                                />
                                {canReset && <Button onClick={() => setPhase('confirm')}>重置密码</Button>}
                            </div>
                        </div>
                    </div>
                )}
            </Modal>
        );
    }
    return (
        <Modal
            open
            width={phase === 'confirm' ? 420 : 520}
            title={
                phase === 'issued'
                    ? '临时密码'
                    : phase === 'confirm'
                      ? draft
                          ? '确认修改身份'
                          : '确认重置密码'
                      : '成员详情'
            }
            closable={!pending}
            keyboard={!pending}
            mask={{ closable: false }}
            onCancel={close}
            footer={
                phase === 'issued' ? (
                    <Button type="primary" onClick={close}>
                        完成
                    </Button>
                ) : phase === 'confirm' ? (
                    <Space>
                        <Button disabled={pending} onClick={backToDetail}>
                            返回详情
                        </Button>
                        <Button
                            type="primary"
                            danger={draft !== 'super_admin'}
                            disabled={stale || (draft ? !editable : !canReset)}
                            loading={pending}
                            onClick={draft ? submitRole : reset}
                        >
                            {draft ? (draft === 'admin' ? '确认降级' : '确认升级') : '确认重置'}
                        </Button>
                    </Space>
                ) : (
                    <Space>
                        <Button onClick={close}>关闭</Button>
                        {canReset && (
                            <Button danger onClick={() => setPhase('confirm')}>
                                重置密码
                            </Button>
                        )}
                    </Space>
                )
            }
        >
            {phase === 'issued' && secret ? (
                <Space orientation="vertical">
                    <p>临时密码仅在此处显示一次，请妥善转达给账号本人。</p>
                    <strong style={{ fontFamily: 'monospace', fontSize: 28, letterSpacing: '.18em' }}>
                        {secret.temporary_password}
                    </strong>
                    <p>有效期至 {new Date(secret.expires_at).toLocaleString()}</p>
                </Space>
            ) : detailError ? (
                <Alert type="error" showIcon title="无法读取账号详情" />
            ) : !account ? (
                <Spin />
            ) : phase === 'confirm' ? (
                <>
                    <p>
                        {draft ? (
                            <>
                                {account.name}（{account.account}）将从
                                {account.role === 'admin' ? '普通管理员升级为超级管理员' : '超级管理员降级为普通管理员'}
                                ， 原登录会话将失效，需要重新登录。
                            </>
                        ) : (
                            <>
                                {' '}
                                为 {account?.name}（{account?.username ?? account?.account}）重置
                                {members ? '服务平台' : '后台'}密码？原密码将失效。
                            </>
                        )}
                    </p>
                    {!draft && !canReset && <Alert type="warning" showIcon title="该账号当前不可重置。" />}
                    {error && <Alert type="error" showIcon title={error} />}
                </>
            ) : (
                <Descriptions
                    column={1}
                    items={[
                        { key: 'name', label: '姓名', children: account.name },
                        { key: 'account', label: '账号', children: account.username ?? account.account },
                        {
                            key: 'role',
                            label: '角色',
                            children: account['role'] === 'super_admin' ? '超级管理员' : '管理员',
                        },
                    ]}
                />
            )}
        </Modal>
    );
}
