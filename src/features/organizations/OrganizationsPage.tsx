// 展示部门、年度训练营及其成员与组长维护入口。
import { DirectoryHeading } from './DirectorySummary';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button } from 'antd';
import { MemberInfo } from './Controls';
import { CampDetail } from './CampDetail';
import { DepartmentDetail } from './DepartmentDetail';
import { GROUPS, getDepartmentTitles } from './departmentRoster';
import { useResource } from './data';
import type { Detail, Organization } from './data';
import './departments.css';

const DEPARTMENT_NAMES: string[] = GROUPS.flatMap((group) => group['names']);

type DirectoryProps = {
    version: number;
    refresh: () => void;
    select: (id: string) => void;
};
type CardProps = { item: Organization; version: number; select: (id: string) => void };

// @returns 当前管理员可访问的组织目录与版本化编辑页。
export function OrganizationsPage() {
    const [params, setParams] = useSearchParams();
    const [version, setVersion] = useState(0);
    const selected = params.get('organization') || '';

    function selectOrganization(value: string) {
        const next = new URLSearchParams(params);

        if (value) {
            next.set('organization', value);
        } else {
            next.delete('organization');
        }

        next.delete('camp_year');
        setParams(next);
    }

    function refresh() {
        setVersion((value) => value + 1);
    }

    if (selected.startsWith('department:')) {
        return (
            <DepartmentDetail
                key={selected}
                id={selected}
                version={version}
                refresh={refresh}
                back={() => selectOrganization('')}
            />
        );
    }

    if (selected) {
        return (
            <CampDetail
                key={selected}
                id={selected}
                version={version}
                refresh={refresh}
                back={() => selectOrganization('')}
            />
        );
    }

    return <OrganizationDirectory version={version} refresh={refresh} select={selectOrganization} />;
}

function OrganizationDirectory({ version, refresh, select }: DirectoryProps) {
    const [params] = useSearchParams();
    const year = params.get('camp_year');
    const path = year ? 'organizations?camp_year=' + encodeURIComponent(year) : 'organizations';
    const { data, error } = useResource<{ items: Organization[]; camp_source_available: boolean }>(path, version);
    const departments = data?.['items'].filter((item) => item['kind'] === 'department') ?? [];
    const camps =
        data?.['items'].filter((item) => item['kind'] === 'camp' && (!year || String(item.camp_year) === year)) ?? [];
    const groups = GROUPS.map((group) => ({
        ...group,
        rows: group['names'].flatMap((name) => departments.filter((item) => item['name'] === name)),
    }));
    const others = departments.filter((item) => !DEPARTMENT_NAMES.includes(item['name']));

    if (others.length) groups.push({ id: 'other', title: '其他部门', names: [], rows: others });

    return (
        <div className="department-directory">
            <DirectoryHeading code="DEPARTMENTS" title="部门管理" />
            {error && <Alert type="error" title={error} action={<Button onClick={refresh}>重试</Button>} />}
            {!data && !error && <p role="status">正在读取组织目录…</p>}
            {data &&
                !year &&
                groups.map((group) => (
                    <section key={group['id']}>
                        <header className="department-group-title">
                            <h2>{group['title']}</h2>
                            <span>{group['rows'].length} 个部门</span>
                        </header>
                        {group['rows'].length ? (
                            <div className="department-grid" data-group={group['id']}>
                                {group['rows'].map((item, index) => (
                                    <DepartmentCard
                                        key={item['organization_id']}
                                        item={item}
                                        number={
                                            group['id'] === 'other'
                                                ? DEPARTMENT_NAMES.length + index + 1
                                                : DEPARTMENT_NAMES.indexOf(item['name']) + 1
                                        }
                                        version={version}
                                        select={select}
                                    />
                                ))}
                            </div>
                        ) : (
                            <p className="department-note">暂无此类部门记录</p>
                        )}
                    </section>
                ))}
            <section className="department-camps" aria-label="训练营">
                {data?.['camp_source_available'] &&
                    camps.map((item) => (
                        <CampSummary key={item['organization_id']} item={item} version={version} select={select} />
                    ))}
                {data && (!data['camp_source_available'] || !camps.length) && (
                    <div className="department-camp">
                        <header className="department-camp-header">
                            <div>
                                <h2>卓工训练营</h2>
                                <p>{data['camp_source_available'] ? '暂无训练营记录' : '参营年度数据暂不可用'}</p>
                            </div>
                        </header>
                    </div>
                )}
            </section>
        </div>
    );
}

function DepartmentCard({ item, number, version, select }: CardProps & { number: number }) {
    const id = item['organization_id'];
    const { data, error } = useResource<Detail>('organizations/' + encodeURIComponent(id) + '?limit=100', version);
    const members = data?.['members']['items'] ?? [];
    const preview = members.slice(0, 4);
    const isPartial = data?.['members']['next_offset'] != null;
    const missing = error
        ? '暂不可读取'
        : !data
          ? '读取中…'
          : !data['titles_available']
            ? '职称数据暂缺'
            : isPartial
              ? '请查完整名单'
              : '未见该职称';

    return (
        <article className="department-card" aria-label={item['name']}>
            <header className="department-card-top">
                <span className="department-number">{String(number).padStart(2, '0')}</span>
                <span className="department-tag">{item['member_count']} 位成员</span>
            </header>
            <h3>{item['name']}</h3>
            <div className="department-roles">
                {['部长', '副部长'].map((role) => {
                    const people = data?.['titles_available']
                        ? members.filter((row) => getDepartmentTitles(row, item['name']).includes(role))
                        : [];

                    return (
                        <div className="department-role" key={role}>
                            <span className="department-tag">{role}</span>
                            {people.length ? (
                                people
                                    .slice(0, 2)
                                    .map((member) => (
                                        <MemberInfo
                                            key={member['account_id']}
                                            id={member['account_id']}
                                            name={member['name'] || ''}
                                        />
                                    ))
                            ) : (
                                <span className="department-note">{missing}</span>
                            )}
                            {people.length > 2 && <span className="department-note">+{people.length - 2}</span>}
                        </div>
                    );
                })}
            </div>
            <footer className="department-card-footer">
                <div className="department-avatars">
                    {preview.map((member) => (
                        <span
                            className="department-avatar"
                            key={member['account_id']}
                            title={member['name'] || member['account_id']}
                        >
                            {Array.from(member['name'] || member['account_id'])
                                .slice(-2)
                                .join('')}
                        </span>
                    ))}
                    {!preview.length && (
                        <span className="department-note">
                            {error ? '名单暂不可读取' : data ? '暂无成员' : '读取名单…'}
                        </span>
                    )}
                </div>
                <button
                    type="button"
                    className="department-action"
                    aria-label={'管理部门：' + item['name']}
                    onClick={() => select(id)}
                >
                    <span aria-hidden="true">→</span> 管理部门
                </button>
            </footer>
        </article>
    );
}

function CampSummary({ item, version, select }: CardProps) {
    const id = item['organization_id'];
    const [attempt, setAttempt] = useState(0);
    const path = 'organizations/' + encodeURIComponent(id) + '?limit=1';
    const { data, error } = useResource<Detail>(path, version + attempt);
    const groups = data?.['groups'];
    const leaders = groups && new Set(groups.map((group) => group['leader_account_id']).filter(Boolean)).size;
    const isLoading = !data && !error;

    return (
        <article className="department-camp" aria-label={item['name']} aria-busy={isLoading}>
            <header className="department-camp-header">
                <div>
                    <h2>{item.name}</h2>
                    <p>
                        {item.member_count} 位成员 · 在训 {data?.active_count ?? '—'} 人{' · '}参与学校{' '}
                        {data?.school_count ?? '—'} 所
                    </p>
                </div>
                <button
                    type="button"
                    className="department-action department-action-primary"
                    aria-label={'管理训练营：' + item['name']}
                    onClick={() => select(id)}
                >
                    管理训练营
                </button>
            </header>
            <div className="department-camp-body">
                <span className="department-tag">组长</span>
                <span>{leaders != null ? leaders + ' 人' : data ? '组长数据暂缺' : '—'}</span>
            </div>
            {isLoading && (
                <p className="department-camp-feedback" role="status">
                    正在读取训练营统计…
                </p>
            )}
            {error && (
                <div className="department-camp-feedback">
                    <span role="alert">训练营统计读取失败</span>{' '}
                    <Button size="small" onClick={() => setAttempt((value) => value + 1)}>
                        重试统计
                    </Button>
                </div>
            )}
        </article>
    );
}
