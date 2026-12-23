// 显示协会概览，保留各指标的范围、读取状态和下钻入口。
import { useState, type ReactNode } from 'react';
import { Button, Modal } from 'antd';
import { Link, useSearchParams } from 'react-router';
import { useAdminSession } from '../../features/auth/session';
import { useDashboardRead } from './useDashboardRead';
import './dashboard.css';

type Overview = {
    camp_year: number | null;
    grade_students?: { grade: string; students: number }[] | null;
    sample_widgets?: boolean;
    camp_active_students?: number | null;
    school_students?: { school: string; students: number }[] | null;
    certification_pending?: number | null;
    members?: number | null;
    schools?: number | null;
    active_students?: number | null;
    active_assistants?: number | null;
    active_association_assistants?: number | null;
    active_camp_assistants?: number | null;
    certifications?: Record<string, number> | null;
    courses?: { course_id: string; name: string; learners: number }[] | null;
};
type Directory = { camp_source_available: boolean; items: { camp_year: number | null }[] };
type QuestionPeriod = 'day' | 'week';
type QuestionRanking = { total: number; items: { question: string; count: number }[] };
type Activity = { days: { label: string; count: number }[]; today: number; rate: number; change_percent: number };
type SampleWidgets = {
    route_conflicts: number;
    manual_accounts: number;
    questions: Record<QuestionPeriod, QuestionRanking>;
    activity: Activity;
};
const LEVELS = ['初阶', '中阶', '高阶', '卓越'];

function countPeople(value?: number | null) {
    return value == null ? '暂不可用' : value.toLocaleString('zh-CN') + ' 人';
}

function Card({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
    return (
        <section className="ov-card" aria-label={title}>
            {actions ? (
                <header className="ov-card-header">
                    <h2>{title}</h2>
                    {actions}
                </header>
            ) : (
                <h2>{title}</h2>
            )}
            {children}
        </section>
    );
}

function AssistantCount({
    label,
    category,
    count,
}: {
    label: string;
    category: 'association' | 'camp';
    count?: number | null;
}) {
    return (
        <div className="ov-assistant-count">
            {count == null ? label : <Link to={'/people/tutors?assignment_type=' + category}>{label} ›</Link>}
            <strong>{countPeople(count)}</strong>
        </div>
    );
}

function Period({
    value,
    change,
    compact,
}: {
    value: QuestionPeriod;
    change: (value: QuestionPeriod) => void;
    compact?: boolean;
}) {
    return (
        <div className={compact ? 'ov-period ov-token-period' : 'ov-period'}>
            {(['day', 'week'] as const).map((key) => (
                <button type="button" key={key} aria-pressed={value === key} onClick={() => change(key)}>
                    {key === 'day' ? '日' : '周'}
                </button>
            ))}
        </div>
    );
}

function SampleBadge() {
    return <span className="ov-sample">样例</span>;
}

function formatSampleTask(count?: number) {
    return count == null ? (
        '来源待接入'
    ) : (
        <>
            {count.toLocaleString('zh-CN')} 条 <SampleBadge />
        </>
    );
}

function QuestionList({ ranking, period }: { ranking: QuestionRanking; period: QuestionPeriod }) {
    const items = ranking['items'].slice().sort((left, right) => right['count'] - left['count']);
    const maximum = Math.max(1, items[0]?.['count'] ?? 0);

    return (
        <>
            <SampleBadge />
            {items.length === 0 ? (
                <p>暂无问题记录</p>
            ) : (
                <ol className="ov-questions">
                    {items.map(({ question, count }, index) => (
                        <li key={question}>
                            <span>{String(index + 1).padStart(2, '0')}</span>
                            <div>
                                {question}
                                <meter max={maximum} value={count} aria-label={question + '出现次数'} />
                            </div>
                            <strong>{count.toLocaleString('zh-CN')} 次</strong>
                        </li>
                    ))}
                </ol>
            )}
            <div className="ov-question-total">
                <span>{period === 'day' ? '今日' : '本周'} AI 使用量</span>
                <strong>{ranking['total'].toLocaleString('zh-CN')} 次</strong>
            </div>
        </>
    );
}

function ActivitySummary({ activity }: { activity?: Activity }) {
    const days = activity?.['days'] ?? [];
    const maximum = Math.max(1, ...days.map((day) => day['count']));
    const change = activity?.['change_percent'];
    const changeText = change == null ? '暂不可用' : (change > 0 ? '+' : '') + change + '%';

    return (
        <>
            {activity && <SampleBadge />}
            {days.length ? (
                <ul className="ov-activity-chart" aria-label="七日活跃人数">
                    {days.map(({ label, count }, index) => (
                        <li key={label} title={label + ' · ' + countPeople(count)}>
                            <div className="ov-activity-track" aria-hidden="true">
                                <span
                                    className={index === days.length - 1 ? 'ov-activity-current' : undefined}
                                    style={{ height: (count / maximum) * 100 + '%' }}
                                />
                            </div>
                            <span>{label}</span>
                            <span className="ov-visually-hidden">{countPeople(count)}</span>
                        </li>
                    ))}
                </ul>
            ) : (
                <p>{activity ? '暂无近 7 日记录' : '近 7 日趋势暂不可用。'}</p>
            )}
            <dl className="ov-activity-stats">
                <div>
                    <dt>今日活跃</dt>
                    <dd>{countPeople(activity?.['today'])}</dd>
                </div>
                <div>
                    <dt>活跃率</dt>
                    <dd>{activity == null ? '暂不可用' : activity['rate'] + '%'}</dd>
                </div>
                <div>
                    <dt>较昨日</dt>
                    <dd data-positive={change != null && change > 0}>{changeText}</dd>
                </div>
            </dl>
        </>
    );
}

function Status({ loading, error, retry }: { loading: boolean; error?: string; retry: () => void }) {
    if (loading) return <p role="status">正在读取…</p>;
    if (error)
        return (
            <p role="alert">
                {error} <button onClick={retry}>重试</button>
            </p>
        );
    return null;
}

// @returns 受管理会话保护的概览，可用 URL 恢复营年度和统计周期。
export default function DashboardPage() {
    const { identity, reminders } = useAdminSession();
    const [query, setQuery] = useSearchParams();
    const [allTasks, setAllTasks] = useState(false);
    const [questionsPeriod, setQuestionsPeriod] = useState<QuestionPeriod>('day');
    const [clock] = useState(() => new Date());
    const calendarYear = clock.getFullYear();
    const period = query.get('period') === 'week' ? 'week' : 'day';
    const overview = useDashboardRead<Overview>('/api/auth/overview');
    const directory = useDashboardRead<Directory>('/api/auth/organizations?kind=camp');
    const available = directory.value?.['camp_source_available'];
    const years = (available ? (directory.value?.['items'] ?? []) : [])
        .map((item) => item['camp_year'])
        .filter((year): year is number => year !== null);
    const requested = Number(query.get('camp_year') || calendarYear);
    const year = years.includes(requested) ? requested : null;
    const camp = useDashboardRead<Overview>(year ? '/api/auth/overview?camp_year=' + year : null);
    const data = overview.value;
    const courses = data?.['courses'];
    const sample = useDashboardRead<SampleWidgets>(
        data?.['sample_widgets'] === true ? '/api/auth/overview/sample-widgets' : null,
    );
    const ranking = sample.value?.['questions']?.[questionsPeriod];
    const schools = data?.['school_students']?.slice().sort((left, right) => right['students'] - left['students']);
    const grades = data?.['grade_students'];
    const activeStudents = data?.['active_students'];
    const pending = data?.['certification_pending'];
    const routeConflicts = sample.value?.['route_conflicts'];
    const manualAccounts = sample.value?.['manual_accounts'];
    const taskTotal =
        pending != null && routeConflicts != null && manualAccounts != null
            ? pending + routeConflicts + manualAccounts
            : null;
    const hour = clock.getHours();
    const greeting = hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    let pendingText = '认定统计暂不可用';
    if (overview.loading) pendingText = '正在读取认定待办';
    else if (overview.error) pendingText = '认定待办读取失败';
    else if (pending === 0) pendingText = '暂无待处理申请';
    else if (pending != null) pendingText = pending.toLocaleString('zh-CN') + ' 条申请待处理';

    function renderTasks(inDialog: boolean) {
        return (
            <ul className="ov-tasks">
                <li>
                    待管理员终审<small aria-live="polite">{pendingText}</small>
                    {inDialog && overview.error && (
                        <Button size="small" onClick={overview.retry}>
                            重试认定待办
                        </Button>
                    )}
                    <Link
                        to="/certifications?status=minister_approved"
                        onClick={inDialog ? () => setAllTasks(false) : undefined}
                    >
                        认定工作台 ›
                    </Link>
                </li>
                <li>
                    路线通用规则冲突<small>{formatSampleTask(routeConflicts)}</small>
                </li>
                <li>
                    账号人工处理<small>{formatSampleTask(manualAccounts)}</small>
                </li>
            </ul>
        );
    }

    function updateRange(key: string, value: string) {
        const next = new URLSearchParams(query);

        next.set(key, value);
        setQuery(next, { replace: true });
    }

    return (
        <div className="ov-page" aria-label="协会概览">
            <div className="ov-hero-grid">
                <div className="ov-main">
                    <section className="ov-welcome">
                        <small>GOOD MORNING, ADMIN</small>
                        <h1>
                            {greeting}，{identity['name']}
                        </h1>
                        {year && <span className="ov-camp-badge">{year} 年训练营</span>}
                        <Link to="/learning/progress">查看学习概况</Link>
                        <Link to="/notices">发送通知</Link>
                    </section>
                    <div className="ov-stats">
                        <Card title="全平台 Token 用量">
                            <p>暂不可用</p>
                            <Period compact value={period} change={(value) => updateRange('period', value)} />
                        </Card>
                        <Card title="协会活跃人数">
                            <strong className="ov-stat-value">{countPeople(activeStudents)}</strong>
                            {grades == null ? (
                                <p>年级分布暂不可用</p>
                            ) : grades.length === 0 ? (
                                <p>暂无年级分布</p>
                            ) : (
                                <ul className="ov-grade-list" aria-label="协会在训年级分布">
                                    {grades.map(({ grade, students }) => (
                                        <li key={grade}>
                                            {grade} {countPeople(students)}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Card>
                        <Card title="卓工训练营参与人数">
                            <Status {...directory} />
                            <Status {...camp} />
                            {years.length > 0 && (
                                <select
                                    aria-label="营年度"
                                    value={year ?? ''}
                                    onChange={(event) => updateRange('camp_year', event.target.value)}
                                >
                                    {!year && <option value="">请选择营年度</option>}
                                    {years.map((item) => (
                                        <option key={item} value={item}>
                                            {item} 年
                                        </option>
                                    ))}
                                </select>
                            )}
                            {year ? (
                                <>
                                    {!camp.loading && !camp.error && (
                                        <strong className="ov-stat-value">
                                            {countPeople(camp.value?.['camp_active_students'])}
                                        </strong>
                                    )}
                                    <Link to={'/people/departments?camp_year=' + year}>年度参营名单 ›</Link>
                                </>
                            ) : (
                                <p>{available ? '当前营年度暂无记录' : '年度数据暂不可用'}</p>
                            )}
                        </Card>
                        <Card title="助教">
                            <AssistantCount
                                label="协会助教"
                                category="association"
                                count={data?.['active_association_assistants']}
                            />
                            <AssistantCount
                                label="卓工训练营助教"
                                category="camp"
                                count={data?.['active_camp_assistants']}
                            />
                            <small className="ov-assistant-total">
                                在任共 {countPeople(data?.['active_assistants'])}
                            </small>
                        </Card>
                    </div>
                </div>
                <Card
                    title="待办事项"
                    actions={
                        <Button size="small" autoInsertSpace={false} onClick={() => setAllTasks(true)}>
                            全部
                        </Button>
                    }
                >
                    {taskTotal != null && (
                        <p className="ov-task-total">
                            合计 {taskTotal.toLocaleString('zh-CN')} 条 <SampleBadge />
                        </p>
                    )}
                    {renderTasks(false)}
                    {reminders && <small className="ov-reminder">优先处理重要事项</small>}
                    <Modal title="全部待办事项" footer={null} open={allTasks} onCancel={() => setAllTasks(false)}>
                        {renderTasks(true)}
                    </Modal>
                </Card>
            </div>
            <Status {...overview} />
            {data?.['sample_widgets'] === true && (
                <Status {...sample} error={sample.error && '样例读取失败：' + sample.error} />
            )}
            <div className="ov-panels">
                <Card title="AI 高频问题" actions={<Period value={questionsPeriod} change={setQuestionsPeriod} />}>
                    {ranking ? (
                        <QuestionList ranking={ranking} period={questionsPeriod} />
                    ) : (
                        <p>{questionsPeriod === 'day' ? '当日' : '本周'}统计数据暂不可用</p>
                    )}
                </Card>
                <Card title="工程师认定" actions={<Link to="/certifications">前往确认 ›</Link>}>
                    <div className="ov-levels">
                        {LEVELS.map((level) => (
                            <Link key={level} to={'/certifications?level=' + encodeURIComponent(level)}>
                                <strong>{data?.['certifications']?.[level] ?? '—'}</strong>
                                {level}认定
                                <small>{data?.['certifications'] ? '已获人数' : '暂不可用'}</small>
                            </Link>
                        ))}
                    </div>
                </Card>
                <Card title="成员活跃情况" actions={<span className="ov-range">近 7 日</span>}>
                    <ActivitySummary activity={sample.value?.['activity']} />
                </Card>
                <Card
                    title="各学校学生数"
                    actions={<Link to="/people/members?identity=student&training_status=active">查看详情 ›</Link>}
                >
                    {schools == null ? (
                        <p>逐校在训人数暂不可用</p>
                    ) : schools.length === 0 ? (
                        <p>暂无在训学员</p>
                    ) : (
                        <ol className="ov-school-list">
                            {schools.map(({ school, students }, index) => (
                                <li key={school}>
                                    <Link
                                        to={
                                            '/people/members?' +
                                            new URLSearchParams({
                                                school,
                                                identity: 'student',
                                                training_status: 'active',
                                            })
                                        }
                                    >
                                        <span className="ov-rank">{index + 1}</span>
                                        <span>{school}</span>
                                        <strong>{countPeople(students)}</strong>
                                    </Link>
                                </li>
                            ))}
                        </ol>
                    )}
                </Card>
                <Card title="成员学习概况" actions={<Link to="/learning/progress">查看详情 ›</Link>}>
                    <p>当前在训 {countPeople(activeStudents)}</p>
                    {courses == null ? (
                        <p>课程统计暂不可用</p>
                    ) : courses.length === 0 ? (
                        <p>暂无已发布课程</p>
                    ) : (
                        <ul className="ov-course-list">
                            {courses.map((course) => (
                                <li key={course['course_id']}>
                                    <span>{course['name']}</span>
                                    {activeStudents != null && (
                                        <meter
                                            min={0}
                                            max={Math.max(activeStudents, 1)}
                                            value={course['learners']}
                                            aria-label={course['name'] + '在学人数'}
                                        />
                                    )}
                                    <strong>{countPeople(course['learners'])}</strong>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
                <Card title="管理员助手">
                    <p>对话与模型服务待接入</p>
                    <textarea aria-label="管理员助手对话" placeholder="对话服务待接入" disabled />
                </Card>
            </div>
        </div>
    );
}
