// 通过弹窗查看和维护资料。
import { useAdminSession } from '../auth/session';
import { Button, Modal } from 'antd';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { downloadLibraryFile, type LibraryFile, readLibraryImage, uploadLibraryFile } from './libraryFiles';
import { readData } from './transport';
import './file-panel.css';

const REFERENCE_LABELS: Readonly<Record<string, string>> = {
    course: '课程',
    certification: '认定',
    notification: '通知',
    badge: '徽章',
    avatar: '头像',
};

interface Props {
    location?: string;
    busy?: boolean;
    initialMode?: 'detail' | 'edit';
    file: LibraryFile;
    run: (fn: () => Promise<void>) => Promise<void>;
    onChanged: (result?: 'archived' | LibraryFile) => Promise<void>;
    onClose: () => void;
}

// @param props 包含服务端详情和写后回读回调。
// @returns 只对当前可见文件展示的编辑和下载控件。
export function FilePanel({ file, run, onChanged, onClose, location, busy, initialMode = 'detail' }: Props) {
    const canWrite = useAdminSession().identity.write_capabilities?.['library_file_write'] === true;
    const [isEditing, setEditing] = useState(canWrite && initialMode === 'edit');
    const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
    const [title, setTitle] = useState<string>();
    const [description, setDescription] = useState<string>();
    const [category, setCategory] = useState<string>();
    const [folderId, setFolderId] = useState<string>();
    const [kind, setKind] = useState('course');
    const [target, setTarget] = useState('');
    const [replacement, setReplacement] = useState<File>();
    const [inputRevision, setInputRevision] = useState(0);
    const previewRequest = useRef<AbortController | null>(null);
    const previewUrl = useRef<string | undefined>(undefined);
    const [preview, setPreview] = useState<{ fileId: string; contentVersion: number; url: string }>();
    const fileId = file['file_id'];
    const contentVersion = file['content_version'];
    const image =
        preview?.['fileId'] === fileId && preview['contentVersion'] === contentVersion ? preview['url'] : undefined;
    const version = file['version'];
    const path = 'library/files/' + fileId;
    const isImage = ['image/png', 'image/jpeg', 'image/webp'].includes(file['media_type']);

    // 解码成功就移交地址，组件卸载时即使界面尚未提交也能释放。
    const releasePreview = useCallback(() => {
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = undefined;
    }, []);

    useLayoutEffect(
        () => () => {
            previewRequest.current?.abort();
            releasePreview();
        },
        [fileId, contentVersion, releasePreview],
    );

    function clearPreview() {
        releasePreview();
        setPreview(undefined);
    }

    async function saveFields(fields: object) {
        if (!canWrite) throw new Error('当前会话未开放资料维护');
        await readData(path, 'PATCH', { expected_version: version, ...fields });
        await onChanged();
    }

    async function replaceFile() {
        if (!canWrite) throw new Error('当前会话未开放资料维护');
        if (!replacement) return;
        const result = await uploadLibraryFile(replacement, { original: file });
        const saved = result['state'] === 'confirmed' ? result['file'] : undefined;
        const warning = result['state'] === 'conflict' ? result['message'] : '替换结果未确认，请核对文件内容';

        // 明确拒绝已在上传时抛出。其他情况清除本次选择，避免按回读到的新版本重复追加。
        setReplacement(undefined);
        setInputRevision((value) => value + 1);
        clearPreview();
        try {
            await onChanged(saved);
        } catch {
            throw new Error((saved ? '文件内容已替换' : warning) + '，详情读取失败，请重新读取详情。');
        }

        if (!saved) throw new Error(warning);
    }

    async function previewImage() {
        previewRequest.current?.abort();
        const controller = new AbortController();
        const { signal } = controller;

        previewRequest.current = controller;
        try {
            const blob = await readLibraryImage(file, signal);

            if (signal.aborted) return;
            const url = URL.createObjectURL(blob);
            const release = () => URL.revokeObjectURL(url);

            // 解码不能直接取消。提交预览前由请求持有地址，卸载时立即释放。
            signal.addEventListener('abort', release, { once: true });
            try {
                const candidate = new Image();

                candidate.src = url;
                await candidate.decode();
                if (signal.aborted) return;
                releasePreview();
                previewUrl.current = url;
                setPreview({ fileId, contentVersion, url });
            } catch {
                if (!signal.aborted) release();
                throw new Error('图片预览失败，请重新读取后重试。');
            } finally {
                signal.removeEventListener('abort', release);
            }
        } catch (error) {
            if (!signal.aborted) throw error;
        } finally {
            if (previewRequest.current === controller) previewRequest.current = null;
        }
    }

    const fields = { title, description, category, folder_id: folderId };
    const changes = Object.fromEntries(
        Object.entries(fields)
            .filter(([key, value]) => value !== undefined && value !== (file[key as keyof typeof fields] ?? ''))
            .map(([key, value]) => [key, value || null]),
    );
    const hasChanges = Object.keys(changes).length > 0;
    const size = file['size_bytes'];
    const sizeLabel =
        size < 1024
            ? size + ' B'
            : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(size / 1024) + ' KB';

    function act(action: () => Promise<void>, success?: string) {
        void run(async () => {
            setFeedback(undefined);
            try {
                await action();
                if (success) setFeedback({ text: success });
            } catch (error) {
                setFeedback({ text: String(error), error: true });
            }
        });
    }

    function resetFields() {
        setTitle(undefined);
        setDescription(undefined);
        setCategory(undefined);
        setFolderId(undefined);
    }

    function closeDialog() {
        if (busy) return;
        if (!isEditing) {
            onClose();
            return;
        }

        if ((hasChanges || replacement) && !window.confirm('放弃未保存的资料修改？')) return;
        resetFields();
        setReplacement(undefined);
        setTarget('');
        clearPreview();
        setFeedback(undefined);
        setEditing(false);
    }

    const footer = isEditing ? (
        <>
            <Button disabled={busy} onClick={closeDialog}>
                返回详情
            </Button>
            <Button
                type="primary"
                className="admin-primary-gradient"
                disabled={busy || !hasChanges || !(title ?? file['title']).trim()}
                onClick={() =>
                    act(async () => {
                        await saveFields(changes);
                        resetFields();
                    }, '资料信息已保存')
                }
            >
                保存文件资料
            </Button>
        </>
    ) : (
        <>
            <Button disabled={busy} onClick={closeDialog}>
                关闭
            </Button>
            <Button
                disabled={busy}
                aria-disabled={!canWrite || undefined}
                onClick={() => {
                    if (!canWrite) return setFeedback({ text: '当前会话未开放资料维护', error: true });
                    setFeedback(undefined);
                    setEditing(true);
                }}
            >
                编辑资料
            </Button>
            <Button
                disabled={busy}
                type="primary"
                className="admin-primary-gradient"
                onClick={() => act(() => downloadLibraryFile(file))}
            >
                下载文件
            </Button>
        </>
    );

    return (
        <Modal
            open
            centered
            width={isEditing ? 620 : 450}
            className="library-file-modal"
            title={isEditing ? '编辑资料' : '资料详情'}
            footer={footer}
            onCancel={closeDialog}
            mask={{ closable: false }}
            closable={!busy}
            keyboard={!busy}
        >
            {isEditing ? (
                <fieldset disabled={busy} className="library-file-edit">
                    <label>
                        文件标题
                        <input value={title ?? file['title']} onChange={(e) => setTitle(e.target.value)} />
                    </label>
                    <label>
                        描述
                        <textarea
                            value={description ?? file['description'] ?? ''}
                            onChange={(e) => setDescription(e.target.value)}
                        />
                    </label>
                    <label>
                        分类
                        <input
                            value={category ?? file['category'] ?? ''}
                            onChange={(e) => setCategory(e.target.value)}
                        />
                    </label>
                    <label>
                        所在目录 ID（留空为根）
                        <input
                            value={folderId ?? file['folder_id'] ?? ''}
                            onChange={(e) => setFolderId(e.target.value)}
                        />
                    </label>
                    <details className="library-file-advanced">
                        <summary>高级操作</summary>
                        <p>
                            元数据 v{version} · 内容 v{file['content_version']}
                        </p>
                        <h3>课程资料使用记录</h3>
                        {file['course_usages'] == null ? (
                            <p>课程资料使用记录暂不可用。</p>
                        ) : file['course_usages'].length === 0 ? (
                            <p>暂无课程资料使用记录。</p>
                        ) : (
                            <ul>
                                {file['course_usages'].map((usage) => (
                                    <li
                                        key={JSON.stringify([
                                            usage['course_id'],
                                            usage['source'],
                                            usage['course_version_id'],
                                            usage['chapter_id'],
                                            usage['content_version'],
                                        ])}
                                    >
                                        {usage['course_name']} ·{' '}
                                        {usage['source'] === 'draft'
                                            ? '草稿'
                                            : '发布版本 ' +
                                              (usage['course_version_number'] ?? usage['course_version_id'] ?? '—')}
                                        {' · '}
                                        {usage['chapter_name'] || usage['chapter_id'] || '课程附件'}
                                        {' · 内容 v'}
                                        {usage['content_version']}
                                    </li>
                                ))}
                            </ul>
                        )}
                        <h3>资料库引用登记</h3>
                        <p>此处维护资料库登记。课程附件和章节资料请在课程编辑中维护。</p>
                        {file.references.length > 0 && <p>资料归档前需解除引用。解除前请在对应业务中核对影响。</p>}
                        {file.references.length ? (
                            file.references.map((ref) => (
                                <p key={ref.kind + ref.target_id}>
                                    {REFERENCE_LABELS[ref.kind] ?? ref.kind} · {ref.target_id}{' '}
                                    <button
                                        data-admin-remove
                                        onClick={() => {
                                            if (confirm('解除资料库引用 ' + ref.target_id + '？')) {
                                                act(() => saveFields({ remove_references: [ref] }), '引用已解除');
                                            }
                                        }}
                                    >
                                        解除引用
                                    </button>
                                </p>
                            ))
                        ) : (
                            <p>暂无可见引用</p>
                        )}
                        <label>
                            引用类型
                            <select value={kind} onChange={(e) => setKind(e.target.value)}>
                                {Object.entries(REFERENCE_LABELS).map(([key, label]) => (
                                    <option key={key} value={key}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            引用对象 ID
                            <input value={target} onChange={(e) => setTarget(e.target.value)} />
                        </label>
                        <button
                            disabled={!target.trim()}
                            onClick={() =>
                                act(async () => {
                                    await saveFields({ add_references: [{ kind, target_id: target.trim() }] });
                                    setTarget('');
                                }, '引用已添加')
                            }
                        >
                            添加引用
                        </button>
                        <h3>文件维护</h3>
                        <label>
                            替换内容
                            <input
                                type="file"
                                key={file['content_version'] + ':' + inputRevision}
                                onChange={(e) => setReplacement(e.target.files?.[0])}
                            />
                        </label>
                        <div className="library-file-actions">
                            <Button disabled={!replacement || busy} onClick={() => act(replaceFile, '文件内容已替换')}>
                                确认替换
                            </Button>
                            {isImage && (
                                <Button disabled={busy} onClick={() => act(previewImage)}>
                                    预览图片
                                </Button>
                            )}
                            <Button disabled={busy} onClick={() => act(() => downloadLibraryFile(file))}>
                                下载文件
                            </Button>
                            <Button disabled={busy} onClick={() => act(() => onChanged(), '资料已重新读取')}>
                                重新读取详情
                            </Button>
                            <Button
                                data-admin-remove
                                disabled={busy}
                                aria-disabled={!canWrite || undefined}
                                danger
                                onClick={() => {
                                    if (!canWrite) {
                                        return setFeedback({ text: '当前会话未开放资料维护', error: true });
                                    }
                                    if (!window.confirm('归档资料 ' + file['title'] + '？文件历史版本保留。')) return;
                                    act(async () => {
                                        await readData(path + '?expected_version=' + version, 'DELETE');
                                        await onChanged('archived');
                                    });
                                }}
                            >
                                归档文件
                            </Button>
                        </div>
                        {image && <img src={image} alt={file['title'] + ' 预览'} className="library-file-preview" />}
                    </details>
                </fieldset>
            ) : (
                <section className="library-file-info" aria-label="资料详情信息">
                    <h2>{file['title']}</h2>
                    <dl>
                        <dt>所在位置</dt>
                        <dd>{location || (file['folder_id'] ? '—' : '资料云盘')}</dd>
                        <dt>原文件</dt>
                        <dd>{file['filename'] || '—'}</dd>
                        <dt>大小</dt>
                        <dd>{sizeLabel}</dd>
                        <dt>更新日期</dt>
                        <dd>{file['updated_at']?.slice(0, 10) || '—'}</dd>
                        <dt>说明</dt>
                        <dd>{file['description']?.trim() ? file['description'] : '暂无说明'}</dd>
                    </dl>
                </section>
            )}
            {feedback && (
                <p role={feedback['error'] ? 'alert' : 'status'} className="library-file-feedback">
                    {feedback['text']}
                </p>
            )}
        </Modal>
    );
}
