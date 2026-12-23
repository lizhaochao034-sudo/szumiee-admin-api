// 展示服务端课程报名汇总及可核实的导出名单。
import { Alert, Button, Checkbox, Modal, Select, Spin } from 'antd';
import { DownloadOutlined, DownOutlined } from '@ant-design/icons';
import type { ReactNode } from 'react';
import { useState } from 'react';
import ReleasedCourseAudit from './ReleasedCourseAudit';
import type { ReleasedCourse, useReleasedStats } from './useReleasedStats';
import type { StudentRosterRow } from './model';

import styles from './ProgressRoster.module.css';

// 展开后显示所有阶段，折叠时只显示最多四门初阶课程。
function ReleasedCourses({ courses, preview = false }: { courses: ReleasedCourse[]; preview?: boolean }) {
    if (!courses.length) return <p>当前范围暂无已发布课程</p>;

    const rows = preview ? courses.filter((course) => course['stage'] === '初阶').slice(0, 4) : courses;
    const hasMissingStats = rows.some((row) => row['learning'] === null || row['completed'] === null);

    if (!rows.length) return <p>已有发布课程，暂无初阶课程。展开详情可查看其他阶段。</p>;
    return (
        <div className={styles['exportTable']}>
            {hasMissingStats && <p role="status">发布课程进度数据暂缺，相关统计显示为「—」。</p>}
            <table aria-label="发布课程完成情况">
                <thead>
                    <tr>
                        {['路线', '阶段', '课程', '应学', '在学', '已学完', '完成比例'].map((label) => (
                            <th key={label} scope="col">
                                {label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={JSON.stringify([row.route_id, row.course_id])}>
                            <td>{row.route_name}</td>
                            <td>{row.stage}</td>
                            <th scope="row">{row.name}</th>
                            <td>{row.expected}</td>
                            <td>{row.learning ?? '—'}</td>
                            <td>{row.completed ?? '—'}</td>
                            <td>
                                {row.expected === 0 || row.completion_percent == null
                                    ? '—'
                                    : row.completion_percent + '%'}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

const COURSE_LABELS = ['应学', '在学', '已学完'];

function ReleasedCourseTile({
    course,
    showRoute,
    onAudit,
}: {
    course: ReleasedCourse;
    showRoute: boolean;
    onAudit?: () => void;
}) {
    const counts = [course['expected'], course['learning'], course['completed']];
    const ratio = course['expected'] === 0 ? null : course['completion_percent'];
    const rate = ratio == null ? '—' : ratio + '%';
    const name = course['name'];
    const track = (
        <span
            className={styles['track']}
            role="progressbar"
            aria-label={name + '完成率'}
            aria-valuenow={ratio ?? undefined}
            aria-valuetext={ratio == null ? '暂无完成率' : undefined}
        >
            <span style={{ width: (ratio ?? 0) + '%' }} />
        </span>
    );
    const routeLabel = showRoute && <small className={styles['tileRoute']}>{course['route_name']}</small>;

    if (!onAudit)
        return (
            <article className={styles['previewCourse']} aria-label={name}>
                <div className={styles['previewTitle']}>
                    <span>
                        {name}
                        {routeLabel}
                    </span>
                    <strong>{rate}</strong>
                </div>
                <div className={styles['previewStats']}>
                    {COURSE_LABELS.map((label, index) => (
                        <span key={label}>
                            {label} <b>{counts[index] ?? '—'}</b> 人
                        </span>
                    ))}
                </div>
                {track}
            </article>
        );
    return (
        <article className={styles['course']} aria-label={name}>
            <h4>
                {name}
                {routeLabel}
            </h4>
            <dl>
                {COURSE_LABELS.map((label, index) => (
                    <div key={label}>
                        <dt>{label}</dt>
                        <dd>
                            {counts[index] ?? '—'}
                            <small>人</small>
                        </dd>
                    </div>
                ))}
            </dl>
            <div className={styles['rate']}>
                <span>完成率</span>
                {track}
                <strong>{rate}</strong>
            </div>
            <Button className={styles['auditLink']} type="link" onClick={onAudit}>
                核对人数与名单
            </Button>
        </article>
    );
}

function ReleasedCourseCards({
    courses,
    expanded,
    onAudit,
}: {
    courses: ReleasedCourse[];
    expanded: boolean;
    onAudit: (course: ReleasedCourse) => void;
}) {
    const byStage = new Map<string, ReleasedCourse[]>();
    const nameCounts = new Map<string, number>();

    for (const course of courses) {
        const stage = course['stage'] || '未分阶段';
        const stageCourses = byStage.get(stage) ?? [];

        stageCourses.push(course);
        byStage.set(stage, stageCourses);
        nameCounts.set(course['name'], (nameCounts.get(course['name']) ?? 0) + 1);
    }

    const visible = expanded ? courses : (byStage.get('初阶') ?? []).slice(0, 4);
    const hasMissingStats = visible.some((course) => course['learning'] == null || course['completed'] == null);
    const renderTile = (course: ReleasedCourse) => (
        <ReleasedCourseTile
            course={course}
            key={JSON.stringify([course['route_id'], course['course_id'], course['version_id'], course['stage']])}
            showRoute={(nameCounts.get(course['name']) ?? 0) > 1}
            onAudit={expanded ? () => onAudit(course) : undefined}
        />
    );

    if (!courses.length) return <p className={styles['courseEmpty']}>当前范围暂无已发布课程</p>;
    if (!visible.length)
        return <p className={styles['courseEmpty']}>已有发布课程，暂无初阶课程。展开详情可查看其他阶段。</p>;

    return (
        <>
            {hasMissingStats && (
                <p className={styles['statsNotice']} role="status">
                    发布课程进度数据暂缺，相关统计显示为「—」。
                </p>
            )}
            {expanded ? (
                [...byStage].map(([stage, items]) => (
                    <section
                        className={styles['courseStage']}
                        data-stage={stage}
                        key={stage}
                        aria-label={stage + '课程'}
                    >
                        <div className={styles['stageHeading']}>
                            <h3>{stage}课程</h3>
                            <span>{items.length}门课程</span>
                        </div>
                        <div className={styles['courseGrid']}>{items.map(renderTile)}</div>
                    </section>
                ))
            ) : (
                <div className={styles['preview']} aria-label="初阶课程概览">
                    {visible.map(renderTile)}
                </div>
            )}
        </>
    );
}

// 展示可展开的正式课程进度汇总。
export function CourseSummary({
    school,
    schools,
    onSchool,
    routeControl,
    isExpanded,
    onToggle,
    released,
    onRetryReleased,
}: {
    school: string;
    schools: string[];
    onSchool: (value: string) => void;
    routeControl: ReactNode;
    isExpanded: boolean;
    onToggle: () => void;
    released?: ReturnType<typeof useReleasedStats>;
    onRetryReleased: () => void;
}) {
    const [audit, setAudit] = useState<ReleasedCourse>();
    const courses = released?.['data']?.['courses'];
    const initialCount = courses?.filter((course) => course['stage'] === '初阶').length ?? 0;

    return (
        <section aria-label="正式课程汇总" className={styles['sharedReport']}>
            <div className={styles['courseHeader']}>
                <div>
                    <h2>课程完成情况 {courses && <span>{courses.length}门课程</span>}</h2>
                    <p>
                        {!isExpanded && initialCount > 0
                            ? '初阶课程概览 · 展示 ' + Math.min(4, initialCount) + ' / ' + initialCount + ' 门'
                            : '已发布课程 · 按阶段查看'}
                    </p>
                </div>
                <div className={styles['headerControls']}>
                    {routeControl}
                    <div className={styles['statsSchool']}>
                        <span>统计院校</span>
                        <Select
                            size="small"
                            aria-label="统计院校"
                            value={school}
                            onChange={onSchool}
                            options={[
                                { value: '', label: '全部院校' },
                                ...[...new Set([...schools, ...(school ? [school] : [])])].map((value) => ({
                                    value,
                                    label: value,
                                })),
                            ]}
                        />
                    </div>
                    <button
                        className={styles['fold']}
                        type="button"
                        aria-expanded={isExpanded}
                        aria-controls="shared-course-panel"
                        onClick={onToggle}
                    >
                        {isExpanded ? '收起详情' : '展开详情'} <DownOutlined />
                    </button>
                </div>
            </div>
            {released?.['error'] && (
                <div className={styles['summaryStatus']}>
                    <Alert
                        type="error"
                        title={released['error']}
                        action={
                            <Button size="small" onClick={onRetryReleased}>
                                重试发布课程统计
                            </Button>
                        }
                    />
                </div>
            )}
            {!released && (
                <div className={styles['summaryStatus']} role="status">
                    正在读取发布课程统计…
                </div>
            )}
            {!isExpanded && courses && <ReleasedCourseCards courses={courses} expanded={false} onAudit={setAudit} />}
            <div className={styles['courseContent']} id="shared-course-panel" hidden={!isExpanded}>
                {isExpanded && courses && <ReleasedCourseCards courses={courses} expanded onAudit={setAudit} />}
            </div>
            {audit && <ReleasedCourseAudit course={audit} school={school} onClose={() => setAudit(undefined)} />}
        </section>
    );
}

// @param props 服务端名单全部分页读取后的当前筛选结果。
// @returns 以成员账号去重的导出范围预览。
export function ExportScope({
    rows,
    total,
    released,
    routeName,
    school,
    rosterLearning,
    onClose,
}: {
    rows: StudentRosterRow[];
    total: number;
    released?: ReturnType<typeof useReleasedStats>;
    routeName: string;
    school: string;
    rosterLearning: number;
    onClose: () => void;
}) {
    const [history, setHistory] = useState(false);
    const [feedback, setFeedback] = useState(false);
    const eligible = rows.filter((row) => row.training === 'active' || (history && row.training === 'withdrawn'));
    const accounts = new Set(eligible.map((row) => row.id));
    const unknownCount = rows.filter((row) => row.training === null).length;

    return (
        <Modal
            open
            title="集体学习情况导出"
            rootClassName={styles.collective}
            width={760}
            onCancel={onClose}
            footer={[
                <Button key="close" onClick={onClose}>
                    关闭
                </Button>,
                <Button key="preview" type="primary" icon={<DownloadOutlined />} onClick={() => setFeedback(true)}>
                    预览导出反馈
                </Button>,
            ]}
        >
            <div className={styles['exportReview']}>
                <div className={styles['exportScopeBanner']}>
                    <DownloadOutlined />
                    <span>学习路线：{routeName}</span>
                    <span>实际在学人数：{rosterLearning} 人</span>
                </div>
                <div className={styles['exportRosterSummary']}>
                    <span>
                        路线名单 <strong>{total}</strong> 人
                    </span>
                    <span>
                        列表筛选命中 <strong>{rows.length}</strong> 人
                    </span>
                    <span>
                        导出预览 <strong>{accounts.size}</strong> 人
                    </span>
                    <Checkbox
                        checked={history}
                        onChange={(event) => {
                            setHistory(event.target.checked);
                            setFeedback(false);
                        }}
                    >
                        纳入已退出培训的历史学员
                    </Checkbox>
                </div>
                {unknownCount > 0 && <p>另有 {unknownCount} 人培训状态未知，未计入预览。</p>}
                <div className={styles['exportStatsHeading']}>
                    <h3>课程完成统计</h3>
                    <span>统计院校：{school || '全部院校'}</span>
                </div>
                {released?.error && <Alert type="error" title={released.error} />}
                {released?.data && <ReleasedCourses courses={released.data.courses} />}
                {!released && <Spin aria-label="读取课程导出预览" />}
                <h3>路线名单工程师认定人数</h3>
                <ul className={styles['exportCertification']} aria-label="四级认定人数">
                    {['初阶', '中阶', '高阶', '卓越'].map((level) => (
                        <li key={level}>{level}：暂缺</li>
                    ))}
                </ul>
            </div>
            {feedback && <Alert type="info" title="预览已更新，本次未生成导出文件。" />}
        </Modal>
    );
}
