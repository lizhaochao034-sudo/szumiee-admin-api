/** 管理后台学习名单与单个学员详情。 */
import { ArrowLeftOutlined, TrophyOutlined } from '@ant-design/icons';
import { Avatar, Button, Card, Empty, Modal, Result, Spin, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { learningProgressPath } from '../../app/navigation';
import LearningPageHeader from '../../shared/LearningPageHeader';
import { demoLearningProgressRepository as repository } from './demoRepository';
import {
    courseKey,
    courseLabels,
    displayLearningTime,
    trainingLabels,
    type EarnedBadge,
    type StudentDetail,
} from './model';
import { readProgressRosterFixture } from './progressRosterData';
import { enrichPrototypeLearner } from './prototypeLearner';
import ProgressActions from './ProgressActions';
import StudentProgressActions from './StudentProgressActions';
import { readSharedStudentProgress } from './progressApi';
import { isLearningPrototypePreview } from './previewMode';
import styles from './LearningProgressPage.module.css';

/** 请求结果仅用于当前挂载的名单或学员，离开时取消读取。 */
function useRead<T>(load: (signal: AbortSignal) => Promise<T>) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState<{ value: T } | { error: unknown }>();
    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal).then(
            (value) => {
                if (!controller.signal.aborted) setResult({ value });
            },
            (error: unknown) => {
                if (!controller.signal.aborted) setResult({ error });
            },
        );
        return () => controller.abort();
    }, [load, attempt]);
    return {
        result,
        retry: () => {
            setResult(undefined);
            setAttempt((value) => value + 1);
        },
    };
}

/** 学习情况入口。 */
export { default as LearningProgressList } from './ProgressRoster';

/** 展示接口提供的徽章图片，原型星章仅用于演示。 */
function BadgeArt({ badge }: { badge: EarnedBadge }) {
    if (badge.imageUrl) return <Avatar shape="square" size={66} src={badge.imageUrl} icon={<TrophyOutlined />} />;
    if (!badge.icon) return <Avatar shape="square" size={66} icon={<TrophyOutlined />} />;
    const color = { star: '#8a67bc', practice: '#4a9b8c', team: '#c5974d' }[badge.icon];
    return (
        <svg viewBox="0 0 160 160" width="66" height="66" aria-hidden="true">
            <path fill={color} d="M45 85h30l-8 65-22-17-22 5zM85 85h30l22 53-22-5-22 17z" />
            <circle cx="80" cy="64" r="53" fill={color} />
            <circle cx="80" cy="64" r="42" fill="#fff" fillOpacity=".9" />
            <path fill={color} d="m80 28 10 23 25 3-19 17 6 25-22-13-22 13 6-25-19-17 25-3z" />
            <text x="80" y="126" textAnchor="middle" fill="#fff" fontFamily="sans-serif" fontSize="13">
                {badge.name}
            </text>
        </svg>
    );
}

/** 对同一学员的课程版本独立展示章节和任务完成状态。 */
function CourseRecords({ student, demo }: { student: StudentDetail; demo: boolean }) {
    return (
        <Card
            className={styles.courseCard}
            classNames={{ body: styles.courseScroll }}
            title="课程学习记录"
            extra={student.stage && <Tag className={styles.stage}>{student.stage}阶段</Tag>}
        >
            {student.courses.length === 0 ? (
                <Empty description="暂无课程学习记录" />
            ) : (
                student.courses.map((course) => (
                    <details className={styles.course} key={courseKey(course)}>
                        <summary>
                            <strong className={styles.courseTitle}>
                                {course.name}
                                {course.version !== null && ' · v' + course.version}
                            </strong>
                            <span>助教：{course.tutor ?? '待分配'}</span>
                            <Tag data-tone={course.state === 'completed' ? 'complete' : 'neutral'}>
                                {courseLabels[course.state]}
                            </Tag>
                            {course.archived && <Tag>历史留档</Tag>}
                            {demo && course.confirmed && <Tag color="blue">已模拟确认</Tag>}
                            <b>
                                完成进度 {course.percent === null ? '—' : course.percent + '%'}
                                {course.total && '（' + course.total.done + '/' + course.total.count + '）'}
                            </b>
                            <span className={styles.expandLabel}>
                                <span>展开章节 ▾</span>
                                <span>收起章节 ▴</span>
                            </span>
                        </summary>
                        <div className={styles.courseContent}>
                            {demo && (
                                <p className={styles.note}>
                                    课程与章节学习记录为明确演示数据。课程进度与章节记录分别保存。
                                </p>
                            )}
                            {(course.required || course.requiredPercent != null) && (
                                <p className={styles.required}>
                                    必修进度 {course.requiredPercent == null ? '—' : course.requiredPercent + '%'}
                                    {course.required &&
                                        '（' + course.required.done + '/' + course.required.count + '）'}
                                </p>
                            )}
                            {course.chapters.length === 0 ? (
                                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本课程尚无章节配置。" />
                            ) : (
                                <div className={styles.chapters}>
                                    {course.chapters.map((chapter, index) => (
                                        <article className={styles.chapter} key={chapter.id}>
                                            <div className={styles.chapterHeading}>
                                                <h3>
                                                    第 {index + 1} 章 · {chapter.name}
                                                </h3>
                                                <Tag>
                                                    {chapter.percent === null
                                                        ? '暂无记录'
                                                        : '已有记录 · ' + chapter.percent + '%'}
                                                </Tag>
                                                {chapter.accessible !== undefined && (
                                                    <Tag>{chapter.accessible ? '可学习' : '未解锁'}</Tag>
                                                )}
                                            </div>
                                            {chapter.percent === null && <p>暂无本章学习记录。</p>}
                                            {chapter.tasks.length ? (
                                                <ul className={styles.tasks}>
                                                    {chapter.tasks.map((task) => (
                                                        <li key={task.id}>
                                                            <span>{task.name}</span>
                                                            <div>
                                                                {task.requirement && (
                                                                    <Tag>
                                                                        {task.requirement === 'required'
                                                                            ? '必修'
                                                                            : '选修'}
                                                                    </Tag>
                                                                )}
                                                                {task.counts !== undefined && (
                                                                    <Tag>{task.counts ? '计入进度' : '不计入进度'}</Tag>
                                                                )}
                                                                {task.done !== null && (
                                                                    <Tag color={task.done ? 'green' : undefined}>
                                                                        {task.done ? '已完成' : '未完成'}
                                                                    </Tag>
                                                                )}
                                                            </div>
                                                        </li>
                                                    ))}
                                                </ul>
                                            ) : (
                                                <p>暂无任务记录</p>
                                            )}
                                        </article>
                                    ))}
                                </div>
                            )}
                        </div>
                    </details>
                ))
            )}
        </Card>
    );
}

/** 展示学员档案、课程、动态与徽章，并隔离当前学员的演示操作。 */
function StudentProfile({ initial, demo }: { initial: StudentDetail; demo: boolean }) {
    const [student, setStudent] = useState(initial);
    const [badge, setBadge] = useState<EarnedBadge>();
    const [params] = useSearchParams();
    const events = [...student.events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const backLink = { pathname: learningProgressPath, search: params.toString() };
    const information = [
        [
            '当前路线',
            student.route ? student.route + (student.routePublished === false ? '（未发布）' : '') : '暂无分配',
        ],
        ['当前课程助教', student.tutor ?? '待分配'],
        ['当前学习进度', student.percent === null ? '—' : student.percent + '%'],
        ['当前课程', student.currentCourse ?? '暂无在学课程'],
        ['当前等级', student.engineerLevel ?? '暂无认定等级'],
    ];
    return (
        <section className={styles.page + ' learning-progress-detail'}>
            <LearningPageHeader
                title="学员学习详情"
                eyebrow="STUDENT PROFILE"
                actions={
                    <>
                        <Link data-admin-back="" className={styles.back} to={backLink}>
                            <ArrowLeftOutlined /> 返回学习情况
                        </Link>
                        {demo ? (
                            <ProgressActions student={student} onChange={setStudent} />
                        ) : (
                            <StudentProgressActions student={student} onChange={setStudent} />
                        )}
                    </>
                }
            />
            <div className={styles.profile}>
                <div className={styles.column}>
                    <Card className={styles.hero} aria-label="学员基础信息" classNames={{ body: styles.heroBody }}>
                        <div className={styles.person}>
                            <Avatar size={64} src={student.avatarUrl}>
                                {student.name.slice(-2)}
                            </Avatar>
                            <div>
                                <h2>
                                    {student.name}{' '}
                                    <Tag data-tone={student.training === 'active' ? 'complete' : 'neutral'}>
                                        {student.training ? trainingLabels[student.training] : '培训状态未记录'}
                                    </Tag>
                                </h2>
                                <p>
                                    {[student.account || '暂无账号', student.grade, student.school, student.department]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </p>
                            </div>
                        </div>
                        <dl className={styles.information}>
                            {information.map(([label, value]) => (
                                <div key={label}>
                                    <dt>{label}</dt>
                                    <dd>{value}</dd>
                                </div>
                            ))}
                        </dl>
                    </Card>
                    <CourseRecords student={student} demo={demo} />
                </div>
                <Card title="最近学习动态" className={styles.activity} classNames={{ body: styles.activityBody }}>
                    <div className={styles.activityScroll} tabIndex={0} aria-label="最近学习动态列表">
                        {events.length ? (
                            <ol className={styles.timeline}>
                                {events.map((event) => (
                                    <li key={event.id}>
                                        <div>{event.label}</div>
                                        <small>
                                            {displayLearningTime(event.at)}
                                            {event.actor && ' · ' + event.actor}
                                        </small>
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无学习动态" />
                        )}
                    </div>
                    <section className={styles.earned}>
                        <div className={styles.badgeHeading}>
                            <h2>已获徽章</h2>
                            <span>{student.badges.length} 枚</span>
                        </div>
                        {student.badges.length ? (
                            <div className={styles.badges}>
                                {student.badges.map((item) => (
                                    <button type="button" key={item.id} onClick={() => setBadge(item)}>
                                        <BadgeArt badge={item} />
                                        <span>{item.name}</span>
                                    </button>
                                ))}
                            </div>
                        ) : (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂未获得徽章" />
                        )}
                    </section>
                </Card>
            </div>
            <Modal
                open={Boolean(badge)}
                title={badge?.name}
                onCancel={() => setBadge(undefined)}
                footer={<Button onClick={() => setBadge(undefined)}>关闭</Button>}
            >
                {badge && (
                    <>
                        <p>{badge.description}</p>
                        <p>获得时间：{displayLearningTime(badge.earnedAt)}</p>
                    </>
                )}
            </Modal>
        </section>
    );
}

/** 读取当前学员，失败时提供重试和安全的名单返回路径。 */
function StudentRequest({ studentId }: { studentId: string }) {
    const [params] = useSearchParams();
    const [demo] = useState(isLearningPrototypePreview);
    const [load] = useState(
        () => (signal: AbortSignal) =>
            demo
                ? repository
                      .read(studentId, signal)
                      .then((sample) => sample ?? enrichPrototypeLearner(readProgressRosterFixture(studentId)))
                : readSharedStudentProgress(studentId, signal),
    );
    const { result, retry } = useRead(load);
    const back = (
        <Link data-admin-back="" to={{ pathname: learningProgressPath, search: params.toString() }}>
            <ArrowLeftOutlined /> 返回学习情况
        </Link>
    );
    if (!result) return <Spin size="large" aria-label="加载学员详情" />;
    if ('error' in result) {
        const forbidden = result.error instanceof Response && result.error.status === 403;
        return (
            <Result
                status={forbidden ? '403' : 'error'}
                title={forbidden ? '无权查看该学员' : '学员详情加载失败'}
                extra={
                    <>
                        {!forbidden && <Button onClick={retry}>重试</Button>} {back}
                    </>
                }
            />
        );
    }
    return result.value ? (
        <StudentProfile initial={result.value} demo={demo} />
    ) : (
        <Result status="404" title="未找到该学员" extra={back} />
    );
}

/** 以稳定学员 ID 切换详情，避免旧资料在新页面短暂显示。 */
export function LearningStudentDetail() {
    const { studentId = '' } = useParams();
    return <StudentRequest key={studentId} studentId={studentId} />;
}
