import { CreateAccount, AccountStatus } from './AccountDialogs';
// 展示后台管理员目录和受正式权限约束的账号操作。
import { FilterChips } from '../../shared/RosterControls';
import { FilterOutlined, SearchOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Avatar, Button, Input, Modal, Popover, Select, Space, Spin } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Pagination } from '../../shared/Pagination';
import { AccountCommands, type DirectoryRow } from './AccountCommands';
import { AccountDetail } from './AccountDetail';
import { requestAccount } from './accountRequests';
import { useAdminSession } from './session';
import './admin-directory.css';

type AdminRow = {
    admin_account_id: string;
    name: string;
    account: string;
    role: 'admin' | 'super_admin';
    status: 'active' | 'disabled';
};
type DirectoryPage<T> = { items: T[]; next_offset: number | null };
type Dialog =
    | { mode: 'create' }
    | { mode: 'status'; row: AdminRow }
    | { mode: 'pick' }
    | { mode: 'appoint' | 'revoke'; row: DirectoryRow }
    | { mode: 'detail' | 'reset'; id: string };
const roles = { super_admin: '超级管理员', admin: '普通管理员' };
const columns = ['头像', '姓名', '后台账号', '身份', '状态', '后台密码', '操作'];

// @returns 正式后台账号目录及按会话权限开放的操作。
export function AdminDirectory() {
    const { identity } = useAdminSession();

    return <AdminRoster key={identity['id']} actorId={identity['id']} canManage={identity['role'] === 'super_admin'} />;
}

function useDirectoryPage<T>(endpoint: 'admin-accounts' | 'members', role = '', status = '') {
    const [query, setQuery] = useState('');
    const [offsets, setOffsets] = useState([0]);
    const [version, setVersion] = useState(0);
    const [response, setResponse] = useState<{ key: object; page?: DirectoryPage<T>; error?: string }>();
    const offset = offsets.at(-1) ?? 0;
    const params = new URLSearchParams({ q: query, offset: String(offset), limit: '20' });

    if (role) params.set('role', role);
    if (status) params.set('status', status);

    const path = endpoint + '?' + params;
    // 清空筛选回到相同路径时，也要等待本轮名单，避免旧行恢复操作。
    const key = useMemo(() => ({ path, version }), [path, version]);
    const currentResponse = response?.['key'] === key ? response : undefined;
    const result = currentResponse?.['page'];
    const error = currentResponse?.['error'];
    const nextOffset = result?.['next_offset'];

    useEffect(() => {
        const controller = new AbortController();

        requestAccount<DirectoryPage<T>>(path, 'GET', undefined, controller.signal)
            .then((page) => {
                if (controller.signal.aborted) return;
                if (endpoint === 'admin-accounts' && offset > 0 && page.items.length === 0) {
                    setOffsets((values) => values.slice(0, -1));
                    return;
                }
                setResponse({ key, page });
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setResponse({ key, error: String(reason) });
            });
        return () => controller.abort();
    }, [key, path]);

    function changePage(page: number) {
        // 只能按记录返回已访问的页，或向前读取服务端给出的下一页。
        if (page >= 1 && page < offsets.length) {
            setOffsets(offsets.slice(0, page));
        } else if (page === offsets.length + 1 && nextOffset != null && nextOffset > offset) {
            setOffsets([...offsets, nextOffset]);
        }
    }

    return {
        result,
        error,
        query,
        pageNumber: offsets.length,
        hasNext: nextOffset != null && nextOffset > offset,
        changePage,
        retry: () => setVersion((value) => value + 1),
        resetPage: () => setOffsets([0]),
        search: (text: string) => {
            setQuery(text.trim());
            setOffsets([0]);
        },
    };
}

function AdminRoster({ actorId, canManage }: { actorId: string; canManage: boolean }) {
    const permissions = useAdminSession().identity.write_capabilities;
    const mayAppoint = canManage && permissions?.['admin_appointment'] === true;
    const mayCreate = permissions?.['admin_account_create'] === true;
    const mayDisable = permissions?.['admin_account_status'] === true;

    const initial = new URLSearchParams(window.location.search);
    const initialRole = initial.get('role');
    const initialStatus = initial.get('status');
    const [role, setRole] = useState(initialRole === 'admin' || initialRole === 'super_admin' ? initialRole : '');
    const [status, setStatus] = useState(initialStatus === 'disabled' ? 'disabled' : 'active');
    const [searchText, setSearchText] = useState('');
    const [avatarFileId, setAvatarFileId] = useState<string | null>(null);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const list = useDirectoryPage<AdminRow>('admin-accounts', role, status);
    const { result, error, query, pageNumber, hasNext } = list;

    useEffect(() => {
        const controller = new AbortController();

        requestAccount<{ id: string; avatar_file_id?: string | null }>('me', 'GET', undefined, controller.signal)
            .then((profile) => {
                if (!controller.signal.aborted && profile['id'] === actorId) {
                    setAvatarFileId(profile['avatar_file_id'] ?? null);
                }
            })
            .catch(() => {
                // 本人资料暂不可用时沿用姓名占位。
            });
        return () => controller.abort();
    }, [actorId]);

    function renderRow(row: AdminRow) {
        const id = row['admin_account_id'];
        const isSelf = id === actorId;
        const isDisabled = row['status'] === 'disabled';
        const canReset = canManage && row['role'] === 'admin' && row['status'] === 'active';
        const source =
            isSelf && avatarFileId
                ? '/api/auth/library/files/' + encodeURIComponent(avatarFileId) + '/content'
                : undefined;
        const avatar = (
            <Avatar className="admin-directory-avatar" src={source} size={28} aria-hidden="true">
                {row['name'].slice(-2)}
            </Avatar>
        );

        return (
            <tr key={id}>
                <td>
                    {isSelf ? (
                        <Link
                            to="/settings"
                            className="admin-directory-avatar-link"
                            aria-label="前往个人设置修改本人头像"
                        >
                            {avatar}
                            <span className="admin-directory-avatar-edit">修改</span>
                        </Link>
                    ) : (
                        avatar
                    )}
                </td>
                <td>
                    <strong>{row['name']}</strong>
                </td>
                <td>{row['account']}</td>
                <td>
                    <span className="admin-directory-role" data-super={row['role'] === 'super_admin'}>
                        {roles[row['role']]}
                    </span>
                </td>
                <td>
                    <span className="roster-state" data-state={row['status']}>
                        {isDisabled ? '已停用' : '在任'}
                    </span>
                </td>
                <td>
                    <div className="admin-directory-password">
                        <span>
                            {isDisabled
                                ? '账号已停用'
                                : canReset
                                  ? '确认后签发临时密码'
                                  : row['role'] === 'super_admin'
                                    ? '受保护账号'
                                    : '—'}
                        </span>
                        {canReset && (
                            <Button size="small" onClick={() => setDialog({ mode: 'reset', id })}>
                                重置密码
                            </Button>
                        )}
                    </div>
                </td>
                <td>
                    <div className="admin-directory-actions roster-actions">
                        <Button type="link" onClick={() => setDialog({ mode: 'detail', id })}>
                            账号详情
                        </Button>
                        {!isSelf && row.role === 'admin' && (mayDisable || (mayAppoint && !isDisabled)) && (
                            <Button
                                type="link"
                                data-admin-remove={isDisabled ? undefined : true}
                                danger={!isDisabled}
                                onClick={() =>
                                    setDialog(mayDisable ? { mode: 'status', row } : { mode: 'revoke', row })
                                }
                            >
                                {mayDisable ? (isDisabled ? '启用账号' : '停用账号') : '取消任命'}
                            </Button>
                        )}
                    </div>
                </td>
            </tr>
        );
    }

    const hasFilter = Boolean(query || role || status !== 'active');
    const scope = pageNumber > 1 || hasNext ? '本页 ' : hasFilter ? '匹配 ' : '';
    const count = result ? scope + result['items'].length : '—';

    function resetFilters() {
        setRole('');
        setStatus('active');
        setSearchText('');
        list.search('');
    }

    function filterHeader(label: string) {
        if (label !== '身份' && label !== '状态') return label;
        const isRole = label === '身份';
        return (
            <Popover
                trigger="click"
                content={
                    isRole ? (
                        <Select
                            showSearch={{ optionFilterProp: 'label' }}
                            style={{ width: 220 }}
                            aria-label="角色筛选"
                            value={role}
                            onChange={(value) => {
                                setRole(value);
                                list.resetPage();
                            }}
                            options={[
                                { value: '', label: '全部角色' },
                                { value: 'super_admin', label: '超级管理员' },
                                { value: 'admin', label: '普通管理员' },
                            ]}
                        />
                    ) : (
                        <Select
                            showSearch={{ optionFilterProp: 'label' }}
                            style={{ width: 220 }}
                            aria-label="状态筛选"
                            value={status}
                            onChange={(value) => {
                                setStatus(value);
                                list.resetPage();
                            }}
                            options={[
                                { value: 'active', label: '在任' },
                                { value: 'disabled', label: '已停用' },
                                { value: '', label: '全部状态' },
                            ]}
                        />
                    )
                }
            >
                <button
                    className="member-column-filter"
                    type="button"
                    aria-label={label + '筛选'}
                    aria-pressed={isRole ? Boolean(role) : status !== 'active'}
                >
                    <span>{label}</span>
                    <FilterOutlined aria-hidden="true" />
                </button>
            </Popover>
        );
    }

    const filter = (
        <>
            <Input
                type="search"
                prefix={<SearchOutlined aria-hidden="true" />}
                aria-label="搜索姓名或账号"
                placeholder="搜索姓名、账号"
                allowClear
                value={searchText}
                maxLength={128}
                onChange={(event) => setSearchText(event.target.value)}
                onPressEnter={() => list.search(searchText)}
                onClear={() => list.search('')}
            />
            <Space wrap>
                {hasFilter && (
                    <span>
                        筛选结果{' '}
                        <strong>
                            {pageNumber > 1 || hasNext ? '本页 ' : ''}
                            {result?.['items'].length ?? '—'}
                        </strong>{' '}
                        人
                    </span>
                )}
                <Button disabled={!hasFilter && !searchText} onClick={resetFilters}>
                    清空筛选
                </Button>
                {(mayCreate || mayAppoint) && (
                    <Button
                        type="primary"
                        style={mayCreate ? { minWidth: 124 } : undefined}
                        icon={<PlusOutlined />}
                        onClick={() => setDialog(mayCreate ? { mode: 'create' } : { mode: 'pick' })}
                    >
                        {mayCreate ? '生成账号' : '任命管理员'}
                    </Button>
                )}
            </Space>
        </>
    );
    return (
        <section className="admin-directory">
            <header className="admin-directory-heading">
                <small>ADMINISTRATORS</small>
                <h1>管理员管理</h1>
            </header>
            <section className="admin-directory-card roster-panel" aria-labelledby="admin-roster-title">
                <header className="admin-directory-card-heading">
                    <div>
                        <h2 id="admin-roster-title">管理员管理</h2>
                        {!hasFilter && <p>{count} 位管理员</p>}
                    </div>
                </header>
                <div className="admin-directory-toolbar roster-toolbar">{filter}</div>
                <FilterChips
                    items={[
                        [
                            '搜索',
                            query,
                            () => {
                                setSearchText('');
                                list.search('');
                            },
                        ],
                        [
                            '身份',
                            role ? roles[role as keyof typeof roles] : '',
                            () => {
                                setRole('');
                                list.resetPage();
                            },
                        ],
                        [
                            '状态',
                            status === 'active' ? '' : status === 'disabled' ? '已停用' : '全部状态',
                            () => {
                                setStatus('active');
                                list.resetPage();
                            },
                        ],
                    ]}
                />
                {error && (
                    <Alert type="error" showIcon title={error} action={<Button onClick={list.retry}>重试</Button>} />
                )}
                {!error && (
                    <div className="admin-directory-table-scroll">
                        <table className="admin-directory-table roster-table" aria-labelledby="admin-roster-title">
                            <thead>
                                <tr>
                                    {columns.map((column) => (
                                        <th key={column} scope="col">
                                            {filterHeader(column)}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {result?.['items'].length ? (
                                    result['items'].map(renderRow)
                                ) : (
                                    <tr>
                                        <td colSpan={columns.length} className="admin-directory-empty">
                                            {result ? '没有匹配的管理员账号' : <Spin aria-label="正在读取管理员账号" />}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
                <div className="admin-directory-pagination">
                    <Pagination
                        page={pageNumber}
                        hasNext={hasNext}
                        disabled={!result}
                        label="管理员分页"
                        onChange={list.changePage}
                    />
                </div>
            </section>
            {mayCreate && dialog?.mode === 'create' && (
                <CreateAccount close={() => setDialog(null)} refresh={list.retry} />
            )}
            {mayDisable && dialog?.mode === 'status' && (
                <AccountStatus row={dialog.row} close={() => setDialog(null)} refresh={list.retry} />
            )}
            {mayAppoint && dialog?.['mode'] === 'pick' && (
                <AppointmentPicker
                    close={() => setDialog(null)}
                    choose={(row) => setDialog({ mode: 'appoint', row })}
                />
            )}
            {((mayAppoint && dialog?.mode === 'appoint') || (mayAppoint && dialog?.mode === 'revoke')) && (
                <AccountCommands
                    mode={dialog['mode']}

                    rows={[dialog['row']]}
                    close={() => setDialog(null)}
                    refresh={() => {
                        list.resetPage();
                        list.retry();
                    }}
                />
            )}
            {(dialog?.['mode'] === 'detail' || dialog?.['mode'] === 'reset') && (
                <AccountDetail
                    key={dialog['id']}
                    kind="admin-accounts"
                    avatarFileId={dialog['id'] === actorId ? avatarFileId : null}
                    onChanged={list.retry}
                    startAtReset={dialog['mode'] === 'reset'}
                    endpoint={'/api/auth/admin-accounts/' + encodeURIComponent(dialog['id'])}
                    onClose={() => setDialog(null)}
                />
            )}
        </section>
    );
}

function AppointmentPicker({ close, choose }: { close: () => void; choose: (row: DirectoryRow) => void }) {
    const list = useDirectoryPage<DirectoryRow>('members');
    const { result, error, pageNumber, hasNext } = list;

    return (
        <Modal open width={900} title="任命管理员 · 选择成员" onCancel={close} footer={null}>
            <Input.Search
                aria-label="搜索候选成员"
                placeholder="搜索成员姓名或账号"
                maxLength={120}
                allowClear
                onSearch={list.search}
            />
            {error ? (
                <Alert type="error" title={error} action={<Button onClick={list.retry}>重试</Button>} />
            ) : !result ? (
                <Spin />
            ) : (
                <>
                    {result['items'].length ? (
                        <ul className="admin-appointment-candidates">
                            {result['items']
                                .filter((row) => row['account_id'])
                                .map((row) => (
                                    <li key={row['account_id']}>
                                        <span>
                                            {row['name']}（{row['username']}）
                                        </span>
                                        <Button
                                            onClick={() => choose(row)}
                                            aria-label={'选择 ' + row['name'] + ' ' + row['username']}
                                        >
                                            选择
                                        </Button>
                                    </li>
                                ))}
                        </ul>
                    ) : (
                        <p>没有匹配的成员</p>
                    )}
                    <Pagination page={pageNumber} hasNext={hasNext} label="候选成员分页" onChange={list.changePage} />
                </>
            )}
        </Modal>
    );
}
