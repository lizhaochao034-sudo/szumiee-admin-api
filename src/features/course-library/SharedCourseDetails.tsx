/**
 * @fileoverview 展示共享课程概况或指定章节，并组合章节任务、大作业与资料面板。
 *
 * 课程正文由 CourseLibrary 读取后传入，本组件不发请求：章节任务经 SharedChapterTasks 写入后回读课程，
 * 大作业由 SharedCourseAssignments 访问 app/learning/assignments.py，资料面板读写当前管理员在浏览器保存的链接。
 */

import { ArrowLeftOutlined } from '@ant-design/icons';
import { Button, Empty, Modal, Space } from 'antd';
import { useId, useState } from 'react';
import type { CourseContent, CourseRecord } from '../learning-data/types';
import LearningResourcesPanel from '../learning-data/LearningResourcesPanel';
import ChapterReferenceLinks from './ChapterReferenceLinks';
import SharedChapterTasks from './SharedChapterTasks';
import SharedCourseAssignments from './SharedCourseAssignments';
import styles from './CourseLibrary.module.css';

/**
 * 根据 chapterId 渲染课程概况或章节任务页。
 *
 * 未选中章节时展示课程基本信息、章节目录、课程大作业和课程资料；选中章节后改为本章任务、
 * 本章资料与课程资料，并通过 openChapter 在章节之间切换。
 *
 * @param props 课程 ID、正文、当前章节、任务写入权限及写入后的回读函数。
 */
export default function SharedCourseDetails({
    courseId,
    content,
    chapterId,
    onSelectChapter,
    canWriteTasks,
    readOnlyVersion,
    reload,
    onEditChapter,
}: {
    courseId: string;
    content: CourseContent;
    chapterId?: string;
    onSelectChapter: (id?: string) => void;
    onEditChapter?: () => void;
    canWriteTasks: boolean;
    readOnlyVersion: boolean;
    reload?: (id: string) => Promise<CourseRecord>;
}) {
    const id = useId();
    const [settingsId, setSettingsId] = useState<string>();
    const chapterIndex = content.chapters.findIndex((item) => item.chapter_id === chapterId);
    // 章节可能已被新的课程正文删除，chapter 为空时回落到课程概况。
    const chapter = content.chapters[chapterIndex];
    const taskCount = content.chapters.reduce((count, item) => count + item.tasks.length, 0);
    // 共享课程名称允许为空，补默认文案避免标题与面包屑缺字。
    const name = content.name || '未命名课程';

    /**
     * 切换课程详情中的选中章节，并把正文区域滚回顶部。
     *
     * 章节内容较长时，切章后停留在上一章的滚动位置会看不到新章节标题。
     *
     * @param nextId 章节 ID，省略时清除选中并返回课程概况。
     */
    function openChapter(nextId?: string) {
        onSelectChapter(nextId);
        document.getElementById(id)?.closest('[role="region"]')?.scrollTo({ top: 0 });
    }

    const basicInfo = (
        <details className={styles.courseInfo} open>
            <summary>课程基本信息</summary>
            <div className={styles.courseFields}>
                <p className={styles.note}>
                    共享课程 · {content.chapters.length} 章 · {taskCount} 项任务
                </p>
                <dl className={styles.sharedFields}>
                    <div>
                        <dt>课程名称</dt>
                        <dd>{name}</dd>
                    </div>
                    <div>
                        <dt>课程等级</dt>
                        <dd>{content.level || '未提供'}</dd>
                    </div>
                    <div>
                        <dt>适用期次</dt>
                        <dd>{content.cohort_ids?.join('、') || '未提供'}</dd>
                    </div>
                    <div>
                        <dt>课程简介</dt>
                        <dd>{content.description || '未提供'}</dd>
                    </div>
                    {content['material_notes'] && (
                        <div>
                            <dt>学习材料说明</dt>
                            <dd>{content['material_notes']}</dd>
                        </div>
                    )}
                </dl>
            </div>
        </details>
    );

    // 章节视图同时挂载本章资料面板与课程资料面板，后者不传 chapter，用于查看课程级材料。
    return (
        <div id={id} className={styles.editorBody}>
            {!chapter ? (
                <>
                    {basicInfo}
                    <section className={styles.chapterDirectory} aria-labelledby={id + '-chapters'}>
                        <h2 id={id + '-chapters'}>
                            课程章节{' '}
                            <small className={styles.note}>
                                共 {content.chapters.length} 章 · {taskCount} 项任务
                            </small>
                        </h2>
                        {content.chapters.length ? (
                            <ul className={styles.chapterList}>
                                {content.chapters.map((item) => (
                                    <li key={item.chapter_id} className={styles.sharedChapterRow}>
                                        <button
                                            type="button"
                                            className={styles.chapterButton}
                                            onClick={() => openChapter(item.chapter_id)}
                                        >
                                            <span className={styles.number}>{item.displayNo || item.no}</span>
                                            <strong>{item.name || '未命名章节'}</strong>
                                        </button>
                                        <span className={styles.note}>{item.tasks.length} 项任务</span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无章节" />
                        )}
                    </section>
                    <SharedCourseAssignments courseId={courseId} readOnly={readOnlyVersion} />
                    <LearningResourcesPanel courseId={courseId} content={content} />
                </>
            ) : (
                <>
                    <header className={styles.taskHeader}>
                        <Button data-admin-back="" icon={<ArrowLeftOutlined />} onClick={() => openChapter()}>
                            返回课程章节
                        </Button>
                        <div className={styles.taskHeading}>
                            <p className={styles.note}>
                                {name} / 第 {chapterIndex + 1} 章 · 共 {content.chapters.length} 章
                            </p>
                            <h2>{chapter.name || '未命名章节'}</h2>
                        </div>
                        <Space size={6} wrap>
                            <Button
                                disabled={chapterIndex === 0}
                                onClick={() => openChapter(content.chapters[chapterIndex - 1]?.chapter_id)}
                            >
                                上一章
                            </Button>
                            <Button
                                disabled={chapterIndex === content.chapters.length - 1}
                                onClick={() => openChapter(content.chapters[chapterIndex + 1]?.chapter_id)}
                            >
                                下一章
                            </Button>
                            <Button onClick={() => setSettingsId(chapter.chapter_id)}>章节设置</Button>
                        </Space>
                    </header>
                    <section aria-label="本章要点">
                        <strong>本章要点</strong> <span>{chapter.description || '共享课程未提供本章要点'}</span>
                    </section>
                    {settingsId === chapter.chapter_id && (
                        <Modal
                            open
                            title="章节设置"
                            footer={
                                onEditChapter ? (
                                    <Button
                                        onClick={() => {
                                            setSettingsId(undefined);
                                            onEditChapter();
                                        }}
                                    >
                                        前往编辑本章信息
                                    </Button>
                                ) : null
                            }
                            onCancel={() => setSettingsId(undefined)}
                        >
                            <dl className={styles.sharedFields}>
                                <div>
                                    <dt>章节位置</dt>
                                    <dd>
                                        第 {chapterIndex + 1} 章 · 共 {content.chapters.length} 章
                                    </dd>
                                </div>
                                <div>
                                    <dt>章节名称</dt>
                                    <dd>{chapter.name || '未命名章节'}</dd>
                                </div>
                                <div>
                                    <dt>本章要点</dt>
                                    <dd>{chapter.description || '共享课程未提供本章要点'}</dd>
                                </div>
                                <div>
                                    <dt>任务数量</dt>
                                    <dd>{chapter.tasks.length}</dd>
                                </div>
                            </dl>
                        </Modal>
                    )}
                    <SharedChapterTasks
                        key={chapter.chapter_id}
                        courseId={courseId}
                        chapter={chapter}
                        canWrite={canWriteTasks && !!reload}
                        reload={reload ? () => reload(courseId) : undefined}
                    />
                    <ChapterReferenceLinks links={chapter['references']} materials={chapter['library_materials']} />
                    <LearningResourcesPanel
                        courseId={courseId}
                        content={content}
                        chapter={{ ...chapter, references: [] }}
                        collapsible
                    />
                    <LearningResourcesPanel courseId={courseId} content={content} />
                </>
            )}
        </div>
    );
}
