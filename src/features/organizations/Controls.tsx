// 提供带确认的组织变更、真实成员选择及读写反馈。
import { useState, useRef } from 'react';
import { Alert, Button, Modal, Select } from 'antd';
import { Pagination } from '../../shared/Pagination';
import { requestData, useOffsetPagination, useResource } from './data';
import type { Member, Page } from './data';

// 只从服务端成员候选选择稳定账号。
// @param props 当前对象及选择回调。
// @returns 可检索成员选择器。
export function MemberPicker(props: { value: string; change: (id: string) => void }) {
    const [q, setQuery] = useState('');
    const { page, offset, changePage, resetPage } = useOffsetPagination();
    const params = new URLSearchParams({ q, limit: '50', offset: String(offset) });
    const { data, error } = useResource<Page<Member>>('members?' + params, 0);
    const nextOffset = data?.['next_offset'];

    function searchMembers(value: string) {
        setQuery(value);
        resetPage();
    }

    return (
        <div>
            <label>
                目标成员
                <Select
                    aria-label="目标成员"
                    style={{ minWidth: 220 }}
                    showSearch={{ onSearch: searchMembers, filterOption: false }}
                    value={props['value'] || undefined}
                    onChange={props['change']}
                    placeholder="按姓名或账号搜索"
                    loading={!data && !error}
                    notFoundContent={error || '暂无匹配成员'}
                    options={data?.['items'].map((member) => ({
                        value: member['account_id'],
                        label: (member['name'] || '未填写') + ' · ' + member['account_id'],
                    }))}
                />
            </label>
            {(page > 1 || nextOffset != null) && (
                <Pagination
                    label="目标成员分页"
                    page={page}
                    onChange={(target) => changePage(target, nextOffset)}
                    hasNext={nextOffset != null}
                    disabled={!data && !error}
                />
            )}
        </div>
    );
}

// 提交前展示业务摘要，失败保留草稿，版本冲突由操作者重新回读。
// @param props 目标、版本化请求和成功回读入口。
// @returns 写操作及回执。
export function ChangeButton(props: {
    destructive?: boolean;
    label: string;
    summary: string;
    path: string;
    method?: string;
    body: unknown;
    disabled?: boolean;
    refresh: () => void;
    onSaved?: (result: Record<string, unknown>) => void;
}) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const lock = useRef(false);
    async function submitChange() {
        if (lock.current || props.disabled) return;
        lock.current = true;
        setBusy(true);
        try {
            const result = await requestData<Record<string, unknown>>(props.path, {
                method: props.method || 'POST',
                body: JSON.stringify(props.body),
            });
            props.onSaved?.(result);
            setOpen(false);
            props.refresh();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '操作结果未知，请先回读');
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }
    return (
        <>
            <Button
                data-admin-remove={props.destructive}
                disabled={props.disabled}
                onClick={() => {
                    setError('');
                    setOpen(true);
                }}
            >
                {props.label}
            </Button>
            <Modal
                title={props.label}
                open={open}
                cancelText="取消"
                okText="确认提交"
                confirmLoading={busy}
                okButtonProps={{
                    className: props.destructive ? 'admin-remove-solid' : undefined,
                    disabled: Boolean(error) || props.disabled,
                }}
                onOk={submitChange}
                onCancel={() => {
                    if (!busy) setOpen(false);
                }}
            >
                <p>{props.summary}</p>
                {error && (
                    <Alert
                        type="error"
                        title={error}
                        action={
                            <Button
                                onClick={() => {
                                    setOpen(false);
                                    props.refresh();
                                }}
                            >
                                重新读取
                            </Button>
                        }
                    />
                )}
            </Modal>
        </>
    );
}

// 通过正式接口查看选中成员的档案。
// @param props 组织或任期中的真实成员标识。
// @returns 可按需打开的档案弹窗。
export function MemberInfo(props: { id: string; name: string }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button type="link" onClick={() => setOpen(true)}>
                {props.name || props.id}
            </Button>
            {open && (
                <Modal title="成员档案" open onCancel={() => setOpen(false)} footer={null}>
                    <MemberProfile id={props.id} />
                </Modal>
            )}
        </>
    );
}

function MemberProfile({ id }: { id: string }) {
    const [version, refresh] = useState(0);
    const { data, error } = useResource<Member>('members/' + encodeURIComponent(id), version);
    if (error) return <Alert title={error} action={<Button onClick={() => refresh(version + 1)}>重试</Button>} />;
    if (!data) return <p>正在读取档案…</p>;
    return (
        <p>
            {data.name || '未填写姓名'} · {data.account_id} · {data.school || '未填写院校'}
        </p>
    );
}
