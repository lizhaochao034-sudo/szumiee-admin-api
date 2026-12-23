/**
 * @fileoverview 展示共享课程章节任务，并通过课程详情回读写入结果。
 *
 * 新增、修改和删除分别对应 POST/PUT/DELETE
 * /api/auth/learning/courses/{courseId}/chapters/{chapterId}/tasks；修改与删除携带读取时的 revision
 * 作为 expected_revision，冲突时由共享仓库抛出可读错误，本组件不覆盖服务端数据。
 * 修读要求与是否计入学习进度独立管理。
 */

import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Empty, Input, Modal, Radio, Space } from 'antd';
import { useId, useRef, useState } from 'react';
import {
    sharedLearningRepository,
    SharedTaskWriteError,
    type SharedTaskInput,
} from '../learning-data/sharedCourseRepository';
import type { Chapter, CourseRecord, Task, TaskRequirement } from '../learning-data/types';
import styles from './CourseLibrary.module.css';
import TaskEstimate from './TaskEstimate';

/**
 * 任务弹窗中的草稿。预计用时留空或填写 1–1440 分钟。
 * 修读要求为 null 表示旧任务尚未设置，保存时省略该字段。
 */
type Draft = Omit<SharedTaskInput, 'estimated_minutes'> & {
    estimated_minutes: number | null;
    requirement: TaskRequirement | null;
};

/** 当前打开的任务操作：新增、修改或删除，各分支携带对应的草稿或原任务。 */
type Dialog =
    | { mode: 'create'; id: string; draft: Draft }
    | { mode: 'edit'; task: Task; draft: Draft }
    | { mode: 'delete'; task: Task };

/** 章节任务的属性：课程与章节定位、写权限及课程详情回读函数。 */
type Props = { courseId: string; chapter: Chapter; canWrite: boolean; reload?: () => Promise<CourseRecord> };

/** 新增任务默认必修，预计用时未设置，是否计入学习进度单独设置。 */
const defaultDraft: Draft = {
    name: '',
    description: '',
    estimated_minutes: null,
    counts_toward_progress: false,
    requirement: 'required',
};

/** 修读要求在任务列表和表单中使用相同的中文标签。 */
const requirementLabels: Record<TaskRequirement, string> = { required: '必修', optional: '选修' };

/**
 * 显示章节任务，并按写权限提供新增、修改及删除操作。
 *
 * 写入成功后调用 reload 回读课程详情；写入已确认而回读失败时，弹窗改为只重试读取，
 * 避免把同一次写入重复提交。
 *
 * @param props 课程 ID、章节记录、写权限及课程详情回读函数。
 */
export default function SharedChapterTasks({ courseId, chapter, canWrite, reload }: Props) {
    const id = useId();
    const [dialog, setDialog] = useState<Dialog>();
    const [busy, setBusy] = useState(false);
    // 写入已确认而详情未回读时锁住草稿，将提交动作改成仅回读。
    const [readback, setReadback] = useState<'written' | 'unconfirmed'>();
    const needsReadback = Boolean(readback);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');
    // 用同步 ref 加锁：回车与点击可能在同一渲染帧内先后触发提交，state 来不及生效。
    const lock = useRef(false);
    const deleting = dialog?.mode === 'delete';
    const draft = dialog && dialog.mode !== 'delete' ? dialog.draft : undefined;

    /**
     * 打开任务操作对话框，并清空上一轮的成功与错误提示。
     *
     * @param next 本次操作类型及关联草稿或原任务。
     */
    function open(next: Dialog) {
        setError('');
        setSuccess('');
        setDialog(next);
    }

    /**
     * 更新新增或编辑对话框中的任务草稿。
     *
     * 删除模式下没有草稿可改，直接忽略。
     *
     * @param values 本次变化的任务字段。
     */
    function change(values: Partial<Draft>) {
        if (!dialog || dialog.mode === 'delete') return;
        setDialog({ ...dialog, draft: { ...dialog.draft, ...values } });
    }

    /**
     * 提交当前任务操作，并在写入成功后回读章节。
     *
     * 修改与删除携带读取时的 revision，服务端检测到并发修改时不覆盖他人结果；
     * 写入已确认而回读失败时，下次提交只重试读取。
     * 编辑旧任务时若没有补选修读要求，省略该字段，让服务端保留原值。
     */
    async function submit() {
        if (!dialog || !reload || lock.current || (!canWrite && !needsReadback)) return;
        lock.current = true;
        setBusy(true);
        setError('');
        let outcome = readback;
        try {
            if (!outcome) {
                if (dialog.mode === 'delete') {
                    if (!dialog.task.revision) throw new Error('无法获取任务版本，请刷新课程。');
                    await sharedLearningRepository.writeTask(courseId, chapter.chapter_id, {
                        method: 'DELETE',
                        taskId: dialog.task.task_id,
                        payload: { expected_revision: dialog.task.revision },
                    });
                } else {
                    const { name, description, estimated_minutes, counts_toward_progress, requirement } = dialog.draft;
                    if (!name.trim()) throw new Error('请输入任务名称。');
                    if (
                        estimated_minutes !== null &&
                        (!Number.isInteger(estimated_minutes) || estimated_minutes < 1 || estimated_minutes > 1440)
                    ) {
                        throw new Error('预计用时须为 1–1440 分钟的整数。');
                    }
                    const fields = {
                        name: name.trim(),
                        description: description.trim(),
                        estimated_minutes,
                        counts_toward_progress,
                    };
                    if (dialog.mode === 'create') {
                        if (requirement === null) throw new Error('请选择修读要求。');
                        await sharedLearningRepository.writeTask(courseId, chapter.chapter_id, {
                            method: 'POST',
                            payload: { ...fields, task_id: dialog.id, requirement },
                        });
                    } else {
                        if (!dialog.task.revision) throw new Error('无法获取任务版本，请刷新课程。');
                        await sharedLearningRepository.writeTask(courseId, chapter.chapter_id, {
                            method: 'PUT',
                            taskId: dialog.task.task_id,
                            payload: {
                                ...fields,
                                expected_revision: dialog.task.revision,
                                ...(requirement === null ? {} : { requirement }),
                            },
                        });
                    }
                }
                outcome = 'written';
            }
            const course = await reload();
            setReadback(undefined);
            if (outcome === 'unconfirmed' && dialog.mode === 'create') {
                const updatedChapter = course.databaseContent?.chapters.find(
                    ({ chapter_id }) => chapter_id === chapter.chapter_id,
                );
                if (updatedChapter && !updatedChapter.tasks.some(({ task_id }) => task_id === dialog.id)) {
                    setError('最新列表未找到该任务。核对原内容后可再次提交。');
                    return;
                }
            }
            setDialog(undefined);
            setSuccess(
                outcome === 'written'
                    ? deleting
                        ? '任务已删除。'
                        : '任务已保存。'
                    : '已读取最新任务列表，请核对后再操作。',
            );
        } catch (failure) {
            if (outcome || (failure instanceof SharedTaskWriteError && failure.requiresReadback)) {
                setReadback(outcome ?? 'unconfirmed');
                setError(
                    outcome === 'written'
                        ? '任务已写入，暂时无法读取最新列表。请重试读取。'
                        : outcome
                          ? '暂时无法读取最新任务列表。请重试读取。'
                          : failure instanceof Error
                            ? failure.message
                            : '请先读取任务列表。',
                );
            } else {
                setError(failure instanceof Error ? failure.message : '任务操作失败，请稍后重试。');
            }
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    return (
        <section className={styles.taskPanel} aria-labelledby={id}>
            <div className={styles.taskPanelHeading}>
                <h3 id={id}>
                    本章任务 <small className={styles.note}>共 {chapter.tasks.length} 项</small>
                </h3>
                {canWrite && (
                    <Button
                        color="primary"
                        variant="filled"
                        icon={<PlusOutlined />}
                        autoInsertSpace={false}
                        onClick={() => open({ mode: 'create', id: crypto.randomUUID(), draft: defaultDraft })}
                    >
                        新增任务
                    </Button>
                )}
            </div>
            {success && <Alert type="success" showIcon title={success} closable onClose={() => setSuccess('')} />}
            {chapter.tasks.length ? (
                <ul className={styles.chapterList}>
                    {chapter.tasks.map((task) => (
                        <li key={task.task_id} data-task-id={task.task_id} className={styles.sharedTaskRow}>
                            <span className={styles.number}>{task.no}</span>
                            <div className={styles.sharedTaskDetails}>
                                <strong>{task.name || '未命名任务'}</strong>
                                {task.description && <p className={styles.description}>{task.description}</p>}
                                <div className={styles.taskLabel}>
                                    <small className={styles.note}>
                                        修读要求：
                                        {task.requirement == null ? '未设置' : requirementLabels[task.requirement]}
                                    </small>
                                    <small className={styles.note}>
                                        {task.estimated_minutes > 0
                                            ? '预计用时：' + task.estimated_minutes + ' 分钟'
                                            : '预计用时未设置'}
                                    </small>
                                    <small className={styles.note}>
                                        {task.counts_toward_progress ? '计入学习进度' : '不计入学习进度'}
                                    </small>
                                </div>
                            </div>
                            {canWrite && (
                                <Space size={4} className={styles.sharedTaskActions}>
                                    <Button
                                        size="small"
                                        type="link"
                                        autoInsertSpace={false}
                                        disabled={!task.revision}
                                        onClick={() =>
                                            open({
                                                mode: 'edit',
                                                task,
                                                draft: {
                                                    name: task.name,
                                                    description: task.description,
                                                    estimated_minutes: task.estimated_minutes || null,
                                                    counts_toward_progress: task.counts_toward_progress,
                                                    requirement: task.requirement ?? null,
                                                },
                                            })
                                        }
                                    >
                                        修改
                                    </Button>
                                    <Button
                                        data-admin-remove
                                        size="small"
                                        type="link"
                                        danger
                                        autoInsertSpace={false}
                                        disabled={!task.revision}
                                        onClick={() => open({ mode: 'delete', task })}
                                    >
                                        删除
                                    </Button>
                                </Space>
                            )}
                        </li>
                    ))}
                </ul>
            ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本章暂无任务" />
            )}
            {dialog && (
                <Modal
                    open
                    title={deleting ? '删除任务' : dialog.mode === 'create' ? '新增任务' : '修改任务'}
                    okText={
                        readback === 'unconfirmed'
                            ? '读取最新任务'
                            : needsReadback
                              ? '重试读取'
                              : deleting
                                ? '确认删除'
                                : '保存'
                    }
                    cancelText="取消"
                    confirmLoading={busy}
                    okButtonProps={{
                        className: deleting
                            ? needsReadback
                                ? undefined
                                : 'admin-remove-solid'
                            : 'admin-primary-gradient',
                        danger: deleting && !needsReadback,
                        disabled: !canWrite && !needsReadback,
                        autoInsertSpace: false,
                    }}
                    cancelButtonProps={{ disabled: busy || needsReadback, autoInsertSpace: false }}
                    closable={!busy && !needsReadback}
                    keyboard={!busy && !needsReadback}
                    mask={{ closable: false }}
                    onCancel={() => {
                        if (!lock.current && !needsReadback) setDialog(undefined);
                    }}
                    onOk={() => void submit()}
                >
                    <div className={styles.taskForm}>
                        {error && <Alert type="error" showIcon title={error} />}
                        {dialog.mode === 'delete' && <p>确定删除任务「{dialog.task.name}」？</p>}
                        {draft && (
                            <fieldset disabled={busy || needsReadback} className={styles.taskFormFields}>
                                <label>
                                    任务名称
                                    <Input
                                        aria-label="任务名称"
                                        value={draft.name}
                                        onChange={(event) => change({ name: event.target.value })}
                                    />
                                </label>
                                <label>
                                    具体要求
                                    <Input.TextArea
                                        aria-label="具体要求"
                                        rows={4}
                                        value={draft.description}
                                        onChange={(event) => change({ description: event.target.value })}
                                    />
                                </label>
                                <div>
                                    预计用时（分钟）
                                    <TaskEstimate
                                        value={draft.estimated_minutes}
                                        onChange={(value) => change({ estimated_minutes: value })}
                                    />
                                </div>
                                <div>
                                    <div id={id + '-requirement'}>
                                        修读要求{draft.requirement === null && '（未设置）'}
                                    </div>
                                    <Radio.Group
                                        aria-labelledby={id + '-requirement'}
                                        role="radiogroup"
                                        value={draft.requirement}
                                        onChange={(event) => change({ requirement: event.target.value })}
                                    >
                                        <Radio value="required">{requirementLabels.required}</Radio>
                                        <Radio value="optional">{requirementLabels.optional}</Radio>
                                    </Radio.Group>
                                </div>
                                <Checkbox
                                    checked={draft.counts_toward_progress}
                                    onChange={(event) => change({ counts_toward_progress: event.target.checked })}
                                >
                                    计入学习进度
                                </Checkbox>
                            </fieldset>
                        )}
                    </div>
                </Modal>
            )}
        </section>
    );
}
