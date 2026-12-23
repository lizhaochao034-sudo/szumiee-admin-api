import { LEVELS } from './data';
// 保存证书模板文件到真实资料目录。
import { Button, Input, Modal, Select } from 'antd';
import { useRef, useState } from 'react';
import { MAX_UPLOAD_BYTES, uploadLibraryFile } from '../engagement/libraryFiles';
import { useListing } from '../engagement/transport';
import './certificate-template.css';

interface Folder {
    folder_id: string;
    name: string;
}

interface UploadProps {
    close: () => void;
    onSaved: () => void;
}

// @param props 关闭弹窗和保存成功时的回调。
// @returns 协会资料目录中的 PDF 模板上传弹窗。
export function CertificateTemplateUpload({ close, onSaved }: UploadProps) {
    const [revision, setRevision] = useState(0);
    const [rootId, setRootId] = useState('');
    const [trail, setTrail] = useState<Folder[]>([]);
    const [file, setFile] = useState<File>();
    const [title, setTitle] = useState('');
    const [year, setYear] = useState(() => String(new Date().getFullYear()));
    const [rank, setRank] = useState<string>();
    const [edition, setEdition] = useState('1');
    const [description, setDescription] = useState('认定证书模板');
    const [error, setError] = useState('');
    const [isSaving, setSaving] = useState(false);
    const [isUncertain, setUncertain] = useState(false);
    const pending = useRef(false);
    const roots = useListing<Folder>('library/folders?limit=100', revision, true);
    const choices = roots?.page?.items.filter((item) => item['name'] === '协会资料') ?? [];
    const root = choices.find((item) => item['folder_id'] === rootId) ?? choices[0];
    const folder = trail.at(-1) ?? root;
    const children = useListing<Folder>(
        folder ? 'library/folders?limit=100&parent_id=' + encodeURIComponent(folder['folder_id']) : null,
        revision,
        true,
    );
    const path = root ? [root, ...trail] : [];
    const directoryError = roots?.error ?? children?.error;
    const isSaveDisabled =
        isSaving ||
        isUncertain ||
        !file ||
        !folder ||
        !title.trim() ||
        !rank ||
        !/^\d{4}$/.test(year) ||
        !/^([1-9]\d{0,3})$/.test(edition);

    async function saveTemplate() {
        if (pending.current || isSaveDisabled) return;
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            const result = await uploadLibraryFile(file, {
                purpose: 'template',
                title: title.trim(),
                description: '[工程师认定 ' + year + ' ' + rank + ' V' + edition + '] ' + description.trim(),
                folder_id: folder['folder_id'],
            });

            if (result['state'] === 'confirmed') {
                onSaved();
            } else {
                setUncertain(true);
                setError('上传结果未确认，请先核对目标目录。若仍需上传，请重新选择文件。');
            }
        } catch (cause) {
            setError(String(cause));
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return (
        <Modal
            open
            title="上传证书模板"
            width={720}
            okText="保存资料"
            cancelText="取消"
            onCancel={() => {
                if (!pending.current) close();
            }}
            onOk={() => void saveTemplate()}
            okButtonProps={{ 'aria-label': '保存资料', disabled: isSaveDisabled }}
        >
            <div className="certificate-template-form">
                <div className="certificate-template-folder">
                    <label>
                        母菜单
                        <select
                            value={root?.['folder_id'] ?? ''}
                            disabled={isSaving || !choices.length}
                            onChange={(event) => {
                                setRootId(event.target.value);
                                setTrail([]);
                            }}
                        >
                            {!choices.length && (
                                <option value="">{roots?.page ? '暂无协会资料目录' : '读取目录中'}</option>
                            )}
                            {choices.map((item) => (
                                <option key={item['folder_id']} value={item['folder_id']}>
                                    {item['name']}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        保存位置
                        <select
                            value={folder?.['folder_id'] ?? ''}
                            disabled={isSaving || !folder}
                            onChange={(event) => {
                                const index = path.findIndex((item) => item['folder_id'] === event.target.value);
                                const child = children?.page?.items.find(
                                    (item) => item['folder_id'] === event.target.value,
                                );
                                if (index >= 0) setTrail(trail.slice(0, index));
                                else if (child) setTrail([...trail, child]);
                            }}
                        >
                            {!folder && <option value="">请选择母菜单</option>}
                            {path.map((item, index) => (
                                <option key={item['folder_id']} value={item['folder_id']}>
                                    {path
                                        .slice(0, index + 1)
                                        .map((node) => node['name'])
                                        .join(' / ')}
                                </option>
                            ))}
                            {children?.page?.items.map((item) => (
                                <option key={item['folder_id']} value={item['folder_id']}>
                                    {[...path, item].map((node) => node['name']).join(' / ')}
                                </option>
                            ))}
                        </select>
                    </label>
                    {directoryError && (
                        <div role="alert">
                            目录读取失败{' '}
                            <Button
                                size="small"
                                disabled={isSaving}
                                onClick={() => {
                                    setTrail([]);
                                    setRevision((value) => value + 1);
                                }}
                            >
                                重试目录
                            </Button>
                        </div>
                    )}
                </div>
                <label>
                    名称
                    <Input
                        maxLength={255}
                        value={title}
                        disabled={isSaving}
                        placeholder="选择文件后自动填写，可重命名"
                        onChange={(event) => setTitle(event.target.value)}
                    />
                </label>
                <label>
                    本机文件
                    <input
                        type="file"
                        accept=".pdf,application/pdf"
                        disabled={isSaving}
                        onChange={(event) => {
                            const selected = event.target.files?.[0];
                            setError('');
                            setFile(undefined);
                            setUncertain(false);
                            if (!selected) return;
                            if (
                                !selected.name.toLowerCase().endsWith('.pdf') ||
                                !selected.size ||
                                selected.size > MAX_UPLOAD_BYTES
                            ) {
                                setError('请选择非空 PDF 文件，大小不超过 10 MiB。');
                                event.target.value = '';
                                return;
                            }
                            setFile(selected);
                            if (!title.trim()) setTitle(selected.name);
                        }}
                    />
                </label>
                <p>仅支持 PDF，单份最多 10 MiB。设为现用模板和正式签发待接入。</p>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <label>
                        认定等级
                        <Select
                            aria-label="认定等级"
                            style={{ width: 140 }}
                            placeholder="请选择等级"
                            options={LEVELS.map((value) => ({ value, label: value }))}
                            value={rank}
                            onChange={setRank}
                        />
                    </label>
                    <label>
                        适用年度
                        <Input
                            aria-label="适用年度"
                            maxLength={4}
                            style={{ width: 100 }}
                            value={year}
                            onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))}
                        />
                    </label>
                    <label>
                        版本号
                        <Input
                            aria-label="版本号"
                            prefix="V"
                            maxLength={4}
                            style={{ width: 90 }}
                            value={edition}
                            onChange={(e) => setEdition(e.target.value.replace(/\D/g, ''))}
                        />
                    </label>
                </div>
                <label htmlFor="certificate-template-description">
                    资料说明（选填）
                    <Input.TextArea
                        id="certificate-template-description"
                        rows={3}
                        value={description}
                        disabled={isSaving}
                        onChange={(event) => setDescription(event.target.value)}
                    />
                </label>
                {isSaving && <p role="status">正在保存资料…</p>}
                {error && <p role="alert">{error}</p>}
            </div>
        </Modal>
    );
}
