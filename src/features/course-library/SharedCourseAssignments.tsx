/**
 * @fileoverview 展示课程大作业与附件，并承接新增和编辑。
 *
 * 列表读取 GET /api/auth/learning/courses/{courseId}/assignments，新增用 POST、
 * 更新用 PUT /api/auth/learning/courses/{courseId}/assignments/{assignmentId}，请求体为 multipart 表单；
 * 版本冲突、登录失效或保存结果不明时锁定弹窗，要求先刷新列表再继续编辑。
 */

import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Empty, Input, Modal, Spin, Tag } from 'antd';
import { useEffect, useId, useRef, useState } from 'react';
import { useAdminSession } from '../auth/session';
import {
    AssignmentRequestError,
    assignmentFileLimits,
    downloadAssignmentFile,
    readAssignments,
    saveAssignment,
} from './sharedAssignmentApi';
import type { Assignment, AssignmentFile, AssignmentList } from './sharedAssignmentApi';
import styles from './CourseLibrary.module.css';

type Draft = {
    current?: Assignment;
    name: string;
    description: string;
    requirement?: File;
    attachments: File[];
    removedIds: string[];
};
/** 作业列表的读取状态，notice 保存保存成功后要跟随列表展示的提示。 */
type ListState = { data?: AssignmentList; error?: string; notice?: string };

/**
 * 为同源学习接口的地址生成下载链接。
 *
 * 服务端返回的 download_url 可能指向其他站点，校验 origin 与路径前缀后仍以相对路径渲染，
 * 不把外部地址当作附件打开；不满足条件时只显示文件名并标注不可下载。
 *
 * @param props 接口返回的附件元数据。
 */
function AttachmentLink({ file }: { file: AssignmentFile }) {
    const [failure, setFailure] = useState('');
    async function downloadFile(path: string) {
        setFailure('');
        try {
            await downloadAssignmentFile(path, file);
        } catch (error) {
            setFailure(error instanceof Error ? error.message : '无法读取附件');
        }
    }
    const url = URL.canParse(file.download_url, window.location.origin)
        ? new URL(file.download_url, window.location.origin)
        : undefined;
    if (url?.origin === window.location.origin && url.pathname.startsWith('/api/auth/learning/')) {
        return (
            <>
                <a
                    href={url.pathname + url.search}
                    onClick={(event) => {
                        event.preventDefault();
                        void downloadFile(url.pathname + url.search);
                    }}
                >
                    {file.original_name}
                </a>
                {failure && <span role="alert">{failure}</span>}
            </>
        );
    }
    return <span>{file.original_name}（无法下载）</span>;
}

/**
 * 检查每个待上传文件非空且不超过单文件大小上限。
 *
 * @param files 本次选择的文件。
 * @returns 首个不合格文件的提示，全部合格时返回空字符串。
 */
function fileError(files: File[]) {
    const invalid = files.find((file) => !file.size || file.size > assignmentFileLimits.bytes);
    return invalid ? '「' + invalid.name + '」必须为非空文件，且不得超过 10 MiB。' : '';
}

/**
 * 展示课程大作业与附件，并在允许写入时提供新增和编辑入口。
 *
 * 写权限同时受页面只读开关与服务端 can_write 约束；嵌入学习路线右栏时由
 * learning-routes/RouteArrangement.tsx 传入 readOnly，避免在路线视图里改动课程。
 *
 * @param props 课程 ID 及页面级的强制只读开关。
 */
export default function SharedCourseAssignments({
    courseId,
    readOnly = false,
}: {
    courseId: string;
    readOnly?: boolean;
}) {
    const id = useId();
    const [list, setList] = useState<ListState>({});
    // 用递增版本触发读取 effect，重试与保存后的回读都复用同一段加载逻辑。
    const [request, setRequest] = useState({ version: 0, notice: '' });
    const [draft, setDraft] = useState<Draft>();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    // 在版本冲突或写入结果未知时阻止直接重提，关闭弹窗后先刷新列表。
    const [needsRefresh, setNeedsRefresh] = useState(false);
    const lock = useRef(false);
    // 页面只读优先于服务端能力，列表权限未返回前同样不允许写入。
    const { identity } = useAdminSession();
    const canWrite =
        !readOnly &&
        identity.write_capabilities?.['business_admin'] === true &&
        identity['write_capabilities']?.['assignment_write'] === true &&
        list.data?.['can_write'] === true;

    useEffect(() => {
        const controller = new AbortController();
        void readAssignments(courseId, controller.signal)
            .then((data) => {
                if (!controller.signal.aborted) setList({ data, notice: request.notice });
            })
            .catch((failure: unknown) => {
                if (controller.signal.aborted) return;
                const message =
                    failure instanceof AssignmentRequestError ? failure.message : '课程大作业加载失败，请重试。';
                setList({ error: message, notice: request.notice });
            });
        return () => controller.abort();
    }, [courseId, request]);

    /**
     * 重新加载作业列表，并在回读时保留操作反馈。
     * @param notice 要随列表展示的提示。
     */
    function reload(notice = '') {
        setList({ notice });
        setRequest((previous) => ({ version: previous.version + 1, notice }));
    }

    /**
     * 从现有记录初始化编辑草稿，省略记录时初始化新建草稿。
     *
     * 已保存的要求 PDF 与附件保留在 current 中，draft.attachments 只放本次待上传的文件。
     *
     * @param current 待编辑的大作业，省略时表示新建。
     */
    function open(current?: Assignment) {
        setError('');
        setNeedsRefresh(false);
        setDraft({
            current,
            name: current?.name ?? '',
            description: current?.description ?? '',
            attachments: [],
            removedIds: [],
        });
    }

    /**
     * 合并本次变化的草稿字段并清除旧提示。
     *
     * 文件选择失败时由调用方保留原草稿，不会经过这里。
     *
     * @param fields 本次改变的字段。
     */
    function change(fields: Partial<Draft>) {
        setError('');
        setDraft((previous) => previous && { ...previous, ...fields });
    }

    /**
     * 核验作业要求文件的大小与 PDF 扩展名。
     *
     * 校验失败只给出提示，不覆盖已经选好的文件。
     *
     * @param file 本次选中的作业要求文件。
     */
    function chooseRequirement(file?: File) {
        if (!file) return;
        const invalid = fileError([file]) || (!/\.pdf$/i.test(file.name) ? '作业要求须为 PDF 文件。' : '');
        if (invalid) setError(invalid);
        else change({ requirement: file });
    }

    /**
     * 追加配套资料并校验合计数量。
     *
     * 数量上限按“已存附件减去待移除项 + 本次新增”计算，删除旧附件后可腾出名额。
     *
     * @param files 本次选中的配套资料。
     */
    function chooseAttachments(files: File[]) {
        if (!draft || !files.length) return;
        const attachments = [...draft.attachments, ...files];
        const retained = (draft.current?.attachments.length ?? 0) - draft.removedIds.length;
        const invalid =
            fileError(files) ||
            (retained + attachments.length > assignmentFileLimits.attachments ? '配套资料最多 5 份。' : '');
        if (invalid) setError(invalid);
        else change({ attachments });
    }

    /**
     * 校验并保存草稿，成功后回读列表。
     *
     * 版本冲突、登录失效、权限不足、作业已不存在或未收到响应时标记 needsRefresh，
     * 弹窗保持打开直到关闭并重新读取，避免用过期版本反复提交。
     *
     * @returns 保存结果已应用到界面后完成的 Promise。
     */
    async function submit() {
        if (!draft || !canWrite || needsRefresh || lock.current) return;
        const name = draft.name.trim();
        if (!name) {
            setError('请输入作业名称。');
            return;
        }
        if (!draft.current && !draft.requirement) {
            setError('请选择作业要求 PDF。');
            return;
        }
        lock.current = true;
        setSaving(true);
        setError('');
        try {
            await saveAssignment(courseId, { ...draft, name, description: draft.description.trim() }, draft.current);
            setDraft(undefined);
            reload('大作业已保存。');
        } catch (failure) {
            if (failure instanceof AssignmentRequestError && [0, 401, 403, 404, 409].includes(failure.status))
                setNeedsRefresh(true);
            setError(failure instanceof AssignmentRequestError ? failure.message : '保存失败，请稍后重试。');
        } finally {
            lock.current = false;
            setSaving(false);
        }
    }

    /**
     * 关闭编辑对话框，必要时先刷新列表。
     *
     * 保存请求仍在进行时忽略关闭，防止请求结束后回写到已卸载的草稿。
     */
    function close() {
        if (lock.current) return;
        setDraft(undefined);
        if (needsRefresh) reload();
    }

    return (
        <section className={styles.chapterDirectory + ' ' + styles.assignmentsPanel} aria-labelledby={id}>
            <header className={styles.taskPanelHeading}>
                <h2 id={id}>课程大作业</h2>
                {canWrite && (
                    <Button color="primary" variant="filled" icon={<PlusOutlined />} onClick={() => open()}>
                        新增大作业
                    </Button>
                )}
                {!readOnly && list.data && !canWrite && <Tag>只读</Tag>}
            </header>
            {list.notice && <Alert type="success" showIcon title={list.notice} />}
            {list.error && (
                <Alert
                    type="error"
                    showIcon
                    title={list.error}
                    action={
                        <Button size="small" onClick={() => reload(list.notice)}>
                            重试
                        </Button>
                    }
                />
            )}
            {!list.data && !list.error && <Spin size="small" />}
            {list.data &&
                (list.data.items.length ? (
                    <ul className={styles.chapterList}>
                        {list.data.items.map((item) => (
                            <li key={item.assignment_id} className={styles.assignmentRow}>
                                <div className={styles.sharedTaskDetails}>
                                    <strong>{item.name}</strong>
                                    {item.description && <p className={styles.description}>{item.description}</p>}
                                    {item.requirement_pdf ? (
                                        <p>
                                            要求 PDF：
                                            <AttachmentLink file={item.requirement_pdf} />
                                        </p>
                                    ) : (
                                        <p>暂无可下载的要求 PDF</p>
                                    )}
                                    {item.attachments.length > 0 && (
                                        <ul className={styles.assignmentFiles} aria-label="配套资料">
                                            {item.attachments.map((file) => (
                                                <li key={file.file_id}>
                                                    <AttachmentLink file={file} />
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                                {canWrite && (
                                    <Button size="small" type="link" onClick={() => open(item)}>
                                        编辑
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无课程大作业" />
                ))}
            {canWrite && draft && (
                <Modal
                    open
                    title={draft.current ? '编辑大作业' : '新增大作业'}
                    okText="保存"
                    cancelText="取消"
                    onOk={() => void submit()}
                    onCancel={close}
                    confirmLoading={saving}
                    okButtonProps={{ className: 'admin-primary-gradient', disabled: needsRefresh }}
                    cancelButtonProps={{ disabled: saving }}
                    closable={!saving}
                    keyboard={!saving}
                    mask={{ closable: false }}
                >
                    <div className={styles.taskForm}>
                        {error && <Alert type="error" showIcon title={error} />}
                        <fieldset disabled={saving || needsRefresh} className={styles.taskFormFields}>
                            <label>
                                作业名称
                                <Input value={draft.name} onChange={(event) => change({ name: event.target.value })} />
                            </label>
                            <label>
                                文字要求
                                <Input.TextArea
                                    rows={4}
                                    value={draft.description}
                                    onChange={(event) => change({ description: event.target.value })}
                                />
                            </label>
                            <label>
                                要求 PDF
                                <input
                                    type="file"
                                    accept=".pdf,application/pdf"
                                    onChange={(event) => {
                                        chooseRequirement(event.currentTarget.files?.[0]);
                                        event.currentTarget.value = '';
                                    }}
                                />
                            </label>
                            {draft.requirement ? (
                                <div className={styles.assignmentFileRow}>
                                    <span>待上传：{draft.requirement.name}</span>
                                    <Button size="small" type="link" onClick={() => change({ requirement: undefined })}>
                                        取消选择
                                    </Button>
                                </div>
                            ) : (
                                draft.current?.requirement_pdf && (
                                    <div>
                                        已保存：
                                        <AttachmentLink file={draft.current.requirement_pdf} />
                                    </div>
                                )
                            )}
                            <label>
                                配套资料
                                <input
                                    type="file"
                                    multiple
                                    onChange={(event) => {
                                        chooseAttachments(Array.from(event.currentTarget.files ?? []));
                                        event.currentTarget.value = '';
                                    }}
                                />
                            </label>
                            <small className={styles.note}>
                                单文件上限 10 MiB，配套资料最多 5 份。附件随作业一起保存。
                            </small>
                            {draft.current?.attachments.map((file) => {
                                const removed = draft.removedIds.includes(file.file_id);
                                return (
                                    <div key={file.file_id} className={styles.assignmentFileRow}>
                                        {removed ? (
                                            <span>待移除：{file.original_name}</span>
                                        ) : (
                                            <AttachmentLink file={file} />
                                        )}
                                        <Button
                                            data-admin-remove={!removed}
                                            size="small"
                                            type="link"
                                            danger={!removed}
                                            onClick={() => {
                                                if (
                                                    removed &&
                                                    draft.current &&
                                                    draft.current.attachments.length -
                                                        draft.removedIds.length +
                                                        draft.attachments.length >=
                                                        assignmentFileLimits.attachments
                                                ) {
                                                    setError('配套资料最多 5 份，请先移除其他资料。');
                                                    return;
                                                }
                                                change({
                                                    removedIds: removed
                                                        ? draft.removedIds.filter((fileId) => fileId !== file.file_id)
                                                        : [...draft.removedIds, file.file_id],
                                                });
                                            }}
                                        >
                                            {removed ? '恢复' : '移除'}
                                        </Button>
                                    </div>
                                );
                            })}
                            {draft.attachments.map((file, index) => (
                                <div key={index + '-' + file.name} className={styles.assignmentFileRow}>
                                    <span>待上传：{file.name}</span>
                                    <Button
                                        data-admin-remove
                                        size="small"
                                        type="link"
                                        onClick={() =>
                                            change({
                                                attachments: draft.attachments.filter(
                                                    (_, fileIndex) => fileIndex !== index,
                                                ),
                                            })
                                        }
                                    >
                                        移除
                                    </Button>
                                </div>
                            ))}
                        </fieldset>
                    </div>
                </Modal>
            )}
        </section>
    );
}
