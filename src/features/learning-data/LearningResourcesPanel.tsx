/**
 * @fileoverview 在课程库与学习路线中展示并编辑课程、章节的学习资料面板。
 *
 * 共享资料（课程 materials、章节 references、resource_ids）随课程详情下发，本面板只读；
 * 管理员新增的链接、章节选中的课程链接和说明保存在当前浏览器 localStorage，
 * 按管理员、课程与可选章节分隔，不提交到共享接口。折叠模式供路线编排页使用。
 */

import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Input, Modal, Space } from 'antd';
import { useId, useState } from 'react';
import { useAdminSession } from '../auth/session';
import {
    emptyResources,
    normalizeResourceUrl,
    useLocalLearningResources,
    type ResourceLink,
} from './localLearningResources';
import type { Chapter, CourseContent } from './types';
import styles from './LearningResourcesPanel.module.css';

/** 面板入参：课程内容提供共享资料，传入章节时按章节维度编辑。 */
type Props = { courseId: string; content: CourseContent; chapter?: Chapter; collapsible?: boolean };
/** 资料对话框的三种编辑态：新增链接、编辑说明、勾选课程链接。 */
type Dialog =
    { kind: 'link'; name: string; url: string } | { kind: 'note'; note: string } | { kind: 'choose'; urls: string[] };
/** 各编辑态对应的对话框标题。 */
const titles = { link: '添加链接', note: '编辑说明', choose: '选择课程链接' };

/**
 * 按规范化 URL 合并共享资料与浏览器链接。
 *
 * 同一地址只保留首次出现的名称，重复项被丢弃；无法规范化的地址（为空、非 HTTP(S)
 * 或含账号密码）不进入列表，只作为没有可打开链接的资料单独展示。
 *
 * @param links 待合并的链接候选，url 可能为空。
 * @returns 以规范化 URL 为键的资料索引，保持首次出现顺序。
 */
function collectLinks(links: Array<{ name: string; url: string | null }>) {
    const result = new Map<string, ResourceLink>();
    for (const { name, url } of links) {
        const href = normalizeResourceUrl(url ?? undefined);
        if (href && !result.has(href)) result.set(href, { name, url: href });
    }
    return result;
}

/**
 * 为课程库和学习路线提供课程与章节的资料面板。
 *
 * 以管理员、课程和章节拼成 key，切换作用域时重建内部组件，避免上一门课程未提交的
 * 对话框与提示残留；共享资料和本地存储都在子组件内读取。
 *
 * @param props 课程内容、可选章节及是否折叠展示。
 */
export default function LearningResourcesPanel(props: Props) {
    const { identity } = useAdminSession();
    // 用作用域拼成 key，切换课程或章节时重建子树，清空未提交的对话框与错误提示。
    const scope = JSON.stringify([identity.id, props.courseId, props.chapter?.chapter_id]);
    return <ResourceSection key={scope} adminId={identity.id} {...props} />;
}

/**
 * 合并共享链接与浏览器保存的资料，并在当前作用域内编辑。
 *
 * 章节级只保存选中的课程链接和额外链接，名称与可用性始终随课程链接变化；
 * 课程级直接编辑课程键下的链接与说明。共享数据只读，本组件不提交任何接口。
 *
 * @param props 当前管理员、课程内容、可选章节及展示方式。
 */
function ResourceSection({ adminId, courseId, content, chapter, collapsible }: Props & { adminId: string }) {
    const displayId = useId();
    const course = useLocalLearningResources(adminId, courseId);
    const chapterResources = useLocalLearningResources(adminId, courseId, chapter?.chapter_id);
    // 章节面板写章节键，但仍需课程键的数据来展开继承链接与已选链接。
    const storage = chapter ? chapterResources : course;
    // 读取失败或尚未写入时用空数据占位，按钮是否可点由 data 是否存在决定。
    const resources = storage.data ?? emptyResources;
    const [dialog, setDialog] = useState<Dialog>();
    const [error, setError] = useState('');
    const courseLinks = collectLinks([...(content.materials ?? []), ...(course.data?.links ?? [])]);
    // 章节只保存选中的 URL，名称与可用性随课程链接变化。
    const inheritedLinks = resources.selectedUrls.flatMap((url) => courseLinks.get(url) ?? []);
    const links = chapter
        ? collectLinks([...(chapter.references ?? []), ...resources.links, ...inheritedLinks])
        : courseLinks;
    // 章节只列可打开的链接；没有地址的课程资料留给课程级面板提示。
    const unlinkedMaterials = chapter
        ? []
        : (content.materials ?? []).filter((material) => !normalizeResourceUrl(material.url ?? undefined));
    // 章节不继承课程说明，避免同一段说明在每个章节重复出现。
    const note = resources.note || (chapter ? '' : content.material_notes);

    /**
     * 清除上次保存留下的提示，并打开对应的编辑对话框。
     *
     * @param next 要编辑的资料状态。
     */
    function open(next: Dialog) {
        setError('');
        setDialog(next);
    }

    /**
     * 校验并保存当前对话框内容，成功后关闭对话框。
     *
     * 链接必须有名称，地址需为 HTTP(S) 且不含账号密码，重复地址提示"此链接已添加。"；
     * 说明按去掉首尾空白后保存；选择课程链接时只保留仍然存在的课程链接。
     * 保存失败时保持对话框与输入，并把存储层错误显示在表单顶部。
     */
    function save() {
        if (!dialog) return;
        try {
            if (dialog.kind === 'link') {
                const name = dialog.name.trim();
                const url = normalizeResourceUrl(dialog.url);
                if (!name) throw new Error('请输入链接名称。');
                if (!url) throw new Error('请输入完整的 HTTP 或 HTTPS 链接，地址不能含用户名和密码。');
                storage.update((current) => {
                    if (links.has(url) || current.links.some((item) => item.url === url))
                        throw new Error('此链接已添加。');
                    return { ...current, links: [...current.links, { name, url }] };
                });
            } else if (dialog.kind === 'note') {
                storage.update((current) => ({ ...current, note: dialog.note.trim() }));
            } else {
                storage.update((current) => ({
                    ...current,
                    selectedUrls: dialog.urls.filter((url) => courseLinks.has(url)),
                }));
            }
            setDialog(undefined);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : '无法保存学习资料。');
        }
    }

    const panel = (
        <section className={styles.panel} aria-labelledby={displayId}>
            <div className={styles.heading}>
                <h3 id={displayId}>
                    {chapter ? '本章参考资料' : '学习资料说明'}
                    {chapter && <small className={styles.count}>共 {links.size} 项</small>}
                </h3>
                <Space size={6} wrap>
                    <Button
                        size="small"
                        color={chapter ? 'primary' : undefined}
                        variant={chapter ? 'filled' : undefined}
                        icon={chapter ? <PlusOutlined /> : undefined}
                        disabled={!storage.data}
                        onClick={() => open({ kind: 'link', name: '', url: '' })}
                    >
                        {chapter ? '添加参考链接' : '添加链接'}
                    </Button>
                    {chapter && (
                        <Button
                            size="small"
                            disabled={!storage.data || !course.data}
                            onClick={() => open({ kind: 'choose', urls: resources.selectedUrls })}
                        >
                            选择课程链接
                        </Button>
                    )}
                    <Button
                        size="small"
                        disabled={!storage.data}
                        onClick={() => open({ kind: 'note', note: resources.note })}
                    >
                        编辑说明
                    </Button>
                </Space>
            </div>
            <small className={styles.muted}>新增链接和说明仅保存在当前浏览器。</small>
            {!storage.data && <Alert showIcon type="warning" title="暂时无法读取或保存本地学习资料。" />}
            {note && <p className={styles.note}>{note}</p>}
            {links.size || unlinkedMaterials.length ? (
                <ul className={styles.links}>
                    {[...links.values()].map(({ name, url }) => (
                        <li key={url}>
                            <a href={url} target="_blank" rel="noopener noreferrer">
                                {name}
                            </a>
                        </li>
                    ))}
                    {unlinkedMaterials.map(({ name }, index) => (
                        <li key={index}>
                            {name} <small className={styles.muted}>暂无可打开的链接</small>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className={styles.muted}>{chapter ? '暂无参考链接' : '暂无资料链接'}</p>
            )}
            {dialog && (
                <Modal
                    open
                    title={titles[dialog.kind]}
                    okText="保存"
                    okButtonProps={{ className: 'admin-primary-gradient' }}
                    cancelText="取消"
                    onCancel={() => setDialog(undefined)}
                    onOk={save}
                >
                    <div className={styles.fields}>
                        {error && <Alert showIcon type="error" title={error} />}
                        {dialog.kind === 'link' && (
                            <>
                                <label>
                                    链接名称
                                    <Input
                                        aria-label="链接名称"
                                        maxLength={120}
                                        value={dialog.name}
                                        onChange={(event) => setDialog({ ...dialog, name: event.target.value })}
                                    />
                                </label>
                                <label>
                                    链接地址
                                    <Input
                                        aria-label="链接地址"
                                        placeholder="https://"
                                        maxLength={2048}
                                        value={dialog.url}
                                        onChange={(event) => setDialog({ ...dialog, url: event.target.value })}
                                    />
                                </label>
                            </>
                        )}
                        {dialog.kind === 'note' && (
                            <label>
                                资料说明
                                <Input.TextArea
                                    aria-label="资料说明"
                                    rows={4}
                                    maxLength={2000}
                                    value={dialog.note}
                                    onChange={(event) => setDialog({ ...dialog, note: event.target.value })}
                                />
                            </label>
                        )}
                        {dialog.kind === 'choose' &&
                            (courseLinks.size ? (
                                <div className={styles.fields}>
                                    {[...courseLinks.values()].map(({ name, url }) => (
                                        <Checkbox
                                            key={url}
                                            checked={dialog.urls.includes(url)}
                                            onChange={(event) => {
                                                const urls = event.target.checked
                                                    ? [...dialog.urls, url]
                                                    : dialog.urls.filter((item) => item !== url);
                                                setDialog({ kind: 'choose', urls });
                                            }}
                                        >
                                            {name}
                                        </Checkbox>
                                    ))}
                                </div>
                            ) : (
                                <p className={styles.muted}>请先返回课程章节，添加课程资料链接。</p>
                            ))}
                    </div>
                </Modal>
            )}
        </section>
    );

    return collapsible ? (
        <details className={styles.collapsible}>
            <summary>
                <strong>课程资源与资料</strong>
                <small className={styles.muted}>{links.size + unlinkedMaterials.length} 项资料</small>
            </summary>
            {panel}
        </details>
    ) : (
        panel
    );
}
