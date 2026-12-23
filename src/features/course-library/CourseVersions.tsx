// 管理当前课程草稿、发布版本和不可变快照。
import { Alert, Button, Input, Modal, Select, Space, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { sameFetch } from '../../shared/http/client';
import { useAdminSession } from '../auth/session';
import {
    sharedCourseLevels,
    sharedLearningRepository,
    type SharedCourseDetail,
} from '../learning-data/sharedCourseRepository';
import { readProgress } from '../learning-progress/progressApi';

import { listCourseVersions, type Version } from '../learning-data/sharedCourseVersions';
import CourseExcelImport from './CourseExcelImport.tsx';
import { replaceCourseChapters } from './courseExcelImport';
import ChapterReferenceLinks from './ChapterReferenceLinks';
import CourseDraftChapters, { type DraftChapter } from './CourseDraftChapters';
import CourseDraftMaterials, { CourseMaterialList } from './CourseDraftMaterials';
import { prepareCourseMaterials, type CourseLinkEdits, type Material } from './courseDraftMaterialsData';
import styles from './CourseDraftEditor.module.css';

type Draft = SharedCourseDetail & { draft_revision?: string };

// @param props 课程 ID 和成功后的详情刷新函数。
// @returns 可编辑草稿与只读历史快照。
export default function CourseVersions({
    courseId,
    onSaved,
    onClose,
    adoptPublished,
    onPublished,
    canEditDraft = true,
    inline = false,
    focusChapterId,
    historyOnly = false,
    onDirty,
    onSaving,
}: {
    courseId: string;
    onSaved: () => Promise<unknown>;
    onClose?: () => void;
    adoptPublished?: boolean;
    onPublished?: (version: Version, course: Draft) => void;
    canEditDraft?: boolean;
    inline?: boolean;
    focusChapterId?: string;
    historyOnly?: boolean;
    onDirty?: (dirty: boolean) => void;
    onSaving?: (saving: boolean) => void;
}) {
    const { identity } = useAdminSession();
    const writable = canEditDraft && identity.write_capabilities?.['business_admin'] === true && !historyOnly;
    const [open, setOpen] = useState(inline || Boolean(onClose));
    const [attempt, refresh] = useState(0);
    const [draft, setDraft] = useState<Draft>();
    const [versions, setVersions] = useState<Version[]>([]);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [materialNotes, setMaterialNotes] = useState('');
    const [level, setLevel] = useState<Draft['level']>();
    const [importing, setImporting] = useState(false);
    const [chapterEditorKey, refreshChapterEditor] = useState(0);
    const [chapters, setChapters] = useState<DraftChapter[]>([]);
    const [feedback, setFeedback] = useState('');
    const writeLock = useRef(false);
    const [selected, select] = useState('');
    const [snapshot, setSnapshot] = useState<Draft>();
    const [error, setError] = useState('');
    const [notes, setNotes] = useState('');
    const [linkEdits, setLinkEdits] = useState<CourseLinkEdits>({});
    const [materialEdits, setMaterialEdits] = useState<Material[]>();
    const [busy, setBusy] = useState(false);
    const [mustRead, setMustRead] = useState(false);
    const path = '/api/auth/learning/courses/' + encodeURIComponent(courseId);

    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        void Promise.all([
            sharedLearningRepository.getCourse(courseId, controller.signal),
            listCourseVersions(courseId, controller.signal),
        ])
            .then(([current, history]) => {
                if (controller.signal.aborted) return;
                if (current.course_id !== courseId) throw new Error('回读的课程编号不符，请重新读取。');
                setMustRead(false);
                setDraft(current);
                setLinkEdits({});
                setMaterialEdits(undefined);
                setName(current.name);
                setDescription(current.description ?? '');
                setMaterialNotes(current['material_notes'] ?? '');
                setVersions(history);
                setLevel(current.level);
                setChapters(current.chapters.map((chapter) => ({ ...chapter, key: chapter.chapter_id })));
            })
            .catch((cause: Error) => {
                if (!controller.signal.aborted) setError(cause.message);
            });
        return () => controller.abort();
    }, [courseId, open, attempt]);

    useEffect(() => {
        if (!selected || !open) return;
        const controller = new AbortController();
        void readProgress(path + '/versions/' + encodeURIComponent(selected), controller.signal)
            .then(async (response) => {
                if (!response.ok) throw new Error('读取历史版本失败（HTTP ' + response.status + '）');
                const body = await response.json();
                if (!controller.signal.aborted) setSnapshot(body.snapshot);
            })
            .catch((cause: Error) => {
                if (!controller.signal.aborted) setError(cause.message);
            });
        return () => controller.abort();
    }, [path, selected, open]);

    const editedMaterials = materialEdits ?? draft?.materials ?? [];
    const materials = prepareCourseMaterials(editedMaterials, linkEdits);
    const hasMaterialEdits =
        draft &&
        materialEdits &&
        (materialEdits.length !== draft.materials.length ||
            materialEdits.some((item, index) => item !== draft.materials[index]));
    const hasMaterialErrors = Object.keys(materials.errors).length > 0 || materials.items.length > 200;

    async function writeCourse(publish: boolean) {
        if (!draft?.draft_revision || writeLock.current || !writable || mustRead || hasMaterialErrors) return;
        if (
            !publish &&
            chapters.some((chapter) => chapter['library_materials']?.length) &&
            !draft['chapters'].some((chapter) => Array.isArray(chapter['library_materials']))
        ) {
            setError('当前服务暂不支持保存章节资料关联。');
            return;
        }
        writeLock.current = true;
        setBusy(true);
        setError('');
        setFeedback('');
        const revision = { expected_revision: draft.draft_revision };
        const body = publish
            ? { ...revision, release_notes: notes.trim() || null }
            : {
                  ...revision,
                  name: name.trim(),
                  description: description || null,
                  ...((draft['material_notes'] ?? '') !== materialNotes && { material_notes: materialNotes }),
                  level: level ?? null,
                  materials: materials.items,
                  chapters: chapters.map((chapter) => ({
                      name: chapter.name.trim(),
                      chapter_id: chapter.chapter_id,
                      description: chapter.description?.trim() || null,
                      reference_links: chapter['reference_links'],
                      library_materials: chapter['library_materials']?.map(
                          ({ library_file_id, library_content_version }) => ({
                              library_file_id,
                              library_content_version,
                          }),
                      ),
                      tasks: chapter.tasks.map((task) => ({
                          task_id: task.task_id,
                          name: task.name,
                          description: task.description,
                          requirement: task.requirement,
                          estimated_minutes: task.estimated_minutes || null,
                          counts_toward_progress: task.counts_toward_progress,
                      })),
                  })),
              };
        let uncertain = true;
        try {
            const response = await sameFetch(path + (publish ? '/versions' : '/draft'), {
                method: publish ? 'POST' : 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!response.ok) {
                uncertain = ![400, 401, 403, 422].includes(response.status);
                const detail = await response.json().catch(() => ({}));
                throw new Error(
                    typeof detail.detail === 'string' ? detail.detail : '操作失败（HTTP ' + response.status + '）',
                );
            }
            const result = await response.json();
            if (publish) {
                if (
                    !result?.version_id ||
                    !result.draft_revision ||
                    !Number.isInteger(result.version_number) ||
                    result.version_number < 1
                ) {
                    throw new Error('未能确认发布的课程版本。');
                }
                if (onPublished) {
                    onPublished(result, draft);
                    return;
                }
            } else if (result?.course_id !== courseId || !result.draft_revision) {
                throw new Error('未能确认已保存的课程草稿。');
            }
            if (publish) setNotes('');
            setFeedback(publish ? '可用版本已发布。' : '课程草稿已保存。');
            await onSaved();
            setDraft(undefined);
            refresh((value) => value + 1);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : '课程操作失败。';
            setMustRead(uncertain);
            setError(uncertain ? '请先重新读取并核对服务端结果，再决定是否提交。' + message : message);
        } finally {
            writeLock.current = false;
            setBusy(false);
        }
    }

    const published = versions.find(
        (item) => item.version_id && item.draft_revision && item.draft_revision === draft?.draft_revision,
    );
    const changed =
        draft &&
        (hasMaterialEdits ||
            materials.changed ||
            draft.name !== name ||
            (draft.description ?? '') !== description ||
            (draft['material_notes'] ?? '') !== materialNotes ||
            (draft.level ?? null) !== (level ?? null) ||
            draft.chapters.length !== chapters.length ||
            chapters.some(
                (chapter, index) =>
                    chapter.chapter_id !== draft.chapters[index]?.chapter_id ||
                    chapter.name !== draft.chapters[index]?.name ||
                    (chapter.description?.trim() || null) !== (draft.chapters[index]?.description || null) ||
                    JSON.stringify(chapter['reference_links'] ?? []) !==
                        JSON.stringify(draft['chapters'][index]?.['reference_links'] ?? []) ||
                    JSON.stringify(chapter['library_materials'] ?? []) !==
                        JSON.stringify(draft['chapters'][index]?.['library_materials'] ?? []) ||
                    chapter.tasks.length !== draft.chapters[index]?.tasks.length ||
                    chapter.tasks.some((task, taskIndex) => {
                        const saved = draft.chapters[index]?.tasks[taskIndex];
                        return (
                            !saved ||
                            task.task_id !== saved.task_id ||
                            task.name !== saved.name ||
                            task.estimated_minutes !== saved.estimated_minutes
                        );
                    }),
            ));
    const canSave = changed && !hasMaterialErrors && name.trim() && chapters.every((chapter) => chapter.name.trim());
    // 把未保存状态回传给外层工作区：切换视图或关闭标签页时由工作区统一拦截。
    // 回调放进 ref，避免父组件每次渲染新建函数导致重复上报。
    const report = useRef({ onDirty, onSaving });
    useEffect(() => {
        report.current = { onDirty, onSaving };
    });
    const dirty = Boolean(changed);
    useEffect(() => {
        report.current.onDirty?.(dirty);
    }, [dirty]);
    useEffect(() => {
        report.current.onSaving?.(busy);
    }, [busy]);
    // 卸载（退出编辑或切换课程）时清除脏标记，否则外层会一直以为还有未保存修改。
    useEffect(
        () => () => {
            report.current.onDirty?.(false);
            report.current.onSaving?.(false);
        },
        [],
    );
    const exit = () => {
        if (writeLock.current || (changed && !window.confirm('放弃课程草稿的未保存修改？'))) return;
        if (onClose) onClose();
        else setOpen(false);
    };
    const editor = (
        <section className={styles.editor} aria-label="课程草稿编辑">
            {error && <Alert type="error" title={error} />}
            {feedback && <Alert type="success" title={feedback} />}
            {!historyOnly && (
                <header className={styles.actions}>
                    <Space wrap>
                        <Button
                            disabled={busy}
                            onClick={() => {
                                if (changed && !window.confirm('放弃课程草稿的未保存修改并重新读取？')) return;
                                setError('');
                                setDraft(undefined);
                                refresh((value) => value + 1);
                            }}
                        >
                            重新读取
                        </Button>
                        {writable && (
                            <Button
                                type="primary"
                                className="admin-primary-gradient"
                                disabled={!canSave || !draft?.draft_revision || busy || mustRead}
                                onClick={() => void writeCourse(false)}
                            >
                                保存草稿
                            </Button>
                        )}
                    </Space>
                    {inline && (
                        <Button data-admin-remove onClick={exit} disabled={busy}>
                            退出课程编辑
                        </Button>
                    )}
                </header>
            )}
            {!draft && !error && <Spin />}
            {draft && (
                <>
                    {!historyOnly && (
                        <>
                            <section className={styles.fields} aria-label="课程基本信息">
                                <label>
                                    课程名称
                                    <Input
                                        value={name}
                                        readOnly={!writable || busy}
                                        maxLength={120}
                                        onChange={(event) => setName(event.target.value)}
                                    />
                                </label>
                                <label>
                                    课程简介
                                    <Input.TextArea
                                        value={description}
                                        readOnly={!writable || busy}
                                        maxLength={2000}
                                        onChange={(event) => setDescription(event.target.value)}
                                    />
                                </label>
                                <label>
                                    学习材料说明
                                    <Input.TextArea
                                        value={materialNotes}
                                        readOnly={!writable || busy}
                                        maxLength={2000}
                                        onChange={(event) => setMaterialNotes(event.target.value)}
                                    />
                                </label>
                                <label>
                                    课程等级
                                    <Select
                                        aria-label="课程等级"
                                        value={level ?? undefined}
                                        allowClear
                                        disabled={!writable || busy}
                                        options={sharedCourseLevels.map((value) => ({ value }))}
                                        onChange={setLevel}
                                    />
                                </label>
                                {writable && (
                                    <Button disabled={busy || !draft.draft_revision} onClick={() => setImporting(true)}>
                                        Excel单课导入
                                    </Button>
                                )}
                                {importing && writable && !busy && (
                                    <CourseExcelImport
                                        key={courseId}
                                        courseName={name || draft.name}
                                        chapterCount={chapters.length}
                                        currentTaskCount={chapters.reduce((n, ch) => n + ch.tasks.length, 0)}
                                        onClose={() => setImporting(false)}
                                        onReplace={(rows) => {
                                            setChapters((current) => replaceCourseChapters(current, rows));
                                            refreshChapterEditor((key) => key + 1);
                                            setFeedback('已替换编辑中的章节，请保存草稿。');
                                            setImporting(false);
                                        }}
                                    />
                                )}
                            </section>
                            <CourseDraftChapters
                                key={chapterEditorKey}
                                focusChapterId={focusChapterId}
                                chapters={chapters}
                                onChange={setChapters}
                                disabled={!writable || busy}
                            />
                            <CourseDraftMaterials
                                materials={editedMaterials}
                                onChangeMaterials={setMaterialEdits}
                                edits={linkEdits}
                                errors={materials.errors}
                                disabled={!writable || busy || !draft.draft_revision}
                                onChange={setLinkEdits}
                            />
                            {materials.items.length > 200 && <Alert type="error" title="课程资料最多可保存 200 项。" />}
                            <div>{published ? '当前已保存草稿有对应发布版本' : '当前已保存草稿尚未发布'}</div>
                            {writable && (
                                <Space wrap>
                                    <Input
                                        aria-label="版本说明"
                                        placeholder="版本说明（选填）"
                                        value={notes}
                                        maxLength={500}
                                        disabled={busy}
                                        onChange={(event) => setNotes(event.target.value)}
                                    />
                                    <Button
                                        disabled={
                                            !!changed ||
                                            (!!published && !adoptPublished) ||
                                            !draft.draft_revision ||
                                            busy ||
                                            mustRead
                                        }
                                        onClick={() =>
                                            published && adoptPublished
                                                ? onPublished?.(published, draft)
                                                : void writeCourse(true)
                                        }
                                    >
                                        {published && adoptPublished
                                            ? '将当前已发布版本加入路线'
                                            : '发布当前已保存草稿'}
                                    </Button>
                                </Space>
                            )}
                        </>
                    )}
                    <h3>历史版本</h3>
                    {versions.length ? (
                        <select
                            aria-label="查看历史版本"
                            value={selected}
                            onChange={(event) => {
                                setSnapshot(undefined);
                                select(event.target.value);
                            }}
                        >
                            <option value="">请选择版本</option>
                            {versions.map((item) => (
                                <option key={item.version_id} value={item.version_id}>
                                    v{item.version_number} · {item.name}
                                </option>
                            ))}
                        </select>
                    ) : (
                        <p>暂无发布版本</p>
                    )}
                    {snapshot && (
                        <section aria-label="只读历史快照">
                            <h4>{snapshot.name}</h4>
                            <p>{snapshot.description}</p>
                            {snapshot['material_notes'] && <p>学习材料说明：{snapshot['material_notes']}</p>}
                            <CourseMaterialList materials={snapshot.materials ?? []} />
                            {snapshot.chapters.map((chapter) => (
                                <details key={chapter.chapter_id}>
                                    <summary>{chapter.name}</summary>
                                    {chapter.description && <p>本章要点：{chapter.description}</p>}
                                    <ChapterReferenceLinks
                                        links={chapter['reference_links']}
                                        materials={chapter['library_materials']}
                                    />
                                    {chapter.tasks.map((task) => (
                                        <p key={task.task_id}>
                                            {task.name} ·{' '}
                                            {task.estimated_minutes ? task.estimated_minutes + ' 分钟' : '未设预计用时'}
                                        </p>
                                    ))}
                                </details>
                            ))}
                        </section>
                    )}
                </>
            )}
        </section>
    );
    if (inline) return editor;
    return (
        <>
            {!onClose && (
                <Button
                    onClick={() => {
                        setDraft(undefined);
                        setSnapshot(undefined);
                        select('');
                        setError('');
                        setFeedback('');
                        setOpen(true);
                    }}
                >
                    {historyOnly ? '查看版本' : '课程草稿与发布历史'}
                </Button>
            )}
            <Modal
                open={open}
                width={960}
                title={historyOnly ? '查看版本' : '课程草稿与发布历史'}
                footer={null}
                onCancel={exit}
                closable={!busy}
                mask={{ closable: false }}
                keyboard={!busy}
            >
                {editor}
            </Modal>
        </>
    );
}
