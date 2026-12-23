// 展示部门摘要、按部门范围筛选的成员名单及上下文授权入口。
import { FilterChips } from '../../shared/RosterControls';
import { useState } from 'react';
import { Alert, Button, Input, Popover, Select } from 'antd';
import { ArrowLeftOutlined, FilterOutlined, SearchOutlined } from '@ant-design/icons';
import { MemberDetailDialog } from '../auth/MemberDetailDialog';
import { useAdminSession } from '../auth/session';
import { Pagination } from '../../shared/Pagination';
import { DepartmentChangeDialog, type DepartmentAction } from './DepartmentChangeDialog';
import { DirectoryHeading } from './DirectorySummary';
import { GROUPS, getDepartmentTitles, useDepartmentRoster } from './departmentRoster';
import { useResource, type Detail, type Member } from './data';

const PAGE_SIZE = 20;
const MAX_OFFSET = 1_000_000;
const NO_DEPARTMENT_DUTY = '无其他部门职务';
type Props = { id: string; version: number; refresh: () => void; back: () => void };
type Filters = { query: string; school?: string; grade?: string; role?: string; duty?: string };

function filterMembers(members: Member[], filters: Filters, detail: Detail) {
    const query = filters.query.trim().toLowerCase();

    return members.filter((member) => {
        const identity = [member.name, member.username, member.account_id].join(' ').toLowerCase();
        const hasSchool = !filters.school || member['school'] === filters.school;
        const hasGrade = !filters.grade || member['grade']?.trim() === filters.grade;
        const hasRole = !filters.role || getDepartmentTitles(member, detail['name']).includes(filters.role);

        return (
            identity.includes(query) &&
            hasSchool &&
            hasGrade &&
            hasRole &&
            (!filters.duty || getDutyLabels(member).includes(filters.duty))
        );
    });
}

function getDutyLabels(member: Member): string[] {
    const duties = member['duties'];

    return Array.isArray(duties) ? (duties.length ? duties : [NO_DEPARTMENT_DUTY]) : [];
}

// @param props 部门 ID、目录回退及查询版本管理。
// @returns 部门摘要与每页 20 人的成员列表。
export function DepartmentDetail({ id, version, refresh, back }: Props) {
    const isAdmin = useAdminSession().identity.write_capabilities?.['member_write'] === true;
    const path = 'organizations/' + encodeURIComponent(id);
    const { data: detail, error } = useResource<Detail>(path + '?offset=0&limit=' + PAGE_SIZE, version);
    const { data: roster, error: rosterError } = useDepartmentRoster(path, detail);
    const [filters, setFilters] = useState<Filters>({ query: '' });
    const [requestedPage, setPage] = useState(1);
    const [account, setAccount] = useState('');
    const [action, setAction] = useState<DepartmentAction>();
    const [notice, setNotice] = useState('');
    const hasFilters = Boolean(filters.query.trim() || filters.school || filters.grade || filters.role || filters.duty);
    const matched = hasFilters && detail && roster ? filterMembers(roster, filters, detail) : undefined;
    const count = hasFilters ? matched?.length : detail?.['member_count'];
    const totalPages = Math.max(1, Math.min(Math.ceil((count ?? 0) / PAGE_SIZE), MAX_OFFSET / PAGE_SIZE + 1));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * PAGE_SIZE;
    const pagePath = detail && !hasFilters && offset ? path + '?offset=' + offset + '&limit=' + PAGE_SIZE : null;
    const { data: nextPage, error: pageError } = useResource<Detail>(pagePath, version);
    const pagedData = offset ? nextPage : detail;
    const isPageStale = Boolean(
        nextPage &&
        detail &&
        (nextPage['revision'] !== detail['revision'] || nextPage['member_count'] !== detail['member_count']),
    );
    const rows = hasFilters
        ? matched?.slice(offset, offset + PAGE_SIZE)
        : isPageStale
          ? undefined
          : pagedData?.['members']['items'];
    const schools = [...new Set(roster?.flatMap((member) => (member['school'] ? [member['school']] : [])))];
    const grades = [...new Set(roster?.flatMap((member) => member['grade']?.trim() || []) ?? [])].sort((left, right) =>
        left.localeCompare(right, 'zh-CN', { numeric: true }),
    );
    const roles = detail?.['titles_available']
        ? [...new Set(roster?.flatMap((member) => getDepartmentTitles(member, detail['name'])))]
        : [];
    const duties = [...new Set(roster?.flatMap(getDutyLabels) ?? [])];
    const mayEdit = isAdmin && Boolean(detail?.['revision']);
    const onlyMember = detail?.['member_count'] === 1;
    const rosterUnavailable = detail && (!detail['titles_available'] || rosterError);

    function changeFilters(next: Filters) {
        setFilters(next);
        setPage(1);
    }

    function reload() {
        setAction(undefined);
        setNotice('');
        refresh();
    }

    function saveChange(message: string) {
        setAction(undefined);
        setNotice(message);
        // 记住调整前所在的有效页；回读后按新的总人数或匹配数收敛到末页。
        setPage(page);
        refresh();
    }

    return (
        <div className="department-directory department-detail">
            <div className="department-detail-heading">
                <DirectoryHeading code="DEPARTMENT MEMBERS" title="部门人员" />
                <div className="department-detail-navigation">
                    <button data-admin-back="" className="department-action" type="button" onClick={back}>
                        <ArrowLeftOutlined /> 全部部门
                    </button>
                    {isAdmin && (
                        <button
                            className="department-action department-action-primary"
                            type="button"
                            disabled={!mayEdit}
                            onClick={() => setAction({ kind: 'add' })}
                        >
                            ＋ 添加部门成员
                        </button>
                    )}
                </div>
            </div>
            {error && (
                <Alert
                    type="error"
                    title="无法读取部门详情"
                    description={error}
                    action={<Button onClick={reload}>重试</Button>}
                />
            )}
            {!detail && !error && <p role="status">正在读取部门人员…</p>}
            {notice && <Alert type="success" title={notice} showIcon />}
            {detail && (
                <>
                    <DepartmentSummary
                        detail={detail}
                        roster={roster}
                        rosterError={rosterError}
                        openMember={setAccount}
                    />
                    <section className="department-detail-card roster-panel" aria-label="部门成员名单">
                        <header className="department-list-heading">
                            <h2>部门人员</h2>
                            <p>移出部门仅解除部门归属与职务，保留人员与学习记录。</p>
                        </header>
                        <div className="department-detail-toolbar roster-toolbar">
                            <Input
                                allowClear
                                aria-label="搜索本部门成员"
                                placeholder="搜索姓名、账号"
                                prefix={<SearchOutlined />}
                                value={filters.query}
                                disabled={Boolean(rosterError)}
                                onChange={(event) => changeFilters({ ...filters, query: event.target.value })}
                            />
                            <span className="department-detail-matches" role="status">
                                筛选结果 <strong>{count ?? '—'}</strong> 人
                            </span>
                            <button
                                className="department-action"
                                type="button"
                                disabled={!hasFilters}
                                onClick={() => changeFilters({ query: '' })}
                            >
                                清空筛选
                            </button>
                        </div>
                        <FilterChips
                            items={[
                                ['搜索', filters.query, () => changeFilters({ ...filters, query: '' })],
                                ['学校', filters.school, () => changeFilters({ ...filters, school: '' })],
                                ['年级', filters.grade, () => changeFilters({ ...filters, grade: '' })],
                                ['部门职务', filters.role, () => changeFilters({ ...filters, role: '' })],
                                ['兼任职务', filters.duty, () => changeFilters({ ...filters, duty: '' })],
                            ]}
                        />
                        {rosterError && (
                            <Alert
                                className="department-list-alert"
                                type="warning"
                                title="全量筛选暂不可用"
                                description={rosterError}
                                action={<Button onClick={reload}>重新读取</Button>}
                            />
                        )}
                        {(pageError || isPageStale) && (
                            <Alert
                                className="department-list-alert"
                                type="warning"
                                title={pageError || '分页期间部门名单发生变动，请重新读取。'}
                                action={<Button onClick={reload}>重新读取</Button>}
                            />
                        )}
                        <div className="department-list-scroll">
                            <table className="department-members-table roster-table">
                                <colgroup>
                                    {[200, 155, 100, 190, 145, 150].map((width, index) => (
                                        <col key={index} style={{ width }} />
                                    ))}
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th scope="col">姓名／账号</th>
                                        <th scope="col">
                                            <FilterHeader
                                                label="学校"
                                                values={schools}
                                                value={filters.school}
                                                disabled={!roster}
                                                change={(school) => changeFilters({ ...filters, school })}
                                            />
                                        </th>
                                        <th scope="col">
                                            <FilterHeader
                                                label="年级"
                                                values={grades}
                                                value={filters.grade}
                                                disabled={!grades.length}
                                                change={(grade) => changeFilters({ ...filters, grade })}
                                            />
                                        </th>
                                        <th scope="col">
                                            <FilterHeader
                                                label="部门职务"
                                                values={roles}
                                                value={filters.role}
                                                disabled={!roster || !detail['titles_available']}
                                                change={(role) => changeFilters({ ...filters, role })}
                                            />
                                        </th>
                                        <th scope="col">
                                            <FilterHeader
                                                label="兼任职务"
                                                values={duties}
                                                value={filters.duty}
                                                disabled={!duties.length}
                                                change={(duty) => changeFilters({ ...filters, duty })}
                                            />
                                        </th>
                                        <th scope="col">操作</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows?.map((member) => (
                                        <MemberRow
                                            key={member['account_id']}
                                            member={member}
                                            detail={detail}
                                            mayEdit={mayEdit}
                                            onlyMember={onlyMember}
                                            openMember={setAccount}
                                            change={setAction}
                                        />
                                    ))}
                                    {(!rows || !rows.length) && (
                                        <tr>
                                            <td colSpan={6} className="department-empty">
                                                {hasFilters && rosterError
                                                    ? '清空筛选后可继续查看分页名单。'
                                                    : pageError || isPageStale
                                                      ? '当前页暂不可用。'
                                                      : !rows
                                                        ? '正在读取名单…'
                                                        : hasFilters
                                                          ? '没有符合条件的部门成员。'
                                                          : '部门暂无成员。'}
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <footer className="department-members-footer">
                            <div>
                                <p>
                                    共 {count ?? '—'} 位成员 · 每页 {PAGE_SIZE} 人
                                </p>
                                {rosterUnavailable && <p>完整职称摘要暂不可用。</p>}
                                {mayEdit && onlyMember && <p>部门仅剩一位成员时暂停移出操作。</p>}
                                {isAdmin && !mayEdit && <p>部门版本暂不可用，成员调整已暂停。</p>}
                            </div>
                            <Pagination
                                label="部门人员分页"
                                page={page}
                                totalPages={totalPages}
                                disabled={count === undefined}
                                onChange={setPage}
                            />
                        </footer>
                    </section>
                </>
            )}
            {account && <MemberDetailDialog accountId={account} onClose={() => setAccount('')} onChanged={refresh} />}
            {action && detail && mayEdit && (
                <DepartmentChangeDialog
                    action={action}
                    detail={detail}
                    roster={roster}
                    close={() => setAction(undefined)}
                    reload={reload}
                    onSaved={saveChange}
                />
            )}
        </div>
    );
}

function DepartmentSummary({
    detail,
    roster,
    rosterError,
    openMember,
}: {
    detail: Detail;
    roster?: Member[];
    rosterError?: string;
    openMember: (id: string) => void;
}) {
    const name = detail['name'];
    const group = GROUPS.find((item) => item['names'].includes(name));
    const missing = rosterError || !detail['titles_available'] ? '暂不可用' : roster ? '暂无记录' : '读取中…';

    return (
        <section className="department-detail-card department-summary" aria-label="部门摘要">
            <div>
                <span className="department-tag">{group?.['title'] || '部门'}</span>
                <h2>{name}</h2>
                <p>{detail['member_count']} 位成员（含负责人）</p>
            </div>
            <div className="department-roles">
                {['部长', '副部长'].map((role) => {
                    const people =
                        detail['titles_available'] &&
                        roster?.filter((member) => getDepartmentTitles(member, name).includes(role));

                    return (
                        <div key={role} className="department-role">
                            <span className="department-tag">{role}</span>
                            {people && people.length ? (
                                people.map((member) => (
                                    <button
                                        key={member['account_id']}
                                        className="department-row-link"
                                        type="button"
                                        onClick={() => openMember(member['account_id'])}
                                    >
                                        {member['name'] || member['account_id']}
                                    </button>
                                ))
                            ) : (
                                <span className="department-note">{missing}</span>
                            )}
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

function FilterHeader({
    label,
    values,
    value,
    disabled,
    change,
}: {
    label: string;
    values: string[];
    value?: string;
    disabled: boolean;
    change: (next?: string) => void;
}) {
    return (
        <span className="department-table-filter">
            <Popover
                trigger="click"
                placement="top"
                content={
                    <Select
                        showSearch={{ optionFilterProp: 'label' }}
                        style={{ width: 220 }}
                        aria-label={label + '筛选'}
                        placeholder="全部"
                        disabled={disabled}
                        value={value}
                        onChange={(next) => change(next || undefined)}
                        allowClear

                        options={values.map((item) => ({ label: item, value: item }))}
                    />
                }
            >
                <button
                    type="button"
                    className="department-filter-trigger"
                    aria-label={label + '筛选'}
                    aria-pressed={Boolean(value)}
                    disabled={disabled}
                >
                    <span>{label}</span> <FilterOutlined aria-hidden="true" />
                </button>
            </Popover>
        </span>
    );
}

function MemberRow({
    member,
    detail,
    mayEdit,
    onlyMember,
    openMember,
    change,
}: {
    member: Member;
    detail: Detail;
    mayEdit: boolean;
    onlyMember: boolean;
    openMember: (id: string) => void;
    change: (action: DepartmentAction) => void;
}) {
    const id = member['account_id'];
    const name = member['name'];
    const titles = detail['titles_available'] ? getDepartmentTitles(member, detail['name']) : [];

    return (
        <tr>
            <td>
                <div className="department-member-identity roster-identity">
                    <span className="department-avatar" aria-hidden="true">
                        {Array.from(name || id)
                            .slice(-2)
                            .join('')}
                    </span>
                    <span>
                        {name || '—'}
                        <small>{member.username || id}</small>
                    </span>
                </div>
            </td>
            <td>{member['school'] || '—'}</td>
            <td>{member['grade']?.trim() || '—'}</td>
            <td>
                {titles.length
                    ? titles.map((title) => (
                          <span className="department-tag department-position" key={title}>
                              {detail['name']} · {title}
                          </span>
                      ))
                    : '—'}
            </td>
            <td>
                {getDutyLabels(member).map((duty) => (
                    <span key={duty} className="department-tag department-position">
                        {duty}
                    </span>
                ))}
                {!Array.isArray(member['duties']) && <span className="department-note">暂未提供</span>}
            </td>
            <td>
                <div className="department-row-actions roster-actions">
                    <button type="button" className="department-row-link" onClick={() => openMember(id)}>
                        成员详情
                    </button>
                    {mayEdit && (
                        <>
                            <button
                                type="button"
                                className="department-row-link"
                                onClick={() => change({ kind: 'set_role', member })}
                            >
                                设置职务
                            </button>
                            <button
                                data-admin-remove
                                type="button"
                                className="department-row-link department-remove"
                                disabled={onlyMember}
                                onClick={() => change({ kind: 'remove', member })}
                            >
                                移出部门
                            </button>
                        </>
                    )}
                </div>
            </td>
        </tr>
    );
}
