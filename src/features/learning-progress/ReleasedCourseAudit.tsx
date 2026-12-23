// 读取发布版本的统计口径和稳定账号名单。
import { Alert, Button, Modal, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { readProgress } from './progressApi';
import type { ReleasedCourse } from './useReleasedStats';
import styles from './ProgressRoster.module.css';

const groups = [
    ['expected', '应学'],
    ['learning', '在学'],
    ['completed', '已学完'],
    ['not_started', '未开始 / 无记录'],
    ['unknown', '进度待核对'],
    ['history', '范围内退出培训历史（不计分母）'],
] as const;

type Person = { account_id: string; name: string | null; username: string | null; percent: number | null };
type Audit = Pick<ReleasedCourse, 'expected' | 'learning' | 'completed' | 'completion_percent'> & {
    groups: {
        expected: Person[];
        learning: Person[] | null;
        completed: Person[] | null;
        not_started: Person[] | null;
        unknown: Person[];
        history: Person[] | null;
    };
};
type Result = { data: Audit } | { error: string };

function AuditContents({ data }: { data: Audit }) {
    const expected = data['expected'];
    const completed = data['completed'];
    const percent = data['completion_percent'];
    const proportion =
        expected === 0
            ? '—（应学为 0）'
            : completed == null || percent == null
              ? '—'
              : completed + ' ÷ ' + expected + ' = ' + percent + '%';

    return (
        <>
            <p>完成率 = 已学完 ÷ 应学。完成比例：{proportion}。</p>
            {groups.map(([key, label]) => {
                const entries = data['groups'][key];
                const count =
                    key === 'expected' || key === 'learning' || key === 'completed' ? data[key] : entries?.length;

                return (
                    <section key={key}>
                        <h3>
                            {label} · {count == null ? '—' : count + ' 人'}
                        </h3>
                        {entries == null ? (
                            <p>名单暂不可用</p>
                        ) : !entries.length ? (
                            <p>暂无人员</p>
                        ) : (
                            <ul>
                                {entries.map((person) => (
                                    <li key={person['account_id']}>
                                        {person['name'] || '未填写姓名'} · {person['username'] || '暂无账号'}{' '}
                                        <small>
                                            {person['account_id']} ·{' '}
                                            {person['percent'] == null ? '进度待核对' : person['percent'] + '%'}
                                        </small>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                );
            })}
        </>
    );
}

// 展示所选发布课程及院校的名单，关闭时取消请求。
// @param props 发布课程、统计院校及关闭动作。
// @returns 可重试的核对弹窗。
export default function ReleasedCourseAudit({
    course,
    school,
    onClose,
}: {
    course: ReleasedCourse;
    school: string;
    onClose: () => void;
}) {
    const [result, setResult] = useState<Result>();
    const [attempt, setAttempt] = useState(0);
    const version = course['version_id'];
    const routeId = course['route_id'];
    const courseId = course['course_id'];

    useEffect(() => {
        if (!version) return;

        const controller = new AbortController();
        const query = new URLSearchParams({ route_id: routeId, course_id: courseId, version_id: version });

        if (school) query.set('school', school);
        void (async () => {
            const response = await readProgress(
                '/api/auth/learning/progress/released-course-audit?' + query,
                controller.signal,
            );

            if (!response.ok) throw new Error('课程名单读取失败（HTTP ' + response.status + '）');

            const data: Audit = await response.json();

            if (
                !data?.['groups'] ||
                groups.some(([key]) => {
                    const entries = data['groups'][key];
                    // 发布资料缺失时，应学和待核对名单仍由接口提供。
                    const isRequired = key === 'expected' || key === 'unknown';

                    return !Array.isArray(entries) && (isRequired || entries !== null);
                })
            )
                throw new Error('课程名单响应格式无效');
            if (!controller.signal.aborted) setResult({ data });
        })().catch((cause: Error) => {
            if (!controller.signal.aborted) setResult({ error: cause.message });
        });
        return () => controller.abort();
    }, [attempt, courseId, routeId, school, version]);

    return (
        <Modal
            open
            title="核对课程统计"
            width={720}
            onCancel={onClose}
            footer={<Button onClick={onClose}>关闭</Button>}
        >
            <div className={styles['audit']}>
                <h2>
                    {course['stage']} · {course['name']}
                </h2>
                <p>
                    {course['route_name']} · 统计院校：{school || '全部院校'}
                </p>
                {!version ? (
                    <Alert type="warning" title="发布版本暂缺，无法读取核对名单" />
                ) : !result ? (
                    <Spin aria-label="读取课程名单" />
                ) : 'error' in result ? (
                    <Alert
                        type="error"
                        title={result['error']}
                        action={
                            <Button
                                onClick={() => {
                                    setResult(undefined);
                                    setAttempt((value) => value + 1);
                                }}
                            >
                                重试读取名单
                            </Button>
                        }
                    />
                ) : (
                    <AuditContents data={result['data']} />
                )}
            </div>
        </Modal>
    );
}
