import FilterSelect from '../../shared/FilterSelect';
// 展示助教任期、正式任命、一键撤任及版本化分工。
import { DirectoryHeading } from './DirectorySummary';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../shared/http/client';
import { DemoTeachingAssistantsPage } from './DemoTeachingAssistantsPage';
import type { Options } from './demoTutorApi';
import { useSearchParams } from 'react-router';
import { Alert, Button, Card, Input, Popover, Select, Table, Tag } from 'antd';
import { FilterOutlined, SearchOutlined } from '@ant-design/icons';
import './teaching-assistants.css';
import { TutorAllocationDialog } from './TutorAllocationDialog';
import { TutorAppointmentDialog } from './TutorAppointmentDialog';
import { TutorScopeEditor } from './TutorScopeEditor';
import { MemberDetailDialog } from '../auth/MemberDetailDialog';
import { useAdminSession } from '../auth/session';
import { Pagination } from '../../shared/Pagination';
import { MemberInfo } from './Controls';
import { requestData, useOffsetPagination, useResource } from './data';
import type { Page, Term } from './data';

type TutorFilterOptions = {
    grades: string[];
    courses: Record<string, string>;
    rooms: Record<string, Record<string, string>>;
};

const yearLabel = (grade: string) => (/^[0-9]{4}$/.test(grade) ? grade + '级' : grade);

// 把分工拼成可直接阅读的行：协会看年级、课程与课程所属路线，训练营看期次与教室。
// @param term 带分工与任命类别的任期。
// @returns 每行一段范围文本，无范围时为空数组。
function scopeLines(term: Term): string[] {
    const scope = term['assignments'];
    if (!scope) return term['active_course_ids'].map((id) => '课程 ID · ' + id);
    const kind =
        term['assistant_type'] ??
        (term['title'] === '协会助教' ? 'association' : term['title'] === '训练营助教' ? 'camp' : null);
    const year = term['camp_year'];
    const courseNames = scope['course_names'] ?? {};
    const courseRoutes = scope['course_routes'] ?? {};
    const classroomNames = scope['classroom_names'] ?? {};
    const rooms = scope['classroom_ids'].map((id) => classroomNames[id] ?? id);
    const label = scope['grades'].map(yearLabel).join('、');
    if (kind === 'camp' || (!kind && !scope['course_ids'].length && rooms.length)) {
        const lines = rooms.map((room) => [year ? year + '年' : '', room].filter(Boolean).join(' · '));
        return lines.length ? lines : year ? [year + '年'] : [];
    }
    const lines = scope['course_ids'].map((course) =>
        [label, courseNames[course] ?? course, (courseRoutes[course] ?? []).join('、')].filter(Boolean).join(' · '),
    );
    return lines.length ? lines : label ? [label] : [];
}

// 判断任期是否已有可调整的分工；待分配任期应走「新增分配」。
// @param term 带分工的任期。
// @returns 至少存在一类分工对象时为 true。
function hasScope(term: Term): boolean {
    const scope = term['assignments'];
    return Boolean(scope && (scope['course_ids'].length || scope['grades'].length || scope['classroom_ids'].length));
}

// 详情弹窗把助教分工与部门职责并列展示，这里补一个标签区分两件事。
// @param term 带分工的任期。
// @returns 可直接展示的文本，没有分工时为 undefined。
function scopeSummary(term: Term): string | undefined {
    const lines = scopeLines(term);
    return lines.length ? '助教分工：' + lines.join('；') : undefined;
}

// @returns 助教名单、任期历史及按会话授权的管理操作。
export function TeachingAssistantsPage() {
    const [options, setOptions] = useState<Options | null>();

    useEffect(() => {
        const controller = new AbortController();

        void apiFetch('/demo-teaching-assistants/options', { signal: controller.signal })
            .then(async (response) => {
                if (response.status === 404) return null;
                if (response.status === 401) {
                    window.location.assign('/login');
                    return null;
                }
                if (!response.ok) return null;
                return response.json() as Promise<Options>;
            })
            .then((next) => {
                if (!controller.signal.aborted) setOptions(next);
            })
            .catch(() => {
                if (!controller.signal.aborted) setOptions(null);
            });
        return () => controller.abort();
    }, []);
    if (options === undefined) return <p role="status">正在读取助教管理入口</p>;
    return options ? <DemoTeachingAssistantsPage options={options} /> : <SharedTeachingAssistantsPage />;
}

function SharedTeachingAssistantsPage() {
    const admin = useAdminSession().identity.write_capabilities?.['member_write'] === true;
    const [initial] = useSearchParams();
    const [school, setSchool] = useState(initial.get('school') || '');
    const [assignmentType, setAssignmentType] = useState<'association' | 'camp' | ''>(() => {
        const value = initial.get('assignment_type');
        return value === 'association' || value === 'camp' ? value : '';
    });
    const [type, setType] = useState(initial.get('type') || '');
    const [year, setYear] = useState(/^[0-9]{4}$/.test(initial.get('year') || '') ? initial.get('year')! : '');
    const state = 'active' as const;
    const [q, setQuery] = useState('');
    const { page, offset, changePage, resetPage: resetOffset } = useOffsetPagination();
    const [version, setVersion] = useState(0);
    const [selected, setSelected] = useState<string[]>([]);
    const [appointmentOpen, setAppointmentOpen] = useState(false);
    const [scopeOpen, setScopeOpen] = useState(false);
    const [allocation, setAllocation] = useState<{ owner: string; kind?: 'association' | 'camp'; period?: string }>();
    const [searchText, setSearchText] = useState('');
    const [revoking, setRevoking] = useState(false);
    const [course, setCourse] = useState('');
    const [grade, setGrade] = useState('');
    const [classroom, setClassroom] = useState<{ id: string; name: string }>();
    const [editing, setEditing] = useState<Term>();
    const [detail, setDetail] = useState<Term>();
    const [result, setResult] = useState('');
    const params = new URLSearchParams({ state, q, offset: String(offset), limit: '20' });
    if (course) params.set('course_id', course);
    if (grade) params.set('grade', grade);
    if (classroom) params.set('classroom_id', classroom.id);
    if (school) params.set('school', school);
    if (type) params.set('type', type);
    if (assignmentType) params.set('assignment_type', assignmentType);
    if (year) params.set('year', year);
    const { data, error } = useResource<
        Page<Term> & { counts: { active: number; ended: number }; statistics?: AssistantStatistics }
    >('teaching-assistants?' + params, version);

    const nextOffset = data?.['next_offset'];

    function refresh() {
        setVersion((v) => v + 1);
    }

    function resetPage() {
        setSelected([]);
        resetOffset();
    }

    function reportRevocation(response: Record<string, unknown>) {
        const items = response['items'] as { assistant_id: string; result: string }[];
        const names = new Map((data?.['items'] ?? []).map((row) => [row['assistant_id'], row['name']]));

        setResult(
            items
                .map(
                    (item) =>
                        (names.get(item['assistant_id']) ?? item['assistant_id']) +
                        '：' +
                        (item['result'] === 'revoked' ? '已撤销' : item['result']),
                )
                .join('；'),
        );
        resetPage();
    }

    // 取消助教不留原因、不再二次确认：后端仍要求原因字段，这里记一条固定审计说明。
    // @param ids 需要撤销的助教任期标识。
    // @returns 撤销完成后的界面刷新。
    async function revokeNow(ids: string[]) {
        if (revoking) return;
        setRevoking(true);
        try {
            reportRevocation(
                await requestData<Record<string, unknown>>('teaching-assistant-revocations', {
                    method: 'POST',
                    body: JSON.stringify({ assistant_ids: ids, reason: '管理员在助教页取消助教' }),
                }),
            );
            refresh();
        } catch (cause) {
            setResult(cause instanceof Error ? cause.message : '撤销失败，请刷新后重试');
        } finally {
            setRevoking(false);
        }
    }

    return (
        <div className="people-directory people-tutors tutor-directory">
            <DirectoryHeading code="TEACHING TEAM" title="助教管理" />
            <AssistantSummary totals={data?.statistics} status={error ? '统计读取失败' : undefined} />
            <Card className="tutor-directory-card roster-panel">
                <div className="tutor-toolbar roster-toolbar">
                    <Input
                        prefix={
                            <button
                                className="roster-search-trigger"
                                type="button"
                                aria-label="搜索助教"
                                onClick={() => {
                                    setQuery(searchText.trim());
                                    resetPage();
                                }}
                            >
                                <SearchOutlined />
                            </button>
                        }
                        type="search"
                        aria-label="搜索任期"
                        placeholder="搜索助教姓名、学号／工号"
                        allowClear
                        maxLength={128}
                        value={searchText}
                        onChange={(event) => setSearchText(event['target']['value'])}
                        onPressEnter={() => {
                            setQuery(searchText.trim());
                            resetPage();
                        }}
                        onClear={() => {
                            setQuery('');
                            resetPage();
                        }}
                    />
                    <span className="tutor-count" aria-live="polite">
                        筛选结果 <strong>{data?.['counts'][state] ?? '—'}</strong> 条任期
                    </span>
                    <Button
                        disabled={
                            !q &&
                            !searchText &&
                            !course &&
                            !grade &&
                            !school &&
                            !type &&
                            !year &&
                            !assignmentType &&
                            !classroom
                        }
                        onClick={() => {
                            setQuery('');
                            setSearchText('');
                            setCourse('');
                            setGrade('');
                            setSchool('');
                            setType('');
                            setYear('');
                            setAssignmentType('');
                            setClassroom(undefined);
                            resetPage();
                        }}
                    >
                        清空筛选
                    </Button>
                    {admin && (
                        <Button
                            disabled={!data?.['items'].length}
                            onClick={() => {
                                setAllocation(undefined);
                                setScopeOpen(true);
                            }}
                        >
                            新增分配
                        </Button>
                    )}
                    {admin && (
                        <Button type="primary" onClick={() => setAppointmentOpen(true)}>
                            ＋ 任命助教
                        </Button>
                    )}
                </div>
                <div className="tutor-active-filters" aria-label="当前筛选条件">
                    {assignmentType && (
                        <Tag
                            closable
                            onClose={() => {
                                setAssignmentType('');
                                setYear('');
                                setGrade('');
                                setCourse('');
                                setClassroom(undefined);
                                resetPage();
                            }}
                        >
                            {assignmentType === 'association' ? '负责范围：协会' : '负责范围：训练营'}
                        </Tag>
                    )}
                    {type && (
                        <Tag
                            closable
                            onClose={() => {
                                setType('');
                                resetPage();
                            }}
                        >
                            {type === 'association' ? '助教类型：协会助教' : '助教类型：训练营助教'}
                        </Tag>
                    )}
                    {school && (
                        <Tag
                            closable
                            onClose={() => {
                                setSchool('');
                                resetPage();
                            }}
                        >
                            学校：{school}
                        </Tag>
                    )}
                    {year && (
                        <Tag
                            closable
                            onClose={() => {
                                setYear('');
                                setClassroom(undefined);
                                resetPage();
                            }}
                        >
                            训练营年份：{year}
                        </Tag>
                    )}
                    {grade && (
                        <Tag
                            closable
                            onClose={() => {
                                setGrade('');
                                setCourse('');
                                resetPage();
                            }}
                        >
                            负责年级：{grade}
                        </Tag>
                    )}
                    {course && (
                        <Tag
                            closable
                            onClose={() => {
                                setCourse('');
                                resetPage();
                            }}
                        >
                            课程：{course}
                        </Tag>
                    )}
                    {classroom && (
                        <Tag
                            closable
                            onClose={() => {
                                setClassroom(undefined);
                                resetPage();
                            }}
                        >
                            负责教室：{classroom.name}
                        </Tag>
                    )}
                </div>
                {error && <Alert title={error} type="error" action={<Button onClick={refresh}>重试</Button>} />}
                {result && <Alert title={result} type="info" />}

                <Table<Term>
                    className="roster-table"
                    rowKey="assistant_id"
                    loading={!data && !error}
                    pagination={false}
                    scroll={{ x: 1260 }}
                    locale={{ emptyText: error ? '助教名单读取失败' : '没有符合条件的助教' }}
                    dataSource={data?.items || []}
                    rowSelection={
                        admin
                            ? {
                                  columnWidth: 44,
                                  selectedRowKeys: selected,
                                  onChange: (ids) => setSelected(ids.map(String)),
                              }
                            : undefined
                    }
                    columns={[
                        {
                            title: '姓名／账号',
                            width: 200,
                            render: (_, row) => (
                                <div className="tutor-identity roster-identity">
                                    <span className="tutor-avatar" aria-hidden="true">
                                        {Array.from(row['name']).slice(-2).join('')}
                                    </span>
                                    <div>
                                        <MemberInfo id={row['account_id']} name={row['name']} />
                                        <small>{row.username || row.account_id}</small>
                                    </div>
                                </div>
                            ),
                        },
                        {
                            title: (
                                <FilterHeading
                                    label="学校"
                                    active={Boolean(school)}
                                    content={
                                        <FilterSelect
                                            label="学校"
                                            value={school}
                                            options={(data?.statistics?.schools ?? []).map((value) => ({
                                                value,
                                                label: value,
                                            }))}
                                            change={(value) => {
                                                setSchool(value);
                                                resetPage();
                                            }}
                                        />
                                    }
                                />
                            ),
                            width: 145,
                            render: (_, row) => row['school'] || <span className="tutor-muted">未填写</span>,
                        },
                        { title: '部门', width: 120, dataIndex: 'department', render: (value) => value || '—' },
                        { title: '年级', width: 120, dataIndex: 'grade', render: (value) => value || '—' },
                        {
                            title: (
                                <FilterHeading
                                    label="助教类型"
                                    active={Boolean(type)}
                                    content={
                                        <Select
                                            showSearch={{ optionFilterProp: 'label' }}
                                            aria-label="助教类型"
                                            allowClear
                                            placeholder="全部"
                                            style={{ width: 220 }}
                                            value={type || undefined}
                                            onChange={(value) => {
                                                setType(value || '');
                                                resetPage();
                                            }}
                                            options={[
                                                { value: 'association', label: '协会助教' },
                                                { value: 'camp', label: '训练营助教' },
                                            ]}
                                        />
                                    }
                                />
                            ),
                            width: 150,
                            render: (_, row) => <TutorType term={row} />,
                        },
                        {
                            title: (
                                <FilterHeading
                                    label="负责范围"
                                    active={Boolean(assignmentType || year || grade || course || classroom)}
                                    content={
                                        <ScopeFilter
                                            kind={assignmentType}
                                            year={year}
                                            grade={grade}
                                            course={course}
                                            classroom={classroom}
                                            onKindChange={(value) => {
                                                setAssignmentType(value);
                                                setYear('');
                                                setGrade('');
                                                setCourse('');
                                                setClassroom(undefined);
                                                resetPage();
                                            }}
                                            onYearChange={(value) => {
                                                setYear(value);
                                                setClassroom(undefined);
                                                resetPage();
                                            }}
                                            onGradeChange={(value) => {
                                                setGrade(value);
                                                setCourse('');
                                                resetPage();
                                            }}
                                            onCourseChange={(value) => {
                                                setCourse(value);
                                                resetPage();
                                            }}
                                            onClassroomChange={(value) => {
                                                setClassroom(value);
                                                resetPage();
                                            }}
                                        />
                                    }
                                />
                            ),
                            width: 270,
                            render: (_, row) => <TutorScope term={row} />,
                        },
                        {
                            title: '操作',
                            width: 210,
                            render: (_, row) => (
                                <div className="tutor-row-actions roster-actions">
                                    <Button type="link" onClick={() => setDetail(row)}>
                                        查看详情
                                    </Button>
                                    {admin && (
                                        <>
                                            <Button
                                                type="link"
                                                danger
                                                disabled={revoking}
                                                onClick={() => void revokeNow([row['assistant_id']])}
                                            >
                                                取消助教
                                            </Button>
                                            <Button
                                                type="link"
                                                disabled={!hasScope(row)}
                                                onClick={() => setEditing(row)}
                                            >
                                                调整
                                            </Button>
                                        </>
                                    )}
                                </div>
                            ),
                        },
                    ]}
                />
                <div className="tutor-footer">
                    <Pagination
                        label="助教任期分页"
                        page={page}
                        hasNext={nextOffset != null}
                        disabled={!data && !error}
                        onChange={(target) => {
                            changePage(target, nextOffset);
                            setSelected([]);
                        }}
                    />
                </div>
                {admin && selected.length > 0 && (
                    <div className="tutor-bulk">
                        <Button
                            danger
                            data-admin-remove
                            loading={revoking}
                            disabled={!data || !selected.length}
                            onClick={() => void revokeNow(selected)}
                        >
                            撤销所选任期（{selected.length}）
                        </Button>
                        <span className="tutor-muted">仅撤销助教任期并结束分工，保留成员及历史记录。</span>
                    </div>
                )}
                {detail && (
                    <MemberDetailDialog
                        key={detail['account_id']}
                        accountId={detail['account_id']}
                        assistant={{ scopeText: scopeSummary(detail) }}
                        onChanged={refresh}
                        onClose={() => setDetail(undefined)}
                    />
                )}
                {editing && (
                    <TutorScopeEditor
                        term={editing}
                        close={() => setEditing(undefined)}
                        onSaved={() => {
                            setEditing(undefined);
                            setResult('助教分工已保存并核对');
                            refresh();
                        }}
                    />
                )}
                {scopeOpen && (
                    <TutorAllocationDialog
                        preset={allocation}
                        close={() => setScopeOpen(false)}
                        onSaved={() => {
                            setScopeOpen(false);
                            setResult('助教分工已保存并核对');
                            refresh();
                        }}
                    />
                )}
                {appointmentOpen && (
                    <TutorAppointmentDialog
                        close={() => setAppointmentOpen(false)}
                        refresh={refresh}
                        report={(message) => setResult(message)}
                    />
                )}
            </Card>
        </div>
    );
}

type AssistantStatistics = { total: number; association: number | null; camp: number | null; schools: string[] };

function AssistantSummary({ totals, status }: { totals?: AssistantStatistics; status?: string }) {
    return (
        <div className="people-metrics tutor-metrics">
            <section aria-label="在任助教总人数">
                <span>在任助教总人数</span>
                <strong>{totals?.total ?? '—'}</strong>
                <small>人</small>
                <p className="tutor-metric-categories">
                    <span>
                        深大协会助教 <b>{totals?.association ?? '暂不可用'}</b>
                    </span>
                    <span>
                        卓工训练营助教 <b>{totals?.camp ?? '暂不可用'}</b>
                    </span>
                </p>
            </section>
            <section aria-label="助教来源院校">
                <span>助教来源院校</span>
                <strong>{totals?.schools.length ?? '—'}</strong>
                <small>所</small>
                <p>{totals ? totals.schools.join('、') || '暂无已登记的来源院校' : status || '—'}</p>
            </section>
        </div>
    );
}

function ScopeFilter(props: {
    kind: 'association' | 'camp' | '';
    year: string;
    grade: string;
    course: string;
    classroom?: { id: string; name: string };
    onKindChange: (value: 'association' | 'camp') => void;
    onYearChange: (value: string) => void;
    onGradeChange: (value: string) => void;
    onCourseChange: (value: string) => void;
    onClassroomChange: (value: { id: string; name: string } | undefined) => void;
}) {
    const [version, retry] = useState(0);
    const { data, error } = useResource<TutorFilterOptions>('teaching-assistants/options', version);
    const years = Object.keys(data?.rooms ?? {})
        .sort()
        .reverse();
    const rooms = props.year ? Object.entries(data?.rooms[props.year] ?? {}) : [];

    return (
        <div className="tutor-scope-filter">
            <Select
                showSearch={{ optionFilterProp: 'label' }}
                aria-label="负责范围类型"
                value={props.kind || undefined}
                placeholder="选择训练营或协会"
                options={[
                    { value: 'camp', label: '训练营' },
                    { value: 'association', label: '协会' },
                ]}
                onChange={props.onKindChange}
            />
            {props.kind === 'camp' && (
                <>
                    <Select
                        showSearch={{ optionFilterProp: 'label' }}
                        aria-label="训练营年份"
                        allowClear
                        value={props.year || undefined}
                        placeholder="先选择训练营年份"
                        options={years.map((value) => ({ value, label: value + '年训练营' }))}
                        onChange={(value) => props.onYearChange(value || '')}
                        disabled={!data}
                    />
                    <Select
                        showSearch={{ optionFilterProp: 'label' }}
                        aria-label="负责教室"
                        value={props.classroom?.id || undefined}
                        placeholder="再选择负责教室"
                        options={rooms.map(([value, label]) => ({ value, label }))}
                        onChange={(value) => {
                            const room = rooms.find(([id]) => id === value);
                            props.onClassroomChange(room ? { id: room[0], name: room[1] } : undefined);
                        }}
                        disabled={!props.year || !data}
                    />
                </>
            )}
            {props.kind === 'association' && (
                <>
                    <Select
                        showSearch={{ optionFilterProp: 'label' }}
                        aria-label="负责年级"
                        allowClear
                        value={props.grade || undefined}
                        placeholder="先选择负责年级"
                        options={(data?.grades ?? []).map((value) => ({ value, label: value }))}
                        onChange={(value) => props.onGradeChange(value || '')}
                        disabled={!data}
                    />
                    <Select
                        showSearch={{ optionFilterProp: 'label' }}
                        aria-label="负责课程"
                        allowClear
                        value={props.course || undefined}
                        placeholder="再选择负责课程"
                        options={Object.entries(data?.courses ?? {}).map(([value, label]) => ({ value, label }))}
                        onChange={(value) => props.onCourseChange(value || '')}
                        disabled={!props.grade || !data}
                    />
                </>
            )}
            {error && (
                <small role="alert">
                    负责范围选项读取失败。
                    <Button size="small" onClick={() => retry((current) => current + 1)}>
                        重试
                    </Button>
                </small>
            )}
        </div>
    );
}

function FilterHeading(props: { label: string; active?: boolean; content: React.ReactNode }) {
    return (
        <Popover trigger="click" content={props.content} placement="top">
            <Button
                type="text"
                size="small"
                className="tutor-filter-label"
                aria-label={props.label + '筛选'}
                icon={<FilterOutlined className={props.active ? 'tutor-filter-active' : ''} />}
                iconPlacement="end"
            >
                <span>{props.label}</span>
            </Button>
        </Popover>
    );
}

function TutorType({ term }: { term: Term }) {
    const kind =
        term['assistant_type'] ??
        (term['title'] === '协会助教' ? 'association' : term['title'] === '训练营助教' ? 'camp' : null);

    if (!kind) return <Tag className="tutor-tag tutor-tag-neutral">待分配</Tag>;
    return <Tag className={'tutor-tag tutor-tag-' + kind}>{kind === 'association' ? '协会助教' : '训练营助教'}</Tag>;
}

function TutorScope({ term }: { term: Term }) {
    if (term['ended_at']) return <span className="tutor-muted">任期已结束</span>;
    const lines = scopeLines(term);

    if (!term['assignments'])
        return (
            <div>
                {lines.map((line, index) => (
                    <div key={index}>{line}</div>
                ))}
                <span className="tutor-muted">完整范围暂未提供</span>
            </div>
        );
    return lines.length ? (
        <div className="tutor-scope">
            {lines.map((line, index) => (
                <div key={index}>{line}</div>
            ))}
        </div>
    ) : (
        <Tag className="tutor-tag tutor-tag-neutral">待分配</Tag>
    );
}
