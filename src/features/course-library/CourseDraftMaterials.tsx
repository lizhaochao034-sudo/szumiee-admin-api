// 编辑正式课程外链，并展示发布快照中已有的资料。

import { Input, Modal } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { downloadLibraryFile, type LibraryFile, MAX_UPLOAD_BYTES, uploadLibraryFile } from '../engagement/libraryFiles';
import { requestResource, useListing } from '../engagement/transport';
import { findLinks, linkNames, readLink, type CourseLinkEdits, type Material } from './courseDraftMaterialsData';
import styles from './CourseDraftEditor.module.css';

// @param materials 课程详情或发布快照返回的资料。
// @returns 只读资料列表，只有对象键的文件不显示下载动作。
export function CourseMaterialList({ materials }: { materials: Material[] }) {
    return materials.length ? (
        <ul>
            {materials.map((item, index) => {
                const fileId = item['library_file_id'];
                const version = item['library_content_version'];
                const href =
                    fileId && version != null
                        ? '/api/auth/library/files/' +
                          encodeURIComponent(fileId) +
                          '/content?content_version=' +
                          version
                        : readLink(item['url']);

                return (
                    <li key={index}>
                        {href ? (
                            <a href={href} target="_blank" rel="noopener noreferrer">
                                {item['name']}
                            </a>
                        ) : (
                            <>{item['name']} · 暂无可打开的链接</>
                        )}
                    </li>
                );
            })}
        </ul>
    ) : (
        <p>暂无课程资料</p>
    );
}

type LibraryResource = Pick<LibraryFile, 'file_id' | 'title' | 'filename' | 'content_version' | 'size_bytes'>;

type LocatedFile = LibraryResource & { folder_id: string | null };
type FolderPath = { name: string }[];

function LibraryLocation({ file, close }: { file: LibraryResource; close: () => void }) {
    const [location, setLocation] = useState<{ names?: string[]; error?: string }>();
    const id = file['file_id'];

    useEffect(() => {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        const filePath = 'library/files/' + encodeURIComponent(id);

        async function locate() {
            try {
                const response = await requestResource(filePath, options);
                const detail: LocatedFile = await response.json();
                const folderId = detail['folder_id'];
                const folders: FolderPath = folderId
                    ? await (
                          await requestResource('library/folders/' + encodeURIComponent(folderId) + '/path', options)
                      ).json()
                    : [];

                if (!controller.signal.aborted) setLocation({ names: folders.map((folder) => folder['name']) });
            } catch (error) {
                if (!controller.signal.aborted) setLocation({ error: String(error) });
            }
        }

        void locate();
        return () => controller.abort();
    }, [id]);

    return (
        <Modal open title="资料位置" footer={null} onCancel={close}>
            <p>{file['title']}</p>
            {!location && <p role="status">正在读取资料位置…</p>}
            {location?.['names'] && <p>{['资料库', ...location['names']].join(' / ')}</p>}
            {location?.['error'] && <p role="alert">{location['error']}</p>}
        </Modal>
    );
}

function CoursePdfUpload({ onBind, materials }: { onBind: (file: LibraryResource) => void; materials: Material[] }) {
    const [file, setFile] = useState<File>();
    const [saved, setSaved] = useState<LibraryResource>();
    const [isUploading, setIsUploading] = useState(false);
    const [isUncertain, setUncertain] = useState(false);
    const isUploadDisabled = !file || isUploading || isUncertain || !!saved;
    const [error, setError] = useState('');
    const isBound = materials.some(
        (item) =>
            item['library_file_id'] === saved?.['file_id'] &&
            item['library_content_version'] === saved?.['content_version'],
    );

    async function upload() {
        if (isUploadDisabled) return;
        setError('');
        setIsUploading(true);
        try {
            if (!/\.pdf$/i.test(file.name) || (await file.slice(0, 5).text()) !== '%PDF-') {
                throw new Error('请选择 PDF 文件。');
            }
            if (file.size > MAX_UPLOAD_BYTES) throw new Error('单份 PDF 最多 10 MiB。');
            const result = await uploadLibraryFile(file, {
                purpose: 'general',
                title: [...file.name].slice(0, 120).join('').trim(),
                description: '',
                folder_id: null,
            });

            if (result['state'] === 'confirmed') {
                setSaved(result['file']);
            } else {
                setUncertain(true);
                setError('上传结果未确认，请先核对资料库。若仍需上传，请重新选择文件。');
            }
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '上传失败，请重试。');
        } finally {
            setIsUploading(false);
        }
    }

    return (
        <section aria-label="上传本机 PDF">
            <label>
                本机 PDF
                <input
                    type="file"
                    accept=".pdf,application/pdf"
                    disabled={isUploading}
                    onChange={(event) => {
                        setFile(event.target.files?.[0]);
                        setError('');
                        setSaved(undefined);
                        setUncertain(false);
                    }}
                />
            </label>
            <p>单份最多 10 MiB。上传会创建资料库文件，绑定需另存课程草稿。</p>
            <button type="button" disabled={isUploadDisabled} onClick={() => void upload()}>
                {isUploading ? '正在上传…' : '上传到资料库'}
            </button>
            {error && <p role="alert">{error}</p>}
            {saved && (
                <div>
                    <p role="status">
                        已上传 {saved['title']} · 内容 v{saved['content_version']}
                    </p>
                    <button type="button" disabled={isBound} onClick={() => onBind(saved)}>
                        绑定此 PDF
                    </button>
                </div>
            )}
        </section>
    );
}

function CourseLibraryLookup({
    materials,
    onBind,
}: {
    materials: Material[];
    onBind?: (file: LibraryResource) => void;
}) {
    const [query, setQuery] = useState('');
    const [search, setSearch] = useState<{ query: string; offsets: number[]; revision: number }>();
    const [downloadError, setDownloadError] = useState('');
    const [locatedFile, setLocatedFile] = useState<LibraryResource>();
    const offsets = search?.['offsets'] ?? [0];
    const params = new URLSearchParams({
        purpose: 'general',
        q: search?.['query'] ?? '',
        limit: '10',
        offset: String(offsets.at(-1)),
    });
    const result = useListing<LibraryResource>(
        search ? 'library/files?' + params.toString() : null,
        search?.['revision'] ?? 0,
    );
    const nextOffset = result?.['page']?.['next_offset'];

    async function download(file: LibraryResource) {
        setDownloadError('');
        try {
            await downloadLibraryFile(file);
        } catch (error) {
            setDownloadError(error instanceof Error ? error.message : '下载失败，请重试。');
        }
    }

    return (
        <section aria-label="查找资料库文件">
            <h4>查找资料库文件</h4>
            <p>可查找并下载有权访问的通用资料。选择后需保存草稿。</p>
            <label>
                资料关键词
                <Input maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <button
                type="button"
                onClick={() => {
                    setDownloadError('');
                    setSearch((previous) => ({
                        query: query.trim(),
                        offsets: [0],
                        revision: (previous?.['revision'] ?? 0) + 1,
                    }));
                }}
            >
                搜索资料
            </button>
            {search && !result && <p role="status">正在查找资料…</p>}
            {result?.['error'] && <p role="alert">{result['error']}</p>}
            {downloadError && <p role="alert">{downloadError}</p>}
            {result?.['page'] && (
                <>
                    {result['page']['items'].length ? (
                        <ul>
                            {result['page']['items'].map((file) => (
                                <li key={file['file_id']}>
                                    {file['title']} · 内容 v{file['content_version']}{' '}
                                    <button
                                        type="button"
                                        aria-label={'下载 ' + file['title']}
                                        onClick={() => void download(file)}
                                    >
                                        下载
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={'定位 ' + file['title']}
                                        onClick={() => setLocatedFile(file)}
                                    >
                                        定位
                                    </button>
                                    {onBind && (
                                        <button
                                            type="button"
                                            onClick={() => onBind(file)}
                                            disabled={materials.some(
                                                (item) =>
                                                    item['library_file_id'] === file['file_id'] &&
                                                    item['library_content_version'] === file['content_version'],
                                            )}
                                        >
                                            {'绑定 ' + file['title']}
                                        </button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p>没有符合条件的资料。</p>
                    )}
                    {(offsets.length > 1 || nextOffset != null) && search && (
                        <>
                            <button
                                type="button"
                                disabled={offsets.length < 2}
                                onClick={() => setSearch({ ...search, offsets: offsets.slice(0, -1) })}
                            >
                                上一页资料
                            </button>
                            <button
                                type="button"
                                disabled={nextOffset == null}
                                onClick={() =>
                                    nextOffset != null && setSearch({ ...search, offsets: [...offsets, nextOffset] })
                                }
                            >
                                下一页资料
                            </button>
                        </>
                    )}
                </>
            )}
            {locatedFile && <LibraryLocation file={locatedFile} close={() => setLocatedFile(undefined)} />}
        </section>
    );
}

// 编辑两个具名外链，显示已保存资料的链接状态。
// @param props 正文资料、待保存输入、校验和写权限。
// @returns 可展开的正式课程资源设置。
export default function CourseDraftMaterials({
    materials,
    edits,
    errors,
    disabled,
    onChange,
    onChangeMaterials,
    standalone,
    settings,
}: {
    materials: Material[];
    edits: CourseLinkEdits;
    errors: CourseLinkEdits;
    disabled: boolean;
    onChange: (edits: CourseLinkEdits) => void;
    onChangeMaterials: (materials: Material[]) => void;
    standalone?: boolean;
    settings?: ReactNode;
}) {
    function bind(file: LibraryResource) {
        onChangeMaterials([
            ...materials,
            {
                name: file['title'],
                oss_key: null,
                url: null,
                library_file_id: file['file_id'],
                library_content_version: file['content_version'],
            },
        ]);
    }

    const links = (
        <div className={styles['materialLinks']}>
            {linkNames.map((name) => {
                const matches = findLinks(materials, name);
                const error = errors[name];
                const value = matches.length === 1 ? matches[0]['url'] : '';

                return (
                    <label key={name}>
                        <span>{name}</span>
                        <Input
                            type="url"
                            placeholder="https://"
                            maxLength={2048}
                            aria-label={name}
                            status={error ? 'error' : undefined}
                            aria-invalid={Boolean(error)}
                            readOnly={disabled || matches.length > 1}
                            value={edits[name] ?? value ?? ''}
                            onChange={(event) => onChange({ ...edits, [name]: event.target.value })}
                        />
                        {error && <small role="alert">{error}</small>}
                        {matches.length > 1 && <small>已有多个同名外链，暂不可在此修改。</small>}
                    </label>
                );
            })}
        </div>
    );
    const library = (
        <>
            {!disabled && <CoursePdfUpload onBind={bind} materials={materials} />}
            <CourseLibraryLookup materials={materials} onBind={disabled ? undefined : bind} />
            {!disabled &&
                materials.map(
                    (item, index) =>
                        item['library_file_id'] && (
                            <button
                                data-admin-remove
                                type="button"
                                key={index}
                                onClick={() => onChangeMaterials(materials.filter((_, i) => i !== index))}
                            >
                                {'解除绑定 ' + item['name'] + ' v' + item['library_content_version']}
                            </button>
                        ),
                )}
            {materials.length > 0 && (
                <>
                    <h4>课程已有资料</h4>
                    <CourseMaterialList materials={materials} />
                </>
            )}
        </>
    );

    return standalone ? (
        <>
            <details className={styles['sectionCard']}>
                <summary>课程资源与设置</summary>
                {settings}
                {links}
            </details>
            <details className={styles['sectionCard']}>
                <summary>课程关联资料库</summary>
                {library}
            </details>
        </>
    ) : (
        <details>
            <summary>课程资源设置</summary>
            {links}
            {library}
        </details>
    );
}
