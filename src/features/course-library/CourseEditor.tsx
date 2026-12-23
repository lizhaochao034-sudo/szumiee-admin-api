/**
 * @fileoverview 编辑独立课程的章节、任务与资料关联。
 *
 * 正文由父组件持有并通过 onChange 回写，本组件既不保存也不提交；资料候选来自注入的
 * LearningRepository.listResourceOptions，校验与序号整理复用 courseEditorModel.ts。
 * 共享课程由 SharedCourseDetails 展示，不经过本编辑器。
 */

import { ArrowDownOutlined, ArrowLeftOutlined, ArrowUpOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Empty, Form, Input, InputNumber, Modal, Popconfirm, Select, Space } from 'antd';
import { useEffect, useId, useState } from 'react';
import type { CourseContent, LearningRepository, LearningResource, Task } from '../learning-data/types';
import { moveItem, renumber, safeResourceUrl, validateCourseEditor } from './courseEditorModel';
import { ChapterResources, CourseResourceLibrary } from './CourseResources';
import styles from './CourseLibrary.module.css';

/** 课程编辑器的属性：正文与变更回调由父组件持有，资料候选随 repo 注入。 */
type Props = {
    content: CourseContent;
    repo: LearningRepository;
    initialChapterId?: string;
    disabled: boolean;
    validationMode?: 'draft' | 'version';
    periodOptions: string[];
    onChange: (content: CourseContent) => void;
};

/**
 * 维护独立课程正文草稿的表单、章节目录与任务列表。
 *
 * 章节和任务只在本地草稿中增删改，保存与版本处理交给父组件；disabled 为真时整体只读，
 * validationMode 存在时才计算并展示校验提示。
 *
 * @param props 正文、资料仓库、初始章节、编辑权限、校验模式、期次候选与变更回调。
 */
export default function CourseEditor({
    content,
    repo,
    initialChapterId,
    disabled,
    validationMode,
    periodOptions,
    onChange,
}: Props) {
    const id = useId();
    const [chapterId, setChapterId] = useState(initialChapterId);
    const [selectedChapters, setSelectedChapters] = useState<string[]>([]);
    const [resources, setResources] = useState<{ options: LearningResource[]; error?: string }>();
    // 入口章节可能来自旧链接，仅在首次渲染时判断一次，后续编辑不再重新计算。
    const [chapterEntryMissing] = useState(() =>
        Boolean(initialChapterId && !content.chapters.some((item) => item.chapter_id === initialChapterId)),
    );

    // 切换资料仓库时忽略先前仓库尚未返回的结果。
    useEffect(() => {
        let current = true;
        void repo.listResourceOptions().then(
            (options) => {
                if (current) setResources({ options });
            },
            (issue: unknown) => {
                if (current)
                    setResources({ options: [], error: issue instanceof Error ? issue.message : '请稍后再试。' });
            },
        );
        return () => {
            current = false;
        };
    }, [repo]);
    const [settingsId, setSettingsId] = useState<string>();
    const [taskId, setTaskId] = useState<string>();
    const chapter = content.chapters.find((item) => item.chapter_id === chapterId);
    const settingsChapter = content.chapters.find((item) => item.chapter_id === settingsId);
    const editingTask = chapter?.tasks.find((item) => item.task_id === taskId);
    const chapterIndex = content.chapters.findIndex((item) => item.chapter_id === chapterId);
    const selected = content.chapters.filter((item) => selectedChapters.includes(item.chapter_id));
    const selectedTaskCount = selected.reduce((count, item) => count + item.tasks.length, 0);
    const taskCount = content.chapters.reduce((count, item) => count + item.tasks.length, 0);
    // 是否显示校验结果由父组件决定，草稿编辑阶段不提前标红。
    const errors = validationMode ? validateCourseEditor(content, validationMode) : undefined;
    /**
     * 查询字段错误文案。
     *
     * 键必须与 courseEditorModel.ts 中的登记键一致，章节和任务使用各自的 ID。
     *
     * @param key 校验使用的字段名或实体 ID。
     * @returns 错误文案，无错误时返回 undefined。
     */
    const error = (key: string) => errors?.get(key)?.message;
    /**
     * 合并课程字段并回写父组件。
     *
     * 课程级字段（名称、等级、期次、简介、链接）经由它更新，使正文保持受控并同步给父组件。
     *
     * @param fields 本次修改的课程字段。
     */
    const patch = (fields: Partial<CourseContent>) => onChange({ ...content, ...fields });
    /**
     * 替换章节数组并按当前顺序重排序号。
     *
     * 新增、删除、移动章节以及章节设置都经过这里，避免界面序号与实际顺序脱节。
     *
     * @param chapters 当前排序的章节列表。
     */
    const setChapters = (chapters: CourseContent['chapters']) => patch({ chapters: renumber(chapters) });
    /**
     * 合并当前章节的字段改动。
     *
     * 章节资料面板通过它写回，找不到当前章节时静默忽略。
     *
     * @param fields 本次修改的章节字段。
     */
    const patchChapter = (fields: Partial<CourseContent['chapters'][number]>) => {
        if (chapter)
            setChapters(
                content.chapters.map((item) =>
                    item.chapter_id === chapter.chapter_id ? { ...item, ...fields } : item,
                ),
            );
    };
    /**
     * 替换当前章节的任务数组。
     *
     * 任务数组整体替换，交由 setChapters 统一重排任务序号。
     *
     * @param tasks 当前排序的任务列表。
     */
    const setTasks = (tasks: Task[]) => patchChapter({ tasks });
    /**
     * 按 ID 更新当前章节中的任务。
     *
     * 任务设置弹窗的每个输入都立即回写草稿，关闭弹窗不触发保存。
     *
     * @param taskId 要更新的任务 ID。
     * @param fields 本次修改的任务字段。
     */
    const patchTask = (taskId: string, fields: Partial<Task>) => {
        if (chapter) setTasks(chapter.tasks.map((task) => (task.task_id === taskId ? { ...task, ...fields } : task)));
    };

    /**
     * 打开指定章节，未指定时返回章节目录。
     *
     * 同时清除任务弹窗目标，并把正文区域滚回顶部，避免停留在上一章的滚动位置。
     *
     * @param nextId 要打开的章节 ID，省略时关闭章节视图。
     */
    function openChapter(nextId?: string) {
        setChapterId(nextId);
        setTaskId(undefined);
        document
            .getElementById(id + '-body')
            ?.closest('[role="region"]')
            ?.scrollTo({ top: 0 });
    }

    /**
     * 从草稿中移除目标章节，并同步选中状态。
     *
     * 单章删除与批量删除共用；删除的正是当前章节时回到目录，避免停在不存在的章节上。
     *
     * @param ids 要移除的章节 ID。
     */
    function deleteChapters(ids: string[]) {
        const deleted = new Set(ids);
        setChapters(content.chapters.filter((item) => !deleted.has(item.chapter_id)));
        setSelectedChapters((current) => current.filter((item) => !deleted.has(item)));
        if (chapterId && deleted.has(chapterId)) openChapter();
    }

    // 进入章节视图后折叠课程基本信息，把空间让给任务列表。
    const basicInfo = (
        <details key={chapter ? 'task-info' : 'directory-info'} className={styles.courseInfo} open={!chapter}>
            <summary>课程基本信息</summary>
            <div className={styles.courseFields}>
                <p className={styles.note}>
                    独立课程 · {content.chapters.length} 章 · {taskCount} 项任务
                </p>
                <div className={styles.fields}>
                    <Form.Item
                        label="课程名称"
                        htmlFor={id + '-name'}
                        required
                        validateStatus={error('name') ? 'error' : undefined}
                        help={error('name')}
                    >
                        <Input
                            id={id + '-name'}
                            value={content.name}
                            maxLength={200}
                            onChange={(event) => patch({ name: event.target.value })}
                        />
                    </Form.Item>
                    <Form.Item
                        label="课程等级"
                        htmlFor={id + '-level'}
                        validateStatus={error('level') ? 'error' : undefined}
                        help={error('level')}
                    >
                        <Select
                            id={id + '-level'}
                            placeholder="选择等级"
                            allowClear
                            value={content.level || undefined}
                            options={[
                                ...new Set(['初阶', '中阶', '高阶', '卓越', ...(content.level ? [content.level] : [])]),
                            ].map((value) => ({ value }))}
                            onChange={(level) => patch({ level: level ?? '' })}
                        />
                    </Form.Item>
                </div>
                <Form.Item
                    label="适用期次"
                    htmlFor={id + '-cohorts'}
                    validateStatus={error('cohort_ids') ? 'error' : undefined}
                    help={error('cohort_ids')}
                    extra="可选已有路线期次，或输入新期次后按回车添加。保存为可用版本时必填。"
                >
                    <Select
                        id={id + '-cohorts'}
                        mode="tags"
                        value={content.cohort_ids ?? []}
                        options={periodOptions.map((value) => ({ value }))}
                        onChange={(values: string[]) =>
                            patch({ cohort_ids: [...new Set(values.map((value) => value.trim()).filter(Boolean))] })
                        }
                    />
                </Form.Item>
                <div className={styles.fields}>
                    <Form.Item label="课程简介" htmlFor={id + '-description'} className={styles.lastField}>
                        <Input.TextArea
                            id={id + '-description'}
                            autoSize={{ minRows: 3, maxRows: 5 }}
                            value={content.description}
                            onChange={(event) => patch({ description: event.target.value })}
                        />
                    </Form.Item>
                    <Form.Item label="学习材料说明" htmlFor={id + '-material-notes'} className={styles.lastField}>
                        <Input.TextArea
                            id={id + '-material-notes'}
                            autoSize={{ minRows: 3, maxRows: 5 }}
                            maxLength={10000}
                            value={content.material_notes ?? ''}
                            onChange={(event) => patch({ material_notes: event.target.value })}
                        />
                    </Form.Item>
                </div>
            </div>
        </details>
    );

    // 课程级资料选择器在目录视图与章节视图复用同一份节点。
    const library = (
        <CourseResourceLibrary
            state={resources}
            selected={content.resource_ids ?? []}
            disabled={disabled}
            onChange={(resource_ids) => patch({ resource_ids })}
        />
    );

    return (
        <Form
            id={id + '-body'}
            layout="vertical"
            disabled={disabled}
            component="div"
            requiredMark={false}
            className={styles.editorBody}
        >
            {errors && errors.size > 0 && (
                <Alert
                    type="error"
                    showIcon
                    title="请修正以下内容后再保存"
                    description={
                        <ul className={styles.errors}>
                            {[...errors].map(([key, item]) => (
                                <li key={key}>
                                    {item.location}：{item.message}
                                </li>
                            ))}
                        </ul>
                    }
                />
            )}
            {chapterEntryMissing && (
                <Alert type="info" showIcon title="该章节已不在当前编辑内容中，请从章节目录选择。" closable />
            )}
            {!chapter && basicInfo}
            {!chapter ? (
                <section className={styles.chapterDirectory} aria-labelledby={id + '-chapters-title'}>
                    <div className={styles.bar}>
                        <h2 id={id + '-chapters-title'}>
                            课程章节{' '}
                            <small className={styles.note}>
                                共 {content.chapters.length} 章 · {taskCount} 项任务
                            </small>
                        </h2>
                        <Button
                            icon={<PlusOutlined />}
                            disabled={disabled || content.chapters.length >= 500}
                            onClick={() => {
                                const chapter_id = crypto.randomUUID();
                                setChapters([
                                    ...content.chapters,
                                    { chapter_id, name: '', no: content.chapters.length + 1, tasks: [] },
                                ]);
                                setSettingsId(chapter_id);
                            }}
                        >
                            新增章节
                        </Button>
                    </div>
                    {content.chapters.length === 0 && (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无章节" />
                    )}
                    <div className={styles.selectionBar}>
                        <Space size={10} wrap>
                            <Checkbox
                                aria-label="全选当前课程章节"
                                disabled={disabled || !content.chapters.length}
                                checked={selected.length > 0 && selected.length === content.chapters.length}
                                indeterminate={selected.length > 0 && selected.length < content.chapters.length}
                                onChange={(event) =>
                                    setSelectedChapters(
                                        event.target.checked ? content.chapters.map((item) => item.chapter_id) : [],
                                    )
                                }
                            >
                                全选
                            </Checkbox>
                            <span className={styles.note} aria-live="polite">
                                已选 {selected.length} 章
                            </span>
                        </Space>
                        <Space wrap>
                            <Button
                                size="small"
                                disabled={disabled || !selected.length}
                                onClick={() => setSelectedChapters([])}
                            >
                                取消选择
                            </Button>
                            <Popconfirm
                                title="批量删除章节"
                                description={
                                    <div className={styles.batchSummary}>
                                        <p>
                                            将删除 {selected.length} 章及其中 {selectedTaskCount} 项任务。
                                        </p>
                                        <ul>
                                            {selected.map((item) => (
                                                <li key={item.chapter_id}>
                                                    第 {item.no} 章 · {item.name || '未命名章节'}
                                                </li>
                                            ))}
                                        </ul>
                                        <p>保存课程后生效，已有版本保持原样。</p>
                                    </div>
                                }
                                okText="删除章节"
                                cancelText="取消"
                                okButtonProps={{ className: 'admin-remove-solid', danger: true }}
                                disabled={disabled || !selected.length}
                                onConfirm={() => deleteChapters(selected.map((item) => item.chapter_id))}
                            >
                                <Button data-admin-remove size="small" danger disabled={disabled || !selected.length}>
                                    批量删除
                                </Button>
                            </Popconfirm>
                        </Space>
                    </div>
                    <ul className={styles.chapterList}>
                        {content.chapters.map((item, index) => {
                            const hasError = Boolean(
                                error(item.chapter_id) ||
                                error(item.chapter_id + '-tasks') ||
                                item.tasks.some((task) => error(task.task_id) || error(task.task_id + '-minutes')),
                            );
                            return (
                                <li key={item.chapter_id} className={styles.chapterRow}>
                                    <Checkbox
                                        aria-label={'选择第 ' + item.no + ' 章 ' + item.name}
                                        disabled={disabled}
                                        checked={selectedChapters.includes(item.chapter_id)}
                                        onChange={(event) =>
                                            setSelectedChapters(
                                                event.target.checked
                                                    ? [...selectedChapters, item.chapter_id]
                                                    : selectedChapters.filter((value) => value !== item.chapter_id),
                                            )
                                        }
                                    />
                                    <button
                                        type="button"
                                        className={styles.chapterButton}
                                        onClick={() => openChapter(item.chapter_id)}
                                    >
                                        <span className={styles.number}>{item.no}</span>
                                        <strong>{item.name.trim() || '未命名章节'}</strong>
                                    </button>
                                    <span className={styles.note}>
                                        {hasError ? '待修正 · ' : ''}
                                        {item.tasks.length} 项任务
                                    </span>
                                    <Space size={4} wrap>
                                        <OrderActions
                                            label={'第 ' + item.no + ' 章'}
                                            index={index}
                                            total={content.chapters.length}
                                            disabled={disabled}
                                            move={(offset) => setChapters(moveItem(content.chapters, index, offset))}
                                        />
                                        <Button type="link" onClick={() => setSettingsId(item.chapter_id)}>
                                            设置
                                        </Button>
                                        <Popconfirm
                                            title="删除本章及全部任务？"
                                            description="保存课程后，本次删除才会生效。"
                                            okText="删除"
                                            cancelText="取消"
                                            okButtonProps={{ className: 'admin-remove-solid', danger: true }}
                                            disabled={disabled}
                                            onConfirm={() => deleteChapters([item.chapter_id])}
                                        >
                                            <Button data-admin-remove type="link" danger>
                                                删除
                                            </Button>
                                        </Popconfirm>
                                    </Space>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ) : (
                <>
                    <header className={styles.taskHeader}>
                        <Button data-admin-back="" icon={<ArrowLeftOutlined />} onClick={() => openChapter()}>
                            返回课程章节
                        </Button>
                        <div className={styles.taskHeading}>
                            <p className={styles.note}>
                                {content.name || '未命名课程'} / 第 {chapter.no} 章 · 共 {content.chapters.length} 章
                            </p>
                            <h2>{chapter.name.trim() || '未命名章节'}</h2>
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
                    <section className={styles.taskPanel} aria-labelledby={id + '-tasks-title'}>
                        <div className={styles.chapterPoints}>
                            <strong>本章要点</strong>
                            <p>{chapter.description || '尚未填写'}</p>
                        </div>
                        <div className={styles.bar}>
                            <h3 id={id + '-tasks-title'}>
                                本章任务 <small className={styles.note}>共 {chapter.tasks.length} 项</small>
                            </h3>
                            <Button
                                icon={<PlusOutlined />}
                                disabled={disabled || chapter.tasks.length >= 200}
                                onClick={() => {
                                    const task_id = crypto.randomUUID();
                                    setTasks([
                                        ...chapter.tasks,
                                        {
                                            task_id,
                                            name: '',
                                            description: '',
                                            estimated_minutes: 0,
                                            counts_toward_progress: true,
                                            no: chapter.tasks.length + 1,
                                        },
                                    ]);
                                    setTaskId(task_id);
                                }}
                            >
                                新增任务
                            </Button>
                        </div>
                        {chapter.tasks.length === 0 && (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本章暂无任务" />
                        )}
                        <ul className={styles.chapterList}>
                            {chapter.tasks.map((task, index) => (
                                <li key={task.task_id} className={styles.taskRow}>
                                    <span className={styles.number}>{task.no}</span>
                                    <div className={styles.taskLabel}>
                                        <span>{task.name.trim() || '未命名任务'}</span>
                                        {(error(task.task_id) || error(task.task_id + '-minutes')) && (
                                            <small className={styles.note}>待修正</small>
                                        )}
                                        {task.estimated_minutes > 0 && (
                                            <small className={styles.duration}>{task.estimated_minutes} 分钟</small>
                                        )}
                                    </div>
                                    <Space size={4} wrap>
                                        <OrderActions
                                            label={'任务 ' + task.no}
                                            index={index}
                                            total={chapter.tasks.length}
                                            disabled={disabled}
                                            move={(offset) => setTasks(moveItem(chapter.tasks, index, offset))}
                                        />
                                        <Button type="link" onClick={() => setTaskId(task.task_id)}>
                                            修改
                                        </Button>
                                        <Popconfirm
                                            title="删除这项任务？"
                                            okText="删除"
                                            cancelText="取消"
                                            okButtonProps={{ className: 'admin-remove-solid', danger: true }}
                                            disabled={disabled}
                                            onConfirm={() =>
                                                setTasks(chapter.tasks.filter((item) => item.task_id !== task.task_id))
                                            }
                                        >
                                            <Button data-admin-remove type="link" danger>
                                                删除
                                            </Button>
                                        </Popconfirm>
                                    </Space>
                                </li>
                            ))}
                        </ul>
                    </section>
                    <ChapterResources
                        key={chapter.chapter_id}
                        chapter={chapter}
                        state={resources}
                        disabled={disabled}
                        onChange={patchChapter}
                    />
                    {library}
                    {basicInfo}
                </>
            )}
            {!chapter && (
                <>
                    <details className={styles.courseInfo} open={Boolean(error('web_url') || error('disk_url'))}>
                        <summary>课程资源设置</summary>
                        <div className={styles.courseFields + ' ' + styles.fields}>
                            {(
                                [
                                    { key: 'web_url', label: '网课链接' },
                                    { key: 'disk_url', label: '网盘链接' },
                                ] as const
                            ).map(({ key, label }) => (
                                <Form.Item
                                    key={key}
                                    label={label}
                                    htmlFor={id + '-' + key}
                                    validateStatus={error(key) ? 'error' : undefined}
                                    help={error(key)}
                                    extra={
                                        safeResourceUrl(content[key]) && (
                                            <a
                                                href={safeResourceUrl(content[key])}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                            >
                                                打开{label}
                                            </a>
                                        )
                                    }
                                >
                                    <Input
                                        id={id + '-' + key}
                                        type="url"
                                        placeholder="https://"
                                        value={content[key] ?? ''}
                                        onChange={(event) => patch({ [key]: event.target.value })}
                                    />
                                </Form.Item>
                            ))}
                        </div>
                    </details>
                    {library}
                </>
            )}
            <Modal
                title="章节设置"
                open={Boolean(settingsChapter)}
                onCancel={() => setSettingsId(undefined)}
                footer={
                    <Button type="primary" onClick={() => setSettingsId(undefined)}>
                        完成
                    </Button>
                }
                destroyOnHidden
            >
                {settingsChapter && (
                    <Form layout="vertical" component="div" disabled={disabled}>
                        <Form.Item
                            label="章节名称"
                            htmlFor={id + '-chapter'}
                            required
                            validateStatus={error(settingsChapter.chapter_id) ? 'error' : undefined}
                            help={error(settingsChapter.chapter_id)}
                        >
                            <Input
                                id={id + '-chapter'}
                                value={settingsChapter.name}
                                maxLength={200}
                                disabled={disabled}
                                onChange={(event) => {
                                    setChapters(
                                        content.chapters.map((item) =>
                                            item.chapter_id === settingsChapter.chapter_id
                                                ? { ...item, name: event.target.value }
                                                : item,
                                        ),
                                    );
                                }}
                            />
                        </Form.Item>
                        <Form.Item label="本章要点" htmlFor={id + '-chapter-description'}>
                            <Input.TextArea
                                id={id + '-chapter-description'}
                                autoSize={{ minRows: 3, maxRows: 5 }}
                                value={settingsChapter.description ?? ''}
                                maxLength={2000}
                                onChange={(event) =>
                                    setChapters(
                                        content.chapters.map((item) =>
                                            item.chapter_id === settingsChapter.chapter_id
                                                ? { ...item, description: event.target.value }
                                                : item,
                                        ),
                                    )
                                }
                            />
                        </Form.Item>
                    </Form>
                )}
            </Modal>
            <Modal
                title="任务设置"
                open={Boolean(editingTask)}
                onCancel={() => setTaskId(undefined)}
                footer={
                    <Button type="primary" onClick={() => setTaskId(undefined)}>
                        完成
                    </Button>
                }
                destroyOnHidden
            >
                {editingTask && <TaskFields id={id} task={editingTask} error={error} patchTask={patchTask} />}
            </Modal>
        </Form>
    );
}

/**
 * 显示任务名称、预计用时、说明与进度开关。
 *
 * 每项输入都立即写回课程草稿，弹窗上的“完成”只负责关闭。
 *
 * @param props DOM ID 前缀、任务、错误查询及任务字段更新函数。
 */
function TaskFields({
    id,
    task,
    error,
    patchTask,
}: {
    id: string;
    task: Task;
    error: (key: string) => string | undefined;
    patchTask: (taskId: string, fields: Partial<Task>) => void;
}) {
    return (
        <>
            <div className={styles.fields}>
                <Form.Item
                    label="任务名称"
                    htmlFor={id + '-' + task.task_id}
                    required
                    validateStatus={error(task.task_id) ? 'error' : undefined}
                    help={error(task.task_id)}
                >
                    <Input
                        id={id + '-' + task.task_id}
                        value={task.name}
                        maxLength={200}
                        onChange={(event) => patchTask(task.task_id, { name: event.target.value })}
                    />
                </Form.Item>
                <Form.Item
                    label="预计用时（分钟）"
                    htmlFor={id + '-' + task.task_id + '-minutes'}
                    validateStatus={error(task.task_id + '-minutes') ? 'error' : undefined}
                    help={error(task.task_id + '-minutes')}
                >
                    <InputNumber
                        id={id + '-' + task.task_id + '-minutes'}
                        min={0}
                        value={Number.isNaN(task.estimated_minutes) ? null : task.estimated_minutes}
                        onChange={(value) => patchTask(task.task_id, { estimated_minutes: value ?? NaN })}
                        className={styles.control}
                    />
                </Form.Item>
            </div>
            <Form.Item label="任务说明" htmlFor={id + '-' + task.task_id + '-description'}>
                <Input.TextArea
                    id={id + '-' + task.task_id + '-description'}
                    autoSize={{ minRows: 2, maxRows: 5 }}
                    value={task.description}
                    onChange={(event) => patchTask(task.task_id, { description: event.target.value })}
                />
            </Form.Item>
            <Checkbox
                checked={task.counts_toward_progress}
                onChange={(event) => patchTask(task.task_id, { counts_toward_progress: event.target.checked })}
            >
                计入学习进度
            </Checkbox>
        </>
    );
}

/**
 * 提供章节或任务的上移、下移按钮。
 *
 * 按钮只有图标，靠 aria-label 与 title 提供可读名称；首项与末项按位置禁用。
 *
 * @param props 无障碍标签、当前位置、列表长度、禁用标志及移动回调。
 */
function OrderActions({
    label,
    index,
    total,
    disabled,
    move,
}: {
    label: string;
    index: number;
    total: number;
    disabled: boolean;
    move: (offset: -1 | 1) => void;
}) {
    return (
        <Space size={2}>
            <Button
                type="text"
                size="small"
                disabled={disabled || index === 0}
                icon={<ArrowUpOutlined />}
                aria-label={'上移' + label}
                title={'上移' + label}
                onClick={() => move(-1)}
            />
            <Button
                type="text"
                size="small"
                disabled={disabled || index === total - 1}
                icon={<ArrowDownOutlined />}
                aria-label={'下移' + label}
                title={'下移' + label}
                onClick={() => move(1)}
            />
        </Space>
    );
}
