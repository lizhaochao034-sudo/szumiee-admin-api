// 展示独立样例的助教名单和逐项管理操作。
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Modal, Select, Space, Table, Tag } from 'antd';
import { DirectoryHeading } from './DirectorySummary';
import { useAdminSession } from '../auth/session';
import { Pagination } from '../../shared/Pagination';
import { useLatestRead } from '../../shared/useLatestRead';
import { DemoAppointment, DemoAssignment } from './DemoTutorDialogs';
import { requestDemo } from './demoTutorApi';
import type { Assignment, Options, Term } from './demoTutorApi';
import './demo-tutors.css';

const pageSize = 20;
type Dialog =
    | { type: 'appoint' | 'add' }
    | { type: 'choose' | 'detail' | 'revoke'; term: Term }
    | { type: 'adjust'; assignment: Assignment };

// @param props 启动器提供的样例学员与分配选项。
// @returns 可写的独立助教验收界面。
export function DemoTeachingAssistantsPage({ options }: { options: Options }) {
    const admin = useAdminSession().identity.role === 'super_admin';
    const readDirectory = useLatestRead();
    const [terms, setTerms] = useState<Term[]>();
    const [error, setError] = useState('');
    const [query, setQuery] = useState('');
    const [status, setStatus] = useState<'active' | 'ended'>('active');
    const [page, setPage] = useState(1);
    const [dialog, setDialog] = useState<Dialog>();
    const [busy, setBusy] = useState(false);
    const [revokeError, setRevokeError] = useState('');
    const [revoked, setRevoked] = useState(false);
    const active = terms?.filter((row) => !row['ended']) ?? [];
    const schools = [...new Set(active.map((row) => row['school']).filter(Boolean))];
    const key = query.trim().toLowerCase();
    const filtered = (terms ?? []).filter(
        (row) =>
            row['ended'] === (status === 'ended') && (row['name'] + ' ' + row['account']).toLowerCase().includes(key),
    );
    const last = Math.max(1, Math.ceil(filtered.length / pageSize));
    const current = Math.min(page, last);

    const refresh = useCallback(
        () =>
            readDirectory(
                (signal) => requestDemo<{ items: Term[] }>('directory', 'GET', undefined, signal),
                (data) => {
                    setTerms(data['items']);
                    setError('');
                },
            ),
        [readDirectory],
    );
    const reload = useCallback(() => {
        void refresh().catch((error) => setError(error instanceof Error ? error.message : '助教名单读取失败'));
    }, [refresh]);

    useEffect(reload, [reload]);
    const close = () => setDialog(undefined);

    async function revoke(term: Term) {
        setBusy(true);
        setRevokeError('');
        try {
            if (!revoked) {
                await requestDemo('terms/' + term['term_id'] + '/revoke', 'POST');
                setRevoked(true);
            }
            if (await refresh()) close();
        } catch (error) {
            setRevokeError(error instanceof Error ? error.message : '取消助教失败');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="people-directory people-tutors tutor-directory">
            <DirectoryHeading code="TEACHING TEAM" title="助教管理" />
            <div className="people-metrics tutor-metrics">
                <section>
                    <span>助教总人数</span>
                    <strong>{terms ? active.length : '—'}</strong>
                    <small>人</small>
                    <div className="tutor-metric-categories">
                        <span>
                            深大协会助教{' '}
                            <b>
                                {terms
                                    ? active.filter((row) =>
                                          row['assignments'].some((item) => item['kind'] === 'association'),
                                      ).length
                                    : '—'}
                            </b>{' '}
                            人
                        </span>
                        <span>
                            卓工训练营助教{' '}
                            <b>
                                {terms
                                    ? active.filter((row) => row['assignments'].some((item) => item['kind'] === 'camp'))
                                          .length
                                    : '—'}
                            </b>{' '}
                            人
                        </span>
                    </div>
                </section>
                <section>
                    <span>助教来自</span>
                    <strong>{terms ? schools.length : '—'}</strong>
                    <small>所不同院校</small>
                    <p>{schools.join('、') || '—'}</p>
                </section>
            </div>
            <Card className="tutor-directory-card">
                <div className="tutor-toolbar">
                    <Input.Search
                        aria-label="搜索助教姓名、账号"
                        placeholder="搜索助教姓名、账号"
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setPage(1);
                        }}
                    />
                    <Select
                        aria-label="任期状态"
                        value={status}
                        options={[
                            { value: 'active', label: '在任' },
                            { value: 'ended', label: '历任' },
                        ]}
                        onChange={(value) => {
                            setStatus(value);
                            setPage(1);
                        }}
                    />
                    {admin && (
                        <Button disabled={!active.length} onClick={() => setDialog({ type: 'add' })}>
                            新增分配
                        </Button>
                    )}
                    {admin && (
                        <Button type="primary" onClick={() => setDialog({ type: 'appoint' })}>
                            ＋ 任命助教
                        </Button>
                    )}
                    <span className="tutor-count">
                        筛选结果 <strong>{terms ? filtered.length : '—'}</strong> 人
                    </span>
                    <Button
                        disabled={!query && status === 'active'}
                        onClick={() => {
                            setQuery('');
                            setStatus('active');
                            setPage(1);
                        }}
                    >
                        清空筛选
                    </Button>
                </div>
                {error && <Alert type="error" title={error} action={<Button onClick={reload}>重试</Button>} />}
                <Table<Term>
                    className="roster-table"
                    rowKey="term_id"
                    pagination={false}
                    loading={!terms && !error}
                    scroll={{ x: 850 }}
                    dataSource={filtered.slice((current - 1) * pageSize, current * pageSize)}
                    columns={[
                        {
                            title: '姓名／账号',
                            render: (_, row) => (
                                <div className="tutor-identity roster-identity">
                                    <span className="tutor-avatar">{row['name'].slice(-2)}</span>
                                    <span>
                                        <strong>{row['name']}</strong>
                                        <small>{row['account']}</small>
                                    </span>
                                </div>
                            ),
                        },
                        { title: '学校', dataIndex: 'school' },
                        { title: '部门', render: (_, row) => row['department'] || '未加入部门' },
                        { title: '年级', dataIndex: 'grade' },
                        {
                            title: '助教类型',
                            render: (_, row) => {
                                const kinds = [...new Set(row['assignments'].map((item) => item['kind']))];

                                if (row['ended']) return <Tag className="tutor-tag-neutral">任期已结束</Tag>;
                                if (!kinds.length) return <Tag className="tutor-tag-neutral">待分配</Tag>;
                                return (
                                    <Space wrap>
                                        {kinds.map((kind) => (
                                            <Tag key={kind} className={'tutor-tag-' + kind}>
                                                {kind === 'association' ? '协会助教' : '卓工训练营助教'}
                                            </Tag>
                                        ))}
                                    </Space>
                                );
                            },
                        },
                        {
                            title: '负责范围',
                            render: (_, row) =>
                                row['assignments'].length
                                    ? row['assignments'].map((item) => <div key={item['id']}>{item['label']}</div>)
                                    : row['ended']
                                      ? '—'
                                      : '待分配',
                        },
                        {
                            title: '操作',
                            render: (_, row) => (
                                <div className="tutor-row-actions">
                                    <Button type="link" onClick={() => setDialog({ type: 'detail', term: row })}>
                                        查看详情
                                    </Button>
                                    {admin && !row['ended'] && (
                                        <Button
                                            data-admin-remove
                                            type="link"
                                            danger
                                            onClick={() => {
                                                setRevoked(false);
                                                setRevokeError('');
                                                setDialog({ type: 'revoke', term: row });
                                            }}
                                        >
                                            取消助教
                                        </Button>
                                    )}
                                    {admin && !row['ended'] && row['assignments'].length > 0 && (
                                        <Button
                                            type="link"
                                            onClick={() =>
                                                setDialog(
                                                    row['assignments'].length === 1
                                                        ? { type: 'adjust', assignment: row['assignments'][0] }
                                                        : { type: 'choose', term: row },
                                                )
                                            }
                                        >
                                            调整
                                        </Button>
                                    )}
                                </div>
                            ),
                        },
                    ]}
                />
                <div className="tutor-footer">
                    <Pagination page={current} onChange={setPage} totalPages={last} label="助教分页" />
                </div>
            </Card>
            {dialog?.['type'] === 'appoint' && (
                <DemoAppointment members={options['members']} close={close} refresh={refresh} />
            )}
            {(dialog?.['type'] === 'add' || dialog?.['type'] === 'adjust') && (
                <DemoAssignment
                    options={options}
                    active={active}
                    assignment={dialog['type'] === 'adjust' ? dialog['assignment'] : undefined}
                    close={close}
                    refresh={refresh}
                />
            )}
            {dialog?.['type'] === 'choose' && (
                <Modal open title="选择要调整的分配" footer={null} onCancel={close}>
                    <Space orientation="vertical">
                        {dialog['term']['assignments'].map((item) => (
                            <Button key={item['id']} onClick={() => setDialog({ type: 'adjust', assignment: item })}>
                                {item['label']}
                            </Button>
                        ))}
                    </Space>
                </Modal>
            )}
            {dialog?.['type'] === 'detail' && (
                <Modal open title="助教详情" footer={null} onCancel={close}>
                    <p>
                        {dialog['term']['name']} · {dialog['term']['account']}
                    </p>
                    <p>
                        {dialog['term']['school']} · {dialog['term']['department'] || '未加入部门'}
                    </p>
                    <p>
                        {dialog['term']['ended']
                            ? '任期已结束'
                            : dialog['term']['assignments'].map((item) => item['label']).join('、') || '待分配'}
                    </p>
                </Modal>
            )}
            {dialog?.['type'] === 'revoke' && (
                <Modal
                    open
                    title="取消助教"
                    onCancel={busy ? undefined : close}
                    closable={!busy}
                    maskClosable={!busy}
                    keyboard={!busy}
                    confirmLoading={busy}
                    cancelButtonProps={{ disabled: busy }}
                    cancelText="返回"
                    okButtonProps={{ className: revoked ? undefined : 'admin-remove-solid' }}
                    okText={revoked ? '重试回读' : '确认取消助教'}
                    onOk={() => void revoke(dialog['term'])}
                >
                    <p>结束 {dialog['term']['name']} 的助教任期，并解除其分配。</p>
                    {revokeError && <Alert type="error" title={revokeError} />}
                </Modal>
            )}
        </div>
    );
}
