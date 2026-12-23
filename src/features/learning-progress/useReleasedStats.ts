// 按发布快照读取课程统计，并隔离迟到响应。
import { useEffect, useState } from 'react';
import { readProgress } from './progressApi';

export type ReleasedCourse = {
    route_id: string;
    route_name: string;
    stage: string;
    course_id: string;
    version_id: string | null;
    name: string;
    expected: number;
    learning: number | null;
    completed: number | null;
    completion_percent: number | null;
};

type ReleasedStats = { learning: number | null; courses: ReleasedCourse[] };

// 以独立院校参数读取发布快照统计，并隔离迟到请求。
export function useReleasedStats(route: string, school: string, enabled: boolean, attempt: number) {
    const key = JSON.stringify([route, school, attempt]);
    const [result, setResult] = useState<{ key: string; data?: ReleasedStats; error?: string }>();
    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const query = new URLSearchParams();
        if (route) query.set('route_id', route);
        if (school) query.set('school', school);
        void (async () => {
            const response = await readProgress(
                '/api/auth/learning/progress/released-course-stats' + (query.size ? '?' + query : ''),
                controller.signal,
            );
            if (!response.ok) throw new Error('发布课程统计读取失败（HTTP ' + response.status + '）');
            const data: ReleasedStats = await response.json();
            if (!controller.signal.aborted) setResult({ key, data });
        })().catch((error: Error) => {
            if (!controller.signal.aborted) setResult({ key, error: error.message });
        });
        return () => controller.abort();
    }, [enabled, key, route, school]);
    return result?.key === key ? result : undefined;
}
