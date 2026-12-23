import { Button, Checkbox, Input, Modal, Space } from 'antd';
import { useState } from 'react';
import { sharedCourseLimits, type SharedCourseDetail } from '../learning-data/sharedCourseRepository';
import ChapterReferenceLinks from './ChapterReferenceLinks';
import styles from './CourseDraftEditor.module.css';

type Chapter = SharedCourseDetail['chapters'][number];
type Task = Chapter['tasks'][number];
type DraftTask = Omit<Task, 'task_id' | 'revision'> & { task_id?: string; revision?: string };
export type DraftChapter = Omit<Chapter, 'chapter_id' | 'tasks'> & {
    chapter_id?: string;
    key: string;
    tasks: DraftTask[];
};

export default function CourseDraftChapters({
    chapters,
    onChange,
    disabled,
    focusChapterId,
    standalone = false,
}: {
    chapters: DraftChapter[];
    onChange: (chapters: DraftChapter[]) => void;
    disabled: boolean;
    focusChapterId?: string;
    standalone?: boolean;
}) {
    const [selected, setSelected] = useState<string[]>([]);
    const [confirm, setConfirm] = useState(false);
    const checked = chapters.filter((chapter) => selected.includes(chapter.key));

    function move(index: number, step: number) {
        const next = [...chapters];
        [next[index], next[index + step]] = [next[index + step], next[index]];
        onChange(next);
    }

    return (
        <section className={styles.chapters} aria-label="章节编辑">
            <header className={styles.actions}>
                <h3>{standalone ? '课程章节' : '章节目录'}</h3>
                {standalone && (
                    <Button
                        disabled={disabled || chapters.length >= sharedCourseLimits.chapters}
                        onClick={() =>
                            onChange([...chapters, { key: crypto.randomUUID(), name: '', no: '', tasks: [] }])
                        }
                    >
                        ＋ 新增章节
                    </Button>
                )}
                {!standalone && (
                    <Space wrap>
                        <Checkbox
                            checked={checked.length > 0 && checked.length === chapters.length}
                            indeterminate={checked.length > 0 && checked.length < chapters.length}
                            disabled={disabled || chapters.length === 0}
                            onChange={(event) =>
                                setSelected(event.target.checked ? chapters.map(({ key }) => key) : [])
                            }
                        >
                            全选章节
                        </Checkbox>
                        <Button
                            disabled={disabled || chapters.length >= sharedCourseLimits.chapters}
                            onClick={() =>
                                onChange([...chapters, { key: crypto.randomUUID(), name: '', no: '', tasks: [] }])
                            }
                        >
                            新增章节
                        </Button>
                        <Button
                            data-admin-remove
                            danger
                            disabled={disabled || !checked.length}
                            onClick={() => setConfirm(true)}
                        >
                            移除所选章节
                        </Button>
                    </Space>
                )}
            </header>
            {standalone && (
                <div className={styles['selectionBar']}>
                    <Space wrap>
                        <Checkbox
                            checked={checked.length > 0 && checked.length === chapters.length}
                            indeterminate={checked.length > 0 && checked.length < chapters.length}
                            disabled={disabled || !chapters.length}
                            onChange={(event) =>
                                setSelected(event.target.checked ? chapters.map(({ key }) => key) : [])
                            }
                        >
                            全选
                        </Checkbox>
                        <span>已选 {checked.length} 章</span>
                    </Space>
                    <Space wrap>
                        <Button disabled={disabled || !checked.length} onClick={() => setSelected([])}>
                            取消选择
                        </Button>
                        <Button
                            data-admin-remove
                            danger
                            disabled={disabled || !checked.length}
                            onClick={() => setConfirm(true)}
                        >
                            批量删除
                        </Button>
                    </Space>
                </div>
            )}
            {!standalone && !chapters.length && <p>暂无章节</p>}
            {chapters.map((chapter, index) => (
                <div key={chapter.key} className={styles.chapter}>
                    <Checkbox
                        aria-label={'选择第 ' + (index + 1) + ' 章'}
                        checked={selected.includes(chapter.key)}
                        disabled={disabled}
                        onChange={(event) =>
                            setSelected((current) =>
                                event.target.checked
                                    ? [...current, chapter.key]
                                    : current.filter((key) => key !== chapter.key),
                            )
                        }
                    />
                    <Input
                        aria-label={'第 ' + (index + 1) + ' 章名称'}
                        value={chapter.name}
                        autoFocus={Boolean(focusChapterId && focusChapterId === chapter.chapter_id)}
                        disabled={disabled}
                        maxLength={sharedCourseLimits.name}
                        placeholder="章节名称"
                        onChange={(event) =>
                            onChange(
                                chapters.map((item) =>
                                    item.key === chapter.key ? { ...item, name: event.target.value } : item,
                                ),
                            )
                        }
                    />
                    <span>{chapter.tasks.length} 项任务</span>
                    <Button
                        disabled={disabled || index === 0}
                        onClick={() => move(index, -1)}
                        aria-label={'上移第 ' + (index + 1) + ' 章'}
                    >
                        上移
                    </Button>
                    <Button
                        disabled={disabled || index === chapters.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label={'下移第 ' + (index + 1) + ' 章'}
                    >
                        下移
                    </Button>
                    <label style={{ gridColumn: '2 / -1' }}>
                        本章要点
                        <Input.TextArea
                            aria-label={'第 ' + (index + 1) + ' 章要点'}
                            value={chapter.description ?? ''}
                            disabled={disabled}
                            maxLength={sharedCourseLimits.description}
                            autoSize={{ minRows: 2, maxRows: 5 }}
                            onChange={(event) =>
                                onChange(
                                    chapters.map((item) =>
                                        item.key === chapter.key ? { ...item, description: event.target.value } : item,
                                    ),
                                )
                            }
                        />
                    </label>
                    <div style={{ gridColumn: '2 / -1' }}>
                        <ChapterReferenceLinks
                            links={chapter['reference_links']}
                            materials={chapter['library_materials']}
                            onChangeMaterials={
                                disabled
                                    ? undefined
                                    : (library_materials) =>
                                          onChange(
                                              chapters.map((item) =>
                                                  item['key'] === chapter['key']
                                                      ? { ...item, library_materials }
                                                      : item,
                                              ),
                                          )
                            }
                            onChange={
                                disabled
                                    ? undefined
                                    : (reference_links) =>
                                          onChange(
                                              chapters.map((item) =>
                                                  item['key'] === chapter['key'] ? { ...item, reference_links } : item,
                                              ),
                                          )
                            }
                        />
                    </div>
                </div>
            ))}
            <Modal
                open={confirm}
                title="移除章节"
                okText="移除章节"
                cancelText="取消"
                okButtonProps={{ className: 'admin-remove-solid', danger: true }}
                onCancel={() => setConfirm(false)}
                onOk={() => {
                    onChange(chapters.filter((item) => !selected.includes(item.key)));
                    setSelected([]);
                    setConfirm(false);
                }}
            >
                <p>草稿将移除所选 {checked.length} 章及其任务，保存时会校验学习记录和其他引用。</p>
            </Modal>
        </section>
    );
}
