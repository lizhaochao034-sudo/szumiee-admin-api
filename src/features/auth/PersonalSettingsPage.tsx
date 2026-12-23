import { PersonalPassword } from './AccountDialogs';
// 编辑当前管理员资料，草稿随后台会话保留。
import { Alert, Avatar, Button, Card, Input, Modal, Spin, Switch, Tag } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { requestAccount } from './accountRequests';
import { apiFetch } from '../../shared/http/client';
import { useAdminSession } from './session';
import './personal-settings.css';

type Profile = { name: string; role: string; contact?: string | null; avatar_file_id?: string | null };
const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

async function uploadAvatar(file: File) {
    const body = new FormData();
    body.set('file', file);
    body.set('purpose', 'avatar');
    const response = await apiFetch('/library/files', { method: 'POST', body });
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.['file_id'] !== 'string') {
        throw new Error(typeof result?.['detail'] === 'string' ? result['detail'] : '头像上传失败，请重试');
    }
    return result['file_id'] as string;
}

export function PersonalSettingsPage() {
    const [changing, setChanging] = useState(false);
    const { identity, logout, updateName, reminders, setReminders, profileDraft, setProfileDraft } = useAdminSession();
    const [saved, setSaved] = useState<Profile | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [exit, setExit] = useState(false);
    const preview = useRef<HTMLImageElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const committing = useRef(false);
    const draft = profileDraft ?? (saved ? { name: saved.name, contact: saved.contact ?? '' } : null);
    const dirty = Boolean(
        draft && saved && (draft.name !== saved.name || draft.contact !== (saved.contact ?? '') || draft.avatar),
    );

    useEffect(() => {
        const controller = new AbortController();
        void requestAccount<Profile>('me', 'GET', undefined, controller.signal)
            .then((profile) => {
                if (!controller.signal.aborted) setSaved(profile);
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setError(String(reason));
            });
        return () => controller.abort();
    }, [attempt]);

    const avatar = saved ? draft?.avatar : undefined;
    useEffect(() => {
        const image = preview.current;
        if (!avatar || !image) return;
        const url = URL.createObjectURL(avatar);
        image.src = url;
        return () => URL.revokeObjectURL(url);
    }, [avatar]);

    async function saveProfile() {
        if (!draft || !saved || !dirty || !draft.name.trim() || committing.current) return;
        committing.current = true;
        setBusy(true);
        setError('');
        try {
            const patch: Record<string, string | null> = {};
            if (draft.name.trim() !== saved.name) patch['name'] = draft.name.trim();
            if ((draft.contact.trim() || null) !== (saved.contact || null))
                patch['contact'] = draft.contact.trim() || null;
            if (avatar) {
                const avatarId = draft.uploadedAvatarId ?? (await uploadAvatar(avatar));
                setProfileDraft({ ...draft, uploadedAvatarId: avatarId });
                patch['avatar_file_id'] = avatarId;
            }
            if (Object.keys(patch).length) {
                const updated = await requestAccount<Profile>('me', 'PATCH', patch);
                setSaved(updated);
                updateName(updated.name);
            }
            setProfileDraft(null);
        } catch (reason) {
            setError(String(reason));
        } finally {
            committing.current = false;
            setBusy(false);
        }
    }

    function pickAvatar(file?: File) {
        if (!file || !draft) return;
        if (!AVATAR_TYPES.includes(file.type) || file.size === 0 || file.size > 10 * 1024 * 1024) {
            setError('请选择 10 MiB 以内的 PNG、JPEG 或 WebP 图片');
            return;
        }
        setError('');
        setProfileDraft({ ...draft, avatar: file, uploadedAvatarId: undefined });
    }

    async function confirmExit() {
        if (committing.current) return;
        committing.current = true;
        setBusy(true);
        setError('');
        try {
            await logout();
        } catch (reason) {
            setError(String(reason));
            setExit(false);
        } finally {
            committing.current = false;
            setBusy(false);
        }
    }

    const role = saved?.role === 'super_admin' ? '超级管理员' : '普通管理员';
    const avatarSrc = saved?.avatar_file_id
        ? '/api/auth/library/files/' + encodeURIComponent(saved.avatar_file_id) + '/content?disposition=preview'
        : undefined;

    return (
        <section className="personal-settings">
            <header className="personal-settings__header">
                <div>
                    <small>PERSONAL SETTINGS</small>
                    <h1>个人设置</h1>
                </div>
                <Button
                    disabled={busy}
                    onClick={() => {
                        if (dirty) setExit(true);
                        else void confirmExit();
                    }}
                >
                    查看登录页
                </Button>
            </header>
            {error && <Alert type="error" role="alert" title={error} />}
            <div className="personal-settings__grid">
                <Card title="个人资料" extra={saved && <Tag>{dirty ? '有未保存的修改' : '资料已保存'}</Tag>}>
                    {!saved || !draft ? (
                        error ? (
                            <Button
                                onClick={() => {
                                    setError('');
                                    setAttempt(attempt + 1);
                                }}
                            >
                                重试
                            </Button>
                        ) : (
                            <Spin />
                        )
                    ) : (
                        <>
                            <div className="personal-settings__summary">
                                {avatar ? (
                                    <img ref={preview} className="personal-settings__preview" alt="待保存头像" />
                                ) : (
                                    <Avatar size={44} src={avatarSrc}>
                                        {saved.name.slice(0, 2)}
                                    </Avatar>
                                )}
                                <div>
                                    <strong>{saved.name}</strong>
                                    <small>{role}</small>
                                </div>
                                <input
                                    ref={picker}
                                    type="file"
                                    aria-label="头像图片"
                                    hidden
                                    accept={AVATAR_TYPES.join(',')}
                                    onChange={(event) => {
                                        pickAvatar(event.target.files?.[0]);
                                        event.target.value = '';
                                    }}
                                />
                                <Button disabled={busy} onClick={() => picker.current?.click()}>
                                    更换头像
                                </Button>
                            </div>
                            <div className="personal-settings__fields">
                                <label>
                                    姓名 <span aria-hidden="true">*</span>
                                    <Input
                                        value={draft.name}
                                        required
                                        maxLength={80}
                                        disabled={busy}
                                        onChange={(event) => setProfileDraft({ ...draft, name: event.target.value })}
                                    />
                                </label>
                                <label>
                                    身份
                                    <Input readOnly value={role} />
                                </label>
                                <label>
                                    联系方式
                                    <Input
                                        value={draft.contact}
                                        maxLength={200}
                                        disabled={busy}
                                        placeholder="手机、邮箱或其他联系信息（选填）"
                                        onChange={(event) => setProfileDraft({ ...draft, contact: event.target.value })}
                                    />
                                </label>
                            </div>
                            <div className="personal-settings__actions">
                                <Button
                                    disabled={!dirty || busy}
                                    onClick={() => {
                                        setProfileDraft(null);
                                        setError('');
                                    }}
                                >
                                    取消修改
                                </Button>
                                <Button
                                    type="primary"
                                    loading={busy}
                                    disabled={!dirty || !draft.name.trim()}
                                    onClick={saveProfile}
                                >
                                    保存资料
                                </Button>
                            </div>
                        </>
                    )}
                </Card>
                <Card title="界面与账号">
                    <div className="personal-settings__row">
                        <div>界面主题</div>
                        <Tag color="purple">浅色</Tag>
                    </div>
                    <div className="personal-settings__row">
                        <div>
                            待办提醒<small>切换后台页面时保留，刷新页面或退出后恢复默认</small>
                        </div>
                        <Switch aria-label="待办提醒" checked={reminders} onChange={setReminders} />
                    </div>
                    <div className="personal-settings__row">
                        <div>账号状态</div>
                        <Tag color="green">正常</Tag>
                    </div>
                    {identity.write_capabilities?.['admin_password_change_self'] === true && (
                        <div className="personal-settings__row">
                            <div>登录密码</div>
                            <Button disabled={busy} onClick={() => setChanging(true)}>
                                修改密码
                            </Button>
                        </div>
                    )}
                    {changing && <PersonalPassword dirty={dirty} close={() => setChanging(false)} />}
                    <div className="personal-settings__actions">
                        <Button data-admin-remove danger disabled={busy} onClick={() => setExit(true)}>
                            退出账号
                        </Button>
                    </div>
                </Card>
            </div>
            <Modal
                open={exit}
                width={420}
                title="退出后台"
                okText="确认退出"
                okButtonProps={{ className: 'admin-remove-solid' }}
                cancelText="取消"
                confirmLoading={busy}
                onOk={confirmExit}
                onCancel={() => {
                    if (!busy) setExit(false);
                }}
            >
                <p>继续将退出当前会话{dirty ? '，未保存的资料将丢失' : ''}。</p>
            </Modal>
        </section>
    );
}
