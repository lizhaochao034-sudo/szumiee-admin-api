// 编辑并提交一门尚未被路线引用的独立课程。

import { Alert, Button, Input, Select, Space } from 'antd';
import { useEffect, useRef, useState } from 'react';
import {
    courseCreation,
    sharedCourseLevels,
    sharedCourseLimits,
    sharedCoursePeriod,
    CourseCreationConflict,
    sharedLearningRepository,
    type SharedCourseDetail,
} from '../learning-data/sharedCourseRepository';
import {
    listCourseVersions,
    publishDraftVersion,
    saveCourseDraft,
    type Version,
} from '../learning-data/sharedCourseVersions';
import CourseVersions from './CourseVersions';
import { useAdminSession } from '../auth/session';
import CourseDraftChapters, { type DraftChapter } from './CourseDraftChapters';
import CourseDraftMaterials from './CourseDraftMaterials';
import CourseExcelImport from './CourseExcelImport.tsx';
import { prepareCourseMaterials, type CourseLinkEdits, type Material } from './courseDraftMaterialsData';
import { replaceCourseChapters } from './courseExcelImport';
import styles from './CourseDraftEditor.module.css';

type CreatedCourse = {
    id: string;
    revision?: string;
    initialTimestamp?: string;
    savedBody?: string;
    submitted?: string;
    mayHavePublished?: boolean;
};

// 只比较编辑器提交的正文。服务端分配的章节与任务 ID、状态、修订号和时间戳不属于输入。
function courseContent(value: Partial<SharedCourseDetail>) {
    return JSON.stringify({
        name: value.name,
        description: value.description || null,
        level: value.level,
        notes: value.material_notes || null,
        materials: value.materials?.map((item) => [
            item.name,
            item.url || null,
            item.oss_key || null,
            item.library_file_id,
            item.library_content_version,
        ]),
        chapters: value.chapters?.map((chapter) => [
            chapter.name,
            chapter.description || null,
            chapter.reference_links ?? [],
            chapter.library_materials?.map((item) => [item.library_file_id, item.library_content_version]) ?? [],
            chapter.tasks.map((task) => [
                task.name,
                task.description || null,
                task.requirement,
                task.estimated_minutes || null,
                task.counts_toward_progress,
            ]),
        ]),
    });
}

// @param props 创建页的导航和未保存状态回调。
// @returns 可通过独立 URL 打开的新建编辑器。
export default function NewStandaloneCourse({
    origin,
    onDirty,
    onSaving,
    onCancel,
    onSaved,
}: {
    origin?: {
        routeId: string;
        stageId: string;
        level: (typeof sharedCourseLevels)[number];
        publish: (course: SharedCourseDetail, version: Version) => void;
    };
    onDirty: (dirty: boolean) => void;
    onSaving: (saving: boolean) => void;
    onCancel: () => void;
    onSaved: (id: string, notice: string, versionId?: string) => void;
}) {
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [notes, setNotes] = useState('');
    const [level, setLevel] = useState<(typeof sharedCourseLevels)[number]>(origin?.level ?? '初阶');
    const [chapters, setChapters] = useState<DraftChapter[]>([]);
    const [materials, setMaterials] = useState<Material[]>([]);
    const [linkEdits, setLinkEdits] = useState<CourseLinkEdits>({});
    const [isImporting, setImporting] = useState(false);
    const [isSaving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [conflict, setConflict] = useState(false);
    const [partialId, setPartialId] = useState<string>();
    const [savedBody, setSavedBody] = useState<string>();
    const creation = courseCreation(useAdminSession().identity.id, origin?.routeId);
    const [restored] = useState(creation.pending);
    const recovered = restored?.stageId === origin?.stageId ? restored?.courseId : undefined;
    const created = useRef<CreatedCourse>(undefined);
    const writeLock = useRef(false);
    const prepared = prepareCourseMaterials(materials, linkEdits);
    const taskCount = chapters.reduce((sum, chapter) => sum + chapter['tasks'].length, 0);
    const body = {
        name: name.trim(),
        description: description.trim() || null,
        material_notes: notes.trim() || undefined,
        level,
        materials: prepared['items'],
        chapters: chapters.map((chapter) => ({
            name: chapter['name'].trim(),
            chapter_id: chapter['chapter_id'],
            description: chapter['description']?.trim() || null,
            reference_links: chapter['reference_links'],
            library_materials: chapter['library_materials']?.map(({ library_file_id, library_content_version }) => ({
                library_file_id,
                library_content_version,
            })),
            tasks: chapter['tasks'].map((task) => ({
                task_id: task['task_id'],
                name: task['name'],
                description: task['description'],
                requirement: task['requirement'],
                estimated_minutes: task['estimated_minutes'] || null,
                counts_toward_progress: task['counts_toward_progress'],
            })),
        })),
    };
    const bodyKey = JSON.stringify(body);
    const isDirty = savedBody
        ? bodyKey !== savedBody
        : Boolean(
              name ||
              description ||
              notes ||
              level !== (origin?.level ?? '初阶') ||
              chapters.length ||
              materials.length ||
              prepared['changed'],
          );

    useEffect(() => {
        onDirty(isDirty);
        return () => onDirty(false);
    }, [isDirty, onDirty]);

    function finish(id: string, notice: string, versionId?: string) {
        creation.finish();
        onSaved(id, notice, versionId);
    }

    // 先核对发布结果再交回原阶段，回读失败时保留重试标记。
    async function finishVersion(id: string, version: Version) {
        if (origin) {
            const course = await sharedLearningRepository.getCourse(id, new AbortController().signal);
            if (course.course_id !== id) throw new Error('课程编号不一致，请重新核对。');
            origin.publish(course, version);
            return;
        }
        finish(id, '课程已保存为可用版本。', version.version_id);
    }

    async function saveCourse(publish: boolean) {
        if (writeLock.current || recovered) return;
        setConflict(false);
        setError('');
        if (!body['name'] || chapters.some((chapter) => !chapter['name'].trim())) {
            setError('请填写课程名称和所有章节名称。');
            return;
        }
        if (Object.keys(prepared['errors']).length || prepared['items'].length > 200) {
            setError('请检查课程资源设置。课程资料最多可保存 200 项。');
            return;
        }

        writeLock.current = true;
        setSaving(true);
        onSaving(true);
        try {
            if (!created.current) {
                const result = await creation.create(
                    {
                        require_course_version: true,
                        name: body['name'],
                        description: body['description'],
                        level,
                        period: sharedCoursePeriod,
                        chapters: [],
                    },
                    origin?.stageId,
                );

                created.current = { id: result.course_id, initialTimestamp: result.updated_at };
                setPartialId(result['course_id']);
            }

            const pending = created.current;

            // 写入回执丢失时，先校对上次提交的正文和服务端版本。发生并发编辑时不能用新修订覆盖。
            if (!pending.revision || pending.submitted || pending.mayHavePublished) {
                const signal = new AbortController().signal;
                const current = await sharedLearningRepository.getCourse(pending.id, signal);
                const revision = current.draft_revision;

                if (current.course_id !== pending.id || !revision) throw new Error('未能核实课程编号和草稿修订。');
                if (!pending.revision && pending.initialTimestamp && current.updated_at !== pending.initialTimestamp) {
                    throw new Error('服务端草稿已变化，请刷新核对，未覆盖其他人的修改。');
                }
                const last = pending.submitted ?? pending.savedBody;
                if (pending.revision && revision !== pending.revision) {
                    if (!last || courseContent(current) !== courseContent(JSON.parse(last))) {
                        throw new Error('服务端草稿已变化，请刷新核对，未覆盖其他人的修改。');
                    }
                    pending.savedBody = last;
                    setSavedBody(last);
                }
                if (pending.mayHavePublished) {
                    // 首次发布会将草稿转为可用状态，返回的修订号可能与提交时不同。
                    const versions = await listCourseVersions(pending.id, signal);
                    const published = versions.find((item) => item.draft_revision === revision && item.version_id);

                    if (!published && pending.revision !== revision) {
                        throw new Error('草稿修订已变化但尚未核实发布记录，请刷新核对。');
                    }
                    if (published && pending.savedBody === bodyKey) {
                        await finishVersion(pending.id, published);
                        return;
                    }
                }
                pending.revision = revision;
                pending.submitted = undefined;
                pending.mayHavePublished = false;
            }
            if (pending['savedBody'] !== bodyKey) {
                pending.submitted = bodyKey;
                const saved = await saveCourseDraft(pending['id'], pending['revision'], body);
                pending.submitted = undefined;

                pending['revision'] = saved['draft_revision'];
                pending['savedBody'] = bodyKey;
                setSavedBody(bodyKey);
            }
            if (publish) {
                pending['mayHavePublished'] = true;
                const version = await publishDraftVersion(pending['id'], pending['revision'], null);

                await finishVersion(pending.id, version);
            } else {
                finish(pending['id'], '课程草稿已保存。');
            }
        } catch (cause) {
            setConflict(cause instanceof CourseCreationConflict && !created.current);
            setError(cause instanceof Error ? cause.message : '课程保存失败，请核对课程库后重试。');
        } finally {
            writeLock.current = false;
            setSaving(false);
            onSaving(false);
        }
    }

    if (recovered) {
        return (
            <CourseVersions
                adoptPublished={!!origin}
                key={recovered}
                courseId={recovered}
                inline
                onDirty={onDirty}
                onSaving={onSaving}
                onSaved={async () => finish(recovered, '课程草稿已保存。')}
                onPublished={(version, course) =>
                    origin
                        ? origin.publish(course, version)
                        : finish(recovered, '课程已保存为可用版本。', version.version_id)
                }
                onClose={() => finish(recovered, '已返回现有课程。')}
            />
        );
    }

    return (
        <section className={styles['editor']} aria-label="新建独立课程编辑器">
            <header className={styles['createActions']}>
                <span role="status">{isDirty ? '有未保存的修改' : '未修改'}</span>
                <Space wrap>
                    <Button autoInsertSpace={false} disabled={isSaving} onClick={onCancel}>
                        取消
                    </Button>
                    <Button disabled={isSaving} onClick={() => void saveCourse(false)}>
                        保存课程草稿
                    </Button>
                    <Button type="primary" loading={isSaving} onClick={() => void saveCourse(true)}>
                        保存为可用版本
                    </Button>
                </Space>
            </header>
            {error && (
                <Alert
                    showIcon
                    type="error"
                    title={error}
                    action={
                        conflict && (
                            <Button
                                disabled={isSaving}
                                onClick={() => {
                                    if (
                                        !writeLock.current &&
                                        window.confirm('已核对课程库，放弃原请求标识并另建课程？')
                                    ) {
                                        creation.finish();
                                        setConflict(false);
                                        setError('');
                                    }
                                }}
                            >
                                已核对，另建课程
                            </Button>
                        )
                    }
                    description={partialId ? '课程记录已创建。留在本页重试将继续保存同一门课。' : undefined}
                />
            )}
            <div className={styles['createPanel']}>
                <details open className={styles['basicCard']}>
                    <summary>课程基本信息与导入</summary>
                    <div className={styles['fields']}>
                        <label>
                            {origin ? '独立课程' : '课程名称'}
                            <Input
                                aria-label="课程名称"
                                value={name}
                                maxLength={sharedCourseLimits['name']}
                                disabled={isSaving}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </label>
                        <div className={styles['descriptionFields']}>
                            <label>
                                课程简介
                                <Input.TextArea
                                    value={description}
                                    rows={3}
                                    disabled={isSaving}
                                    maxLength={sharedCourseLimits['description']}
                                    onChange={(event) => setDescription(event.target.value)}
                                />
                            </label>
                            <label>
                                学习材料说明
                                <Input.TextArea
                                    value={notes}
                                    rows={3}
                                    disabled={isSaving}
                                    maxLength={sharedCourseLimits['description']}
                                    onChange={(event) => setNotes(event.target.value)}
                                />
                            </label>
                        </div>
                        <div className={styles['importBar']}>
                            <Button disabled={isSaving} onClick={() => setImporting(true)}>
                                Excel单课导入
                            </Button>
                        </div>
                    </div>
                </details>
                {!origin && (
                    <p className={styles['chapterCount']}>
                        {chapters.length} 章 · {taskCount} 项任务
                    </p>
                )}
                <CourseDraftChapters standalone chapters={chapters} onChange={setChapters} disabled={isSaving} />
                <CourseDraftMaterials
                    standalone
                    materials={materials}
                    edits={linkEdits}
                    errors={prepared['errors']}
                    disabled={isSaving}
                    onChange={setLinkEdits}
                    onChangeMaterials={setMaterials}
                    settings={
                        <div className={styles['levelFields']}>
                            <label>
                                课程等级
                                <Select
                                    aria-label="课程等级"
                                    value={level}
                                    disabled={isSaving}
                                    options={sharedCourseLevels.map((value) => ({ value }))}
                                    onChange={setLevel}
                                />
                            </label>
                            <span>适用期次 {sharedCoursePeriod}</span>
                        </div>
                    }
                />
            </div>
            {isImporting && (
                <CourseExcelImport
                    courseName={name || '独立课程'}
                    chapterCount={chapters.length}
                    currentTaskCount={taskCount}
                    onClose={() => setImporting(false)}
                    onReplace={(rows) => {
                        setChapters((current) => replaceCourseChapters(current, rows));
                        setImporting(false);
                    }}
                />
            )}
        </section>
    );
}
