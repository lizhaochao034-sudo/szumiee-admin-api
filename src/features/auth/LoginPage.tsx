import { Alert, Button, Checkbox, Form, Input } from 'antd';
import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { loginAdmin, type LoginValues } from './api';
import { apiFetch } from '../../shared/http/client';
const logo = '/association-logo.jpg';
import './login.css';

const REMEMBERED_ACCOUNT_KEY = 'szumiee.admin.remembered-account';

function readRememberedAccount() {
    try {
        const account = window.localStorage.getItem(REMEMBERED_ACCOUNT_KEY)?.trim() ?? '';
        return account.length <= 128 ? account : '';
    } catch {
        return '';
    }
}

function writeRememberedAccount(account: string) {
    try {
        if (account) {
            window.localStorage.setItem(REMEMBERED_ACCOUNT_KEY, account);
        } else {
            window.localStorage.removeItem(REMEMBERED_ACCOUNT_KEY);
        }
    } catch {
        // 浏览器禁用本地存储时仍可正常登录。
    }
}

/** 渲染管理员登录和强制改密流程，仅在正常登录后跳转。 */
export default function LoginPage({ landingPath }: { landingPath: string }) {
    const navigate = useNavigate();
    const submitting = useRef(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [changeToken, setChangeToken] = useState<string | null>(null);
    const location = useLocation();
    const [changed, setChanged] = useState(location.state?.passwordChanged === true);
    const [rememberedAccount, setRememberedAccount] = useState(readRememberedAccount);
    const [rememberThisLogin, setRememberThisLogin] = useState(false);
    const [accountInput, setAccountInput] = useState(rememberedAccount);
    const rememberChecked =
        rememberThisLogin || Boolean(rememberedAccount && accountInput.trim() === rememberedAccount);

    function changeRememberChoice(checked: boolean) {
        setRememberThisLogin(checked);
        if (!checked) {
            writeRememberedAccount('');
            setRememberedAccount('');
        }
    }

    /** 清理当前改密授权并返回登录。 */
    function returnToLogin() {
        setChangeToken(null);
        setAccountInput(rememberedAccount);
        setError('');
    }

    /** 提交新密码，成功后要求用户重新登录。 */
    async function handlePasswordChange({ password }: { password: string }) {
        if (!changeToken || submitting.current) return;
        submitting.current = true;
        setPending(true);
        setError('');
        try {
            const response = await apiFetch('/password-change', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ change_token: changeToken, new_password: password }),
            });
            if (response.status === 204) {
                returnToLogin();
                setChanged(true);
            } else {
                setError('修改密码失败，请检查新密码后重试，或返回登录重新获取改密授权。');
            }
        } catch {
            setError('修改密码请求失败，请检查网络后重试。');
        } finally {
            submitting.current = false;
            setPending(false);
        }
    }

    /** 登录后按响应进入会话或仅在内存中保留改密授权。 */
    async function handleSubmit(values: LoginValues) {
        if (submitting.current) return;
        submitting.current = true;
        setChanged(false);
        setPending(true);
        setError('');
        try {
            const response = await loginAdmin(values);
            if (response.status === 401) {
                setError('后台账号或密码不正确，或账号已注销');
                return;
            }
            if (response.status === 503) {
                setError('登录服务暂不可用，请稍后重试。');
                return;
            }
            if (!response.ok) {
                setError('登录失败，请稍后重试。');
                return;
            }
            const result: unknown = await response.json().catch(() => null);
            if (
                result &&
                typeof result === 'object' &&
                'password_change_required' in result &&
                result.password_change_required === true
            ) {
                if ('change_token' in result && typeof result.change_token === 'string' && result.change_token) {
                    setRememberThisLogin(false);
                    setChangeToken(result.change_token);
                } else {
                    setError('无法获取改密授权，请重新登录。');
                }
                return;
            }
            if (
                !result ||
                typeof result !== 'object' ||
                !('id' in result) ||
                typeof result.id !== 'string' ||
                !('name' in result) ||
                typeof result.name !== 'string' ||
                !('role' in result) ||
                typeof result.role !== 'string'
            ) {
                setError('暂时无法确认登录身份，请重新登录。');
                return;
            }
            if (rememberThisLogin) writeRememberedAccount(values.account.trim());
            navigate(landingPath, { replace: true });
        } catch {
            setError('登录请求失败，请检查网络后重试。');
        } finally {
            submitting.current = false;
            setPending(false);
        }
    }

    return (
        <main className="admin-login">
            <aside className="login-brand" aria-label="卓工协会">
                <div className="login-brand__identity">
                    <img src={logo} alt="" width={44} height={44} />
                    <div>
                        <strong>卓工协会</strong>
                        <span lang="en">EXCELLENT MEDICAL ENGINEERS</span>
                    </div>
                </div>
                <div className="login-brand__story">
                    <p className="login-brand__eyebrow" lang="en">
                        ADMIN CONSOLE
                    </p>
                    <p className="login-brand__headline">
                        让管理更有序，
                        <br />
                        让成长被看见。
                    </p>
                    <p className="login-brand__description">连接课程、成员与每一段学习进程。</p>
                    <div className="login-art" aria-hidden="true">
                        <div className="login-art__orbit" />
                        <div className="login-art__tile">
                            <span className="login-art__glyph" />
                        </div>
                    </div>
                </div>
                <p className="login-brand__caption">卓越医学工程师协会 · 综合管理后台</p>
            </aside>
            <section className="login-panel" aria-labelledby="login-title">
                <div className="login-panel__content">
                    <header className="login-panel__header">
                        {!changeToken && <span className="login-panel__welcome">欢迎回来</span>}
                        <h1 id="login-title">{changeToken ? '设置新密码' : '登录综合管理后台'}</h1>
                        <p>{changeToken ? '请先修改临时密码，再用新密码登录。' : '请使用独立的管理员账号登录。'}</p>
                    </header>
                    {changeToken ? (
                        <Form
                            key="change"
                            name="admin-password-change"
                            layout="vertical"
                            size="large"
                            requiredMark={false}
                            clearOnDestroy
                            disabled={pending}
                            onFinish={handlePasswordChange}
                            onValuesChange={() => setError('')}
                        >
                            <Form.Item
                                label="新密码"
                                name="password"
                                rules={[{ required: true, min: 12, max: 128, message: '新密码需要 12–128 个字符。' }]}
                            >
                                <Input.Password autoComplete="new-password" />
                            </Form.Item>
                            <Form.Item
                                label="确认新密码"
                                name="confirmation"
                                dependencies={['password']}
                                rules={[
                                    { required: true, message: '请再次输入新密码' },
                                    ({ getFieldValue }) => ({
                                        validator: (_, value) =>
                                            !value || value === getFieldValue('password')
                                                ? Promise.resolve()
                                                : Promise.reject(new Error('两次输入的密码不一致')),
                                    }),
                                ]}
                            >
                                <Input.Password autoComplete="new-password" />
                            </Form.Item>
                            <Button type="primary" htmlType="submit" block loading={pending}>
                                修改密码
                            </Button>
                            <Button type="link" block disabled={pending} onClick={returnToLogin}>
                                返回登录
                            </Button>
                        </Form>
                    ) : (
                        <Form<LoginValues>
                            key="login"
                            name="admin-login"
                            initialValues={{ account: rememberedAccount }}
                            layout="vertical"
                            size="large"
                            requiredMark={false}
                            disabled={pending}
                            onFinish={handleSubmit}
                            onFinishFailed={() => setError('请填写账号和密码')}
                            onValuesChange={(delta) => {
                                if (typeof delta.account === 'string') setAccountInput(delta.account);
                                setError('');
                                setChanged(false);
                            }}
                        >
                            <Form.Item
                                label="管理员账号"
                                name="account"
                                rules={[{ required: true, whitespace: true, message: '请输入管理员账号' }]}
                            >
                                <Input placeholder="请输入管理员账号" autoComplete="username" maxLength={128} />
                            </Form.Item>
                            <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
                                <Input.Password placeholder="请输入密码" autoComplete="current-password" />
                            </Form.Item>
                            <div className="login-panel__options">
                                <Checkbox
                                    checked={rememberChecked}
                                    onChange={(event) => changeRememberChoice(event.target.checked)}
                                    title="成功登录后，仅在此浏览器记住账号"
                                >
                                    记住账号
                                </Checkbox>
                                <span>账号由协会统一管理</span>
                            </div>
                            <Button
                                className="login-panel__submit"
                                type="primary"
                                htmlType="submit"
                                autoInsertSpace={false}
                                block
                                loading={pending}
                            >
                                登录
                            </Button>
                        </Form>
                    )}
                    {error && <Alert className="login-panel__status" title={error} type="error" showIcon />}
                    {changed && (
                        <Alert
                            className="login-panel__status"
                            title="密码已修改，请使用新密码登录。"
                            type="success"
                            showIcon
                        />
                    )}
                </div>
            </section>
        </main>
    );
}
