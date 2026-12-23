import { FilterChips } from '../../shared/RosterControls';
import FilterSelect from '../../shared/FilterSelect';
import { usePagedRows, choices } from '../../shared/usePagedRows';
// 展示训练营概况、可筛选的成员名单及集中组长维护。
import { ArrowLeftOutlined, SearchOutlined, FilterOutlined } from '@ant-design/icons';
import { useState } from 'react';
import { Alert, Button, Card, Checkbox, Input, Space, Table, Popover } from 'antd';
import { Pagination } from '../../shared/Pagination';
import { MemberDetailDialog } from '../auth/MemberDetailDialog';
import { useAdminSession } from '../auth/session';
import { ChangeButton } from './Controls';
import { CampLeaderDialog } from './CampLeaderDialog';
import { DirectoryHeading } from './DirectorySummary';
import { useResource } from './data';
import type { Detail, Group, Member } from './data';

const roles = { leader: '组长', student: '卓工营学员' };
const training = { active: '正在培训', withdrawn: '退出培训' };
type Props = { id: string; version: number; refresh: () => void; back: () => void };

// @param props 当前期次、回退与回读回调。
// @returns 训练营摘要、组长区及当前名单页。
export function CampDetail({ id, version, refresh, back }: Props) {
    const admin = useAdminSession().identity.write_capabilities?.['member_write'] === true;
    const [filters, setFilters] = useState<Record<string, string>>({});
    const [account, openMember] = useState('');
    const [page, changePage] = useState(1);
    const offset = (page - 1) * 20;
    const resetPage = () => changePage(1);
    const path = 'organizations/' + encodeURIComponent(id);
    const params = new URLSearchParams({ offset: String(offset), limit: '20', ...filters });
    const { data: summary } = useResource<Detail>(path + '?limit=1', version);
    const { data, error } = useResource<Detail>(path + '?' + params, version);
    const overview = data ?? summary;
    const nextOffset = data?.members.next_offset;

    function filter(key: string, value: string) {
        const next = { ...filters };
        if (value) next[key] = value;
        else delete next[key];
        setFilters(next);
        resetPage();
    }

    const directory = usePagedRows<Member>(path, version, true);
    function columnFilter(title: string, key: string, options?: Record<string, string>) {
        const disabled = key === 'camp_role' && !overview?.groups;
        return (
            <Popover
                trigger="click"
                destroyOnHidden
                content={
                    directory.error && !options ? (
                        <span>{directory.error}</span>
                    ) : (
                        <FilterSelect
                            label={title}
                            disabled={disabled}
                            loading={!options && !directory.rows}
                            value={filters[key]}
                            change={(v) => filter(key, v)}
                            options={
                                options
                                    ? Object.entries(options).map(([value, label]) => ({ value, label }))
                                    : choices(
                                          (directory.rows ?? []).map((m) => (key === 'school' ? m.school : m.grade)),
                                      )
                            }
                        />
                    )
                }
            >
                <button
                    type="button"
                    className="department-filter-trigger roster-filter-trigger"
                    aria-pressed={!!filters[key]}
                    disabled={disabled}
                >
                    {title}
                    <FilterOutlined />
                </button>
            </Popover>
        );
    }
    return (
        <div className="department-directory department-detail">
            <div className="department-detail-heading">
                <DirectoryHeading code="SUMMER TRAINING CAMP" title={overview?.name ?? '卓工训练营'} />
                <Button data-admin-back="" onClick={back}>
                    <ArrowLeftOutlined /> 全部部门
                </Button>
            </div>
            {error && <Alert type="error" title={error} action={<Button onClick={refresh}>重试</Button>} />}
            {overview && (
                <section className="department-camp-detail-grid">
                    <Card title="训练营概况">
                        <p>成员总数 {overview.member_count} 人</p>
                        <p>在训人数 {overview.active_count ?? '—'} 人</p>
                        <p>参与学校 {overview.school_count ?? '—'} 所</p>
                    </Card>
                    <CampLeaders
                        key={version}
                        groups={overview.groups}
                        year={overview.camp_year!}
                        editable={admin}
                        refresh={refresh}
                        openMember={openMember}
                    />
                </section>
            )}
            <section className="department-detail-card roster-panel camp-roster" aria-label="训练营成员名单">
                <h3>训练营成员名单</h3>
                <div className="department-detail-toolbar roster-toolbar">
                    <Input
                        prefix={<SearchOutlined />}
                        aria-label="搜索训练营成员"
                        placeholder="搜索姓名、账号"
                        maxLength={120}
                        value={filters.q ?? ''}
                        onChange={(e) => filter('q', e.target.value)}
                        allowClear
                    />
                    <span role="status" className="department-detail-matches">
                        筛选结果 <strong>{data?.matched_count ?? '—'}</strong> 人
                    </span>
                    <Button
                        size="small"
                        disabled={!Object.keys(filters).length}
                        onClick={() => {
                            setFilters({});
                            resetPage();
                        }}
                    >
                        清空筛选
                    </Button>
                </div>
                <FilterChips
                    items={[
                        ['搜索', filters.q, () => filter('q', '')],
                        ['学校', filters.school, () => filter('school', '')],
                        ['年级', filters.grade, () => filter('grade', '')],
                        ['身份', roles[filters.camp_role as keyof typeof roles], () => filter('camp_role', '')],
                        [
                            '培训状态',
                            training[filters.training_status as keyof typeof training],
                            () => filter('training_status', ''),
                        ],
                    ]}
                />
                <Table<Member>
                    className="roster-table"
                    rowKey="account_id"
                    pagination={false}
                    scroll={{ x: 800 }}
                    loading={!data && !error}
                    dataSource={data?.members.items ?? []}
                    columns={[
                        {
                            title: '姓名／账号',
                            width: '24%',
                            render: (_, row) => (
                                <div className="department-member-identity roster-identity">
                                    <span className="department-avatar" aria-hidden>
                                        {Array.from(row.name || row.username || row.account_id)
                                            .slice(-2)
                                            .join('')}
                                    </span>
                                    <span>
                                        {row.name || '—'}
                                        <small>{row.username || row.account_id}</small>
                                    </span>
                                </div>
                            ),
                        },
                        { title: columnFilter('学校', 'school'), dataIndex: 'school' },
                        { title: columnFilter('年级', 'grade'), dataIndex: 'grade' },
                        {
                            title: columnFilter('身份', 'camp_role', roles),
                            render: (_, row) =>
                                row.camp_role ? <span className="member-pill">{roles[row.camp_role]}</span> : '—',
                        },
                        {
                            title: columnFilter('培训状态', 'training_status', training),
                            render: (_, row) =>
                                row.training_status ? (
                                    <span className="member-pill roster-training" data-tone={row.training_status}>
                                        {training[row.training_status]}
                                    </span>
                                ) : (
                                    '—'
                                ),
                        },
                        {
                            title: '操作',
                            render: (_, row) => (
                                <Button type="link" onClick={() => openMember(row.account_id)}>
                                    成员详情
                                </Button>
                            ),
                        },
                    ]}
                />
                <footer className="department-members-footer">
                    <span>共 {data?.matched_count ?? '—'} 位成员 · 每页 20 人</span>
                    <Pagination
                        label="组织名单分页"
                        page={page}
                        hasNext={nextOffset != null}
                        totalPages={
                            data?.matched_count != null ? Math.max(1, Math.ceil(data.matched_count / 20)) : undefined
                        }
                        onChange={(target) => changePage(target)}
                        disabled={!data && !error}
                    />
                </footer>
            </section>
            {account && <MemberDetailDialog accountId={account} onClose={() => openMember('')} onChanged={refresh} />}
        </div>
    );
}

function leaderLabel(group: Group) {
    return group.leader_name || group.leader_username || group.leader_account_id || '尚未任命';
}

function CampLeaders({
    groups,
    year,
    editable,
    refresh,
    openMember,
}: {
    groups: Group[] | null;
    year: number;
    editable: boolean;
    refresh: () => void;
    openMember: (id: string) => void;
}) {
    const [search, setSearch] = useState('');
    const [selected, setSelected] = useState<Map<string, number>>(() => new Map());
    const [manage, setManage] = useState(false);
    const active = groups?.filter((group) => group.leader_account_id) ?? [];
    const matches = active.filter((group) =>
        [leaderLabel(group), group.leader_username, group.leader_account_id]
            .join(' ')
            .toLowerCase()
            .includes(search.trim().toLowerCase()),
    );
    const path = 'camps/' + year + '/leader-changes';
    const selectedGroups = active.filter(isSelected);
    const visibleSelectedCount = matches.filter(isSelected).length;

    function isSelected(group: Group) {
        return selected.get(group['group_id']) === group['revision'];
    }

    function selectGroups(targets: Group[], checked: boolean) {
        setSelected((previous) => {
            const next = new Map(previous);

            for (const group of targets) {
                const id = group['group_id'];

                if (checked) next.set(id, group['revision']);
                else next.delete(id);
            }

            return next;
        });
    }

    const change = (group: Group, id: string | null) => ({
        group_id: group.group_id,
        expected_revision: group.revision,
        leader_account_id: id,
    });
    const selectedLabel = selectedGroups.map(leaderLabel).join('、');

    return (
        <Card title={'现任组长 · ' + (groups ? active.length + ' 人' : '暂不可用')}>
            {!groups ? (
                <p>分组数据源暂不可用</p>
            ) : (
                <>
                    <Input
                        aria-label="搜索现任组长"
                        placeholder="搜索组长姓名、账号"
                        value={search}
                        allowClear
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    {editable && (
                        <Space wrap>
                            <Checkbox
                                checked={matches.length > 0 && visibleSelectedCount === matches.length}
                                indeterminate={visibleSelectedCount > 0 && visibleSelectedCount < matches.length}
                                disabled={!matches.length}
                                onChange={(event) => selectGroups(matches, event.target.checked)}
                            >
                                全选当前搜索结果
                            </Checkbox>
                            <span role="status">已选 {selectedGroups.length} 位组长</span>
                            <Button type="link" disabled={!selected.size} onClick={() => setSelected(new Map())}>
                                清空所选组长
                            </Button>
                        </Space>
                    )}
                    <ul className="department-camp-leaders">
                        {matches.map((group) => (
                            <li key={group.group_id}>
                                {editable && (
                                    <Checkbox
                                        aria-label={'选择 ' + leaderLabel(group)}
                                        checked={isSelected(group)}
                                        onChange={(event) => selectGroups([group], event.target.checked)}
                                    />
                                )}
                                <Button type="link" onClick={() => openMember(group.leader_account_id!)}>
                                    {leaderLabel(group)}
                                </Button>
                                <span>
                                    {group.leader_username} · {group.name}
                                </span>
                                {editable && (
                                    <ChangeButton
                                        destructive
                                        label="撤销"
                                        path={path}
                                        refresh={refresh}
                                        body={{ changes: [change(group, null)] }}
                                        summary={
                                            leaderLabel(group) + ' · 撤销后剩余 ' + (active.length - 1) + ' 位组长'
                                        }
                                    />
                                )}
                            </li>
                        ))}
                    </ul>
                    {!matches.length && <p>{search ? '无匹配组长' : '暂无组长'}</p>}
                    {editable && (
                        <Space wrap>
                            <Button disabled={!groups.length} onClick={() => setManage(true)}>
                                新增 / 管理组长
                            </Button>
                            <ChangeButton
                                destructive
                                label="批量撤销组长"
                                path={path}
                                disabled={!selectedGroups.length || selectedGroups.length > 100}
                                body={{ changes: selectedGroups.map((group) => change(group, null)) }}
                                refresh={refresh}
                                summary={
                                    selectedLabel +
                                    ' · 撤销后剩余 ' +
                                    (active.length - selectedGroups.length) +
                                    ' 位组长'
                                }
                            />
                        </Space>
                    )}
                </>
            )}
            {manage && groups && (
                <CampLeaderDialog groups={groups} year={year} refresh={refresh} close={() => setManage(false)} />
            )}
        </Card>
    );
}
