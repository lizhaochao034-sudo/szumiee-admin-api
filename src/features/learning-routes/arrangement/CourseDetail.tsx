// 展示课程章节、作业与资料。
import SharedCourseAssignments from '../../course-library/SharedCourseAssignments';
import LearningResourcesPanel from '../../learning-data/LearningResourcesPanel';
import { ArrowLeftOutlined, RightOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useState } from 'react';
import type { CourseContent } from '../../learning-data/types';
import { Text } from './RouteText';

/**
 * 展示课程章节、任务和相关资源。
 * 共享课程同时展示大作业入口；章节维护根据调用方提供的回调开放。
 *
 * @param props 课程内容、版本和章节编辑回调。
 * @returns 对应课程或当前章节的详情。
 */
export function CourseDetail({
    courseId,
    shared,
    content,
    version,
    openEditor,
    editSharedChapter,
    disabled,
}: {
    courseId: string;
    shared: boolean;
    content: CourseContent;
    version?: number;
    openEditor?: (chapterId: string) => void;
    editSharedChapter?: (chapterId: string) => void;
    disabled?: boolean;
}) {
    const [chapterId, setChapterId] = useState<string | null>(null);
    const chapter = content.chapters.find((item) => item.chapter_id === chapterId);
    if (chapter)
        return (
            <>
                <div className="lr-chapter-heading">
                    <Button data-admin-back="" onClick={() => setChapterId(null)}>
                        <ArrowLeftOutlined /> 返回章节
                    </Button>
                    <strong>
                        {chapter.displayNo || '第' + chapter.no + '章'} · {chapter.name}
                    </strong>
                    {openEditor && (
                        <Button disabled={disabled} onClick={() => openEditor(chapter.chapter_id)}>
                            维护章节任务
                        </Button>
                    )}
                    {editSharedChapter && (
                        <Button disabled={disabled} onClick={() => editSharedChapter(chapter.chapter_id)}>
                            {version === undefined ? '编辑本章任务' : '前往课程草稿'}
                        </Button>
                    )}
                </div>
                {version !== undefined && <Text type="secondary">正在查看路线引用的 v{version}</Text>}
                {!shared && version === undefined && chapter.description && (
                    <div className="lr-description">{chapter.description}</div>
                )}
                {shared && <strong>本章任务</strong>}
                {chapter.tasks.length ? (
                    <ol className="lr-tasks">
                        {chapter.tasks.map((task, index) => (
                            <li key={task.task_id}>
                                <span className="lr-number" aria-hidden={version !== undefined}>
                                    {task.displayNo || (version === undefined ? task.no : index + 1)}
                                </span>
                                <div>
                                    <Text strong>{task.name}</Text>
                                    <div>
                                        <Text type="secondary">
                                            预计 {task.estimated_minutes} 分钟 ·{' '}
                                            {task.counts_toward_progress ? '计入进度' : '不计入进度'}
                                        </Text>
                                    </div>
                                    {task.description && <div className="lr-description">{task.description}</div>}
                                </div>
                            </li>
                        ))}
                    </ol>
                ) : (
                    <Text type="secondary">本章暂无任务</Text>
                )}
                {shared && <LearningResourcesPanel courseId={courseId} content={content} chapter={chapter} />}
            </>
        );
    return (
        <>
            <div className="lr-chapter-heading">
                <strong>课程章节</strong>
            </div>
            {content.chapters.length ? (
                <div className="lr-chapters">
                    {content.chapters.map((item) => (
                        <button
                            key={item.chapter_id}
                            type="button"
                            disabled={disabled}
                            onClick={() => (openEditor ? openEditor(item.chapter_id) : setChapterId(item.chapter_id))}
                        >
                            <span className="lr-number" aria-hidden={version !== undefined}>
                                {item.displayNo || item.no}
                            </span>
                            <strong>{item.name}</strong>
                            <small>{item.tasks.length}项任务</small>
                            <RightOutlined aria-hidden />
                        </button>
                    ))}
                </div>
            ) : (
                <Text type="secondary">暂无章节</Text>
            )}
            {content.description && (
                <details className="lr-course-description">
                    <summary>课程说明</summary>
                    <div className="lr-description">{content.description}</div>
                </details>
            )}
            {shared && (
                <div className="lr-course-extras">
                    <SharedCourseAssignments courseId={courseId} readOnly />
                    <LearningResourcesPanel courseId={courseId} content={content} collapsible />
                </div>
            )}
        </>
    );
}
