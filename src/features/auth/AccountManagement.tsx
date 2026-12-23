// 维护成员、管理员目录和一次性密码重置。
import { FilterOutlined, SearchOutlined } from '@ant-design/icons';
import { generatePath, Link } from 'react-router';
import { learningStudentPath } from '../../app/navigation';
import { Pagination } from '../../shared/Pagination';
import './member-directory.css';
import { DirectoryHeading, DirectorySummary } from '../organizations/DirectorySummary';
import { AccountCommands, type DirectoryRow } from './AccountCommands';
import { MemberImport } from './MemberImport';
import { AdminDirectory } from './AdminDirectory';
import { MemberDetailDialog } from './MemberDetailDialog';
import { requestAccount } from './accountRequests';
import { Alert, Button, Card, Input, Popover, Select, Space, Table, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { useAdminSession } from './session';

const roleNames: Record<string, string> = {
    student: '学员',
    lecturer: '讲师',
    ta: '助教',
    department_officer: '部门干事',
    department_head: '部长',
    camp_leader: '组长',
};
const trainingNames: Record<string, string> = { active: '正在培训', withdrawn: '退出培训' };
const associationNames: Record<string, string> = {
    in_association: '在会',
    withdrawn: '已退会',
    graduated: '已毕业',
    non_association: '非协会成员',
};

function displayField(value?: string | null) {
    return value || '暂无记录';
}

function renderTrainingStatus(value?: string | null) {
    const tone = value === 'active' ? 'active' : value === 'withdrawn' ? 'withdrawn' : 'neutral';
    const label = value ? trainingNames[value] || value : '暂无记录';

    return (
        <span className="member-pill roster-training" data-tone={tone}>
            {label}
        </span>
    );
}

export type AccountKind = 'members' | 'admin-accounts';
type Account = DirectoryRow;
type AccountPage = { items: Account[]; next_offset: number | null; matched_count?: number | null };
const pageSize = 20;
const memberConditions: { key: string; label: string; choices?: Record<string, string> }[] = [
    { key: 'q', label: '搜索' },
    { key: 'school', label: '学校' },
    { key: 'grade', label: '年级' },
    { key: 'department', label: '部门' },
    { key: 'identity', label: '身份', choices: roleNames },
    { key: 'association_status', label: '协会状态', choices: associationNames },
    { key: 'training_status', label: '培训状态', choices: trainingNames },
];

// 按路由展示成员目录或后台管理员目录。
// @param kind 当前目录对应成员或后台账号。
// @returns 账号列表与维护对话框。
export function AccountManagement({ kind }: { kind: AccountKind }) {
    return kind === 'admin-accounts' ? <AdminDirectory /> : <MemberDirectory />;
}

// 加载可搜索的成员目录，打开所选成员详情。
function MemberDirectory() {
    const { identity } = useAdminSession();
    const hasBusinessAccess = identity.write_capabilities?.['business_admin'] === true;
    const mayWrite = hasBusinessAccess && identity.write_capabilities?.['member_write'] === true;
    const initial = new URLSearchParams(window.location.search);
    const [filters, setFilters] = useState<Record<string, string>>(() => {
        const active: Record<string, string> = {};
        for (const { key } of memberConditions) {
            if (key === 'q') continue;
            if (initial.get(key)) active[key] = initial.get(key)!;
        }
        return active;
    });
    const [query, setQuery] = useState({ text: '', page: 1, offset: 0 });
    const [offsets, setOffsets] = useState<number[]>([0]);
    const [result, setResult] = useState<AccountPage | null>(null);
    const [listError, setListError] = useState('');
    const [selected, setSelected] = useState(initial.get('member_id'));
    const [startAtReset, setStartAtReset] = useState(false);
    const [searchInput, setSearchInput] = useState('');
    const [checked, setChecked] = useState<Account[]>([]);
    const [metricVersion, setMetricVersion] = useState(0);
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [directoryOptions, setDirectoryOptions] = useState<Record<string, string[]>>();
    const [optionsError, setOptionsError] = useState(false);
    const [importing, setImporting] = useState(false);
    const [command, setCommand] = useState<{
        mode: 'appoint' | 'training';
        rows: Account[];
    } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const params = new URLSearchParams({
            q: query.text,
            offset: String(query.offset),
            limit: String(pageSize),
        });
        for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
        requestAccount<AccountPage>('members?' + params, 'GET', undefined, controller.signal)
            .then((data) => {
                if (!controller.signal.aborted) setResult(data);
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setListError(String(reason));
            });
        return () => controller.abort();
    }, [query, filters]);

    function search(text: string, page: number) {
        // 新页使用服务端返回的偏移量，已访问的页使用本次查询记录的偏移量。
        const offset = page === query['page'] + 1 ? result?.['next_offset'] : offsets[page - 1];

        if (offset == null) return;
        setOffsets([...offsets.slice(0, page - 1), offset]);
        setListError('');
        setResult(null);
        setChecked([]);
        setQuery({ text, page, offset });
    }

    function filterBy(key: string, value: string) {
        setFilters((current) => ({ ...current, [key]: value }));
        search(query.text, 1);
    }

    const activeConditions = memberConditions.flatMap(({ key, label, choices }) => {
        const value = key === 'q' ? query.text : filters[key];
        return value ? [{ key, text: label + '：' + (choices?.[value] ?? value) }] : [];
    });

    function removeCondition(key: string) {
        if (key === 'q') {
            setSearchInput('');
            search('', 1);
        } else {
            filterBy(key, '');
        }
    }

    // 从未筛选的目录提取选项，避免当前页或已选条件限制其他列。
    useEffect(() => {
        if (!optionsOpen || directoryOptions) return;
        const controller = new AbortController();
        const { signal } = controller;
        async function loadOptions() {
            const values = { school: new Set<string>(), grade: new Set<string>(), department: new Set<string>() };
            let offset = 0;
            while (!signal.aborted) {
                const page = await requestAccount<AccountPage>(
                    'members?limit=100&offset=' + offset,
                    'GET',
                    undefined,
                    signal,
                );
                for (const row of page.items) {
                    if (row.school) values.school.add(row.school);
                    if (row.grade) values.grade.add(row.grade);
                    if (row.department) values.department.add(row.department);
                    row.camp_departments?.forEach((department) => values.department.add(department));
                }
                if (page.next_offset == null) break;
                if (page.next_offset <= offset) throw new Error('成员分页异常');
                offset = page.next_offset;
            }
            if (!signal.aborted) {
                setDirectoryOptions(
                    Object.fromEntries(
                        Object.entries(values).map(([field, items]) => [
                            field,
                            Array.from(items).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })),
                        ]),
                    ),
                );
            }
        }
        void loadOptions().catch(() => {
            if (!signal.aborted) {
                setOptionsError(true);
                setOptionsOpen(false);
            }
        });
        return () => controller.abort();
    }, [optionsOpen, directoryOptions]);

    function filterHeader(label: string, key: string, choices?: Record<string, string>) {
        const options = choices
            ? Object.entries(choices).map(([value, text]) => ({ value, label: text }))
            : (directoryOptions?.[key] ?? []).map((value) => ({ value, label: value }));
        const loading = !choices && !directoryOptions && !optionsError;
        const control =
            !choices && optionsError ? (
                <Button
                    onClick={() => {
                        setOptionsError(false);
                        setOptionsOpen(true);
                    }}
                >
                    重新加载{label}
                </Button>
            ) : (
                <Select
                    aria-label={label + '筛选'}
                    showSearch={{
                        filterOption: (input, option) => {
                            const normalize = (text: string) => text.replace(/\s+/g, '').toLowerCase();
                            const term = key === 'grade' ? input.replace(/级$/, '') : input;
                            return normalize(String(option?.label ?? '')).includes(normalize(term));
                        },
                    }}
                    loading={loading}
                    notFoundContent={loading ? '加载中…' : '暂无匹配项'}
                    allowClear
                    placeholder="全部"
                    value={filters[key] || undefined}
                    style={{ width: 220 }}
                    options={options}
                    onChange={(value) => filterBy(key, value || '')}
                />
            );

        return (
            <Popover
                trigger="click"
                content={control}
                onOpenChange={(open) => {
                    if (open && !choices) {
                        setOptionsError(false);
                        setOptionsOpen(true);
                    }
                }}
            >
                <button
                    className="member-column-filter"
                    type="button"
                    aria-label={label + '筛选'}
                    aria-pressed={key ? Boolean(filters[key]) : undefined}
                >
                    <span>{label}</span>
                    <FilterOutlined aria-hidden="true" />
                </button>
            </Popover>
        );
    }

    const refresh = () => {
        setDirectoryOptions(undefined);
        setOptionsOpen(false);
        setMetricVersion((value) => value + 1);
        setListError('');
        setChecked([]);
        setResult(null);
        setQuery({ ...query });
    };
    if (importing) {
        return <MemberImport close={() => setImporting(false)} refresh={refresh} />;
    }

    return (
        <div className="people-directory people-members">
            <DirectoryHeading code="MEMBER DIRECTORY" title="成员管理">
                {hasBusinessAccess && (
                    <Button type="primary" onClick={() => setImporting(true)}>
                        ＋ 生成账号
                    </Button>
                )}
            </DirectoryHeading>
            <DirectorySummary version={metricVersion} />
            <Card className="member-list-card roster-panel">
                <Space orientation="vertical" style={{ width: '100%' }}>
                    <div className="member-list-toolbar roster-toolbar">
                        <div role="search" className="member-list-search">
                            <Input
                                type="search"
                                onPressEnter={(event) => {
                                    event.preventDefault();
                                    search(searchInput.trim(), 1);
                                }}
                                aria-label="搜索姓名或账号"
                                placeholder="搜索姓名、账号"
                                prefix={<SearchOutlined aria-hidden="true" />}
                                maxLength={120}
                                allowClear
                                value={searchInput}
                                onChange={(event) => setSearchInput(event.target.value)}
                                onClear={() => search('', 1)}
                            />
                        </div>
                        <div className="member-list-controls">
                            <span className="member-list-count" role="status">
                                {result && result['matched_count'] == null ? (
                                    <>
                                        本页 <strong>{result['items'].length}</strong> 人 · 筛选总数暂缺
                                    </>
                                ) : (
                                    <>
                                        筛选结果 <strong>{result?.['matched_count'] ?? '—'}</strong> 人
                                    </>
                                )}
                            </span>
                            <Button
                                onClick={() => {
                                    setSearchInput('');
                                    setFilters({});
                                    search('', 1);
                                }}
                            >
                                清空筛选
                            </Button>
                        </div>
                    </div>
                    {activeConditions.length > 0 && (
                        <div className="member-active-filters" role="group" aria-label="当前筛选条件">
                            {activeConditions.map(({ key, text }) => (
                                <Tag
                                    key={key}
                                    closable={{ 'aria-label': '移除' + text }}
                                    onClose={(event) => {
                                        event.preventDefault();
                                        removeCondition(key);
                                    }}
                                >
                                    {text}
                                </Tag>
                            ))}
                        </div>
                    )}
                    {initial.get('range') === 'association' && (
                        <Alert
                            type="info"
                            title="协会活跃范围暂缺精确查询，以下显示成员目录；可按院校、身份及培训状态查询。"
                        />
                    )}
                    {mayWrite && checked.length > 0 && (
                        <Space>
                            已选 {checked.length} 人
                            <Button onClick={() => setCommand({ mode: 'training', rows: checked })}>
                                批量调整培训状态
                            </Button>
                        </Space>
                    )}
                    {listError ? (
                        <Alert
                            type="error"
                            showIcon
                            title={listError}
                            action={<Button onClick={() => search(query.text, query.page)}>重试</Button>}
                        />
                    ) : (
                        <Table<Account>
                            className="roster-table"
                            rowKey={(account) => account.account_id ?? ''}
                            rowSelection={
                                mayWrite
                                    ? {
                                          selectedRowKeys: checked.map((row) => row.account_id!),
                                          onChange: (_, rows) => setChecked(rows),
                                      }
                                    : undefined
                            }
                            scroll={{ x: 1344 }}
                            tableLayout="fixed"
                            loading={!result}
                            dataSource={result?.items ?? []}
                            pagination={false}
                            columns={[
                                {
                                    title: '姓名／账号',
                                    width: 220,
                                    render: (_: unknown, item: Account) => (
                                        <div className="people-identity roster-identity">
                                            <i aria-hidden="true">{item['name']?.slice(-2)}</i>
                                            <div>
                                                {item['name']}
                                                <br />
                                                <small>{item['username']}</small>
                                            </div>
                                        </div>
                                    ),
                                },
                                {
                                    title: filterHeader('学校', 'school'),
                                    width: 150,
                                    dataIndex: 'school',
                                    render: displayField,
                                },
                                {
                                    title: filterHeader('年级', 'grade'),
                                    width: 110,
                                    dataIndex: 'grade',
                                    render: displayField,
                                },
                                {
                                    title: filterHeader('部门', 'department'),
                                    width: 180,
                                    dataIndex: 'department',
                                    render: displayField,
                                },
                                {
                                    title: filterHeader('身份', 'identity', roleNames),
                                    width: 140,
                                    render: (_: unknown, item: Account) =>
                                        item['roles']?.length ? (
                                            <div className="member-role-tags roster-tags">
                                                {item['roles'].map((role) => (
                                                    <span className="member-pill" key={role}>
                                                        {roleNames[role] || role}
                                                    </span>
                                                ))}
                                            </div>
                                        ) : (
                                            '暂无记录'
                                        ),
                                },
                                {
                                    title: filterHeader('协会状态', 'association_status', associationNames),
                                    width: 150,
                                    render: (_: unknown, item: Account) => (
                                        <span
                                            className="member-pill"
                                            data-tone={
                                                item['association_status'] === 'in_association'
                                                    ? 'active'
                                                    : item['association_status'] === 'non_association'
                                                      ? 'neutral'
                                                      : 'withdrawn'
                                            }
                                        >
                                            {associationNames[item['association_status'] || ''] || '暂无记录'}
                                        </span>
                                    ),
                                },
                                {
                                    title: filterHeader('培训状态', 'training_status', trainingNames),
                                    width: 160,
                                    dataIndex: 'training_status',
                                    render: renderTrainingStatus,
                                },
                                {
                                    title: '操作',
                                    width: 190,
                                    render: (_, account) => {
                                        const id = account['account_id'];

                                        function openDetail(reset = false) {
                                            setStartAtReset(reset);
                                            setSelected(id ?? null);
                                        }

                                        return id ? (
                                            <div className="member-row-actions roster-actions">
                                                <Button type="link" onClick={() => openDetail()}>
                                                    查看详情
                                                </Button>
                                                <Link
                                                    to={generatePath(learningStudentPath, {
                                                        studentId: encodeURIComponent(id),
                                                    })}
                                                >
                                                    学习详情
                                                </Link>
                                                <Button type="link" onClick={() => openDetail(true)}>
                                                    重置密码
                                                </Button>
                                            </div>
                                        ) : null;
                                    },
                                },
                            ]}
                        />
                    )}
                    <div className="member-pagination">
                        <Pagination
                            page={query['page']}
                            hasNext={result?.['next_offset'] != null}
                            disabled={!result}
                            label="成员分页"
                            onChange={(page) => search(query['text'], page)}
                        />
                    </div>
                </Space>
                {command && <AccountCommands {...command} close={() => setCommand(null)} refresh={refresh} />}
                {selected && (
                    <MemberDetailDialog
                        accountId={selected}
                        startAtReset={startAtReset}
                        onClose={() => setSelected(null)}
                        onChanged={refresh}
                    />
                )}
            </Card>
        </div>
    );
}
