// 学习路线筛选课程草稿候选项。
import { useEffect, useState } from 'react';
import type { SharedRoute, SharedRouteDetail } from '../learning-data/sharedCourseRepository';
import { requestResource, useListing } from './transport';
import type { CourseChoice } from './uploadCourseBinding';

// @param props 当前课程与选择变更回调。
// @returns 可选的路线筛选及课程选择。
export function UploadCoursePicker({
    value,
    onChange,
}: {
    value?: CourseChoice;
    onChange: (value?: CourseChoice) => void;
}) {
    const [enabled, setEnabled] = useState(false);
    const [routeId, setRouteId] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [routeResult, setRouteResult] = useState<{ items?: CourseChoice[]; error?: string }>();
    const routes = useListing<SharedRoute>(enabled ? 'learning/routes?limit=100' : null, attempt, true);
    const courses = useListing<CourseChoice>(enabled && !routeId ? 'learning/courses?limit=100' : null, attempt, true);

    useEffect(() => {
        if (!enabled || !routeId) return;
        const controller = new AbortController();
        const path = 'learning/routes/' + encodeURIComponent(routeId);

        requestResource(path, { signal: controller.signal })
            .then(async (response) => {
                const route: SharedRouteDetail = await response.json();
                const entries = route['stages'].flatMap((stage) => stage['courses']);
                const items = [...new Map(entries.map((course) => [course['course_id'], course])).values()];

                if (!controller.signal.aborted) setRouteResult({ items });
            })
            .catch((error) => {
                if (!controller.signal.aborted) setRouteResult({ error: String(error) });
            });

        return () => controller.abort();
    }, [attempt, enabled, routeId]);

    const items = routeId ? routeResult?.['items'] : courses?.['page']?.['items'];
    const error = routes?.['error'] ?? (routeId ? routeResult?.['error'] : courses?.['error']);

    return (
        <div className="library-upload-location">
            <button
                type="button"
                aria-expanded={enabled}
                onClick={() => {
                    setEnabled(!enabled);
                    setRouteId('');
                    setRouteResult(undefined);
                    onChange(undefined);
                }}
            >
                {enabled ? '收起课程关联' : '选择课程草稿（选填）'}
            </button>
            {enabled && (
                <>
                    <label>
                        学习路线筛选
                        <select
                            aria-label="学习路线筛选"
                            value={routeId}
                            onChange={(event) => {
                                setRouteId(event.target.value);
                                setRouteResult(undefined);
                                onChange(undefined);
                            }}
                        >
                            <option value="">所有课程</option>
                            {routes?.['page']?.['items']
                                .filter((route) => route['status'] !== 'archived')
                                .map((route) => (
                                    <option key={route['route_id']} value={route['route_id']}>
                                        {route['name']}
                                    </option>
                                ))}
                        </select>
                    </label>
                    <label>
                        关联课程草稿
                        <select
                            aria-label="关联课程草稿"
                            value={value?.['course_id'] ?? ''}
                            disabled={!items}
                            onChange={(event) =>
                                onChange(items?.find((course) => course['course_id'] === event.target.value))
                            }
                        >
                            <option value="">{items ? '仅上传到资料库' : '课程暂不可选'}</option>
                            {items?.map((course) => (
                                <option key={course['course_id']} value={course['course_id']}>
                                    {course['name']}
                                </option>
                            ))}
                        </select>
                    </label>
                    {error && (
                        <p role="alert">
                            关联选项读取失败。
                            <button
                                type="button"
                                onClick={() => {
                                    setRouteResult(undefined);
                                    onChange(undefined);
                                    setAttempt((value) => value + 1);
                                }}
                            >
                                重试读取
                            </button>
                        </p>
                    )}
                    <small>路线仅用于筛选课程。附件保存到课程草稿，生效需走现有发布流程。</small>
                </>
            )}
        </div>
    );
}
