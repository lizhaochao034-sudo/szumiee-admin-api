// 从资料库为章节选取固定内容版本。

import { Button, Checkbox, Input, Modal, Space } from 'antd';
import { useState } from 'react';
import { useListing } from '../engagement/transport';
import type { ChapterLibraryMaterial } from '../learning-data/types';

type FileOption = { file_id: string; title: string; filename: string; content_version: number };

// @param props 已选资料、容量与弹窗操作。
// @returns 搜索及跨页多选弹窗。
export default function ChapterLibraryPicker({
    materials,
    remaining,
    onConfirm,
    onClose,
}: {
    materials: ChapterLibraryMaterial[];
    remaining: number;
    onConfirm: (files: ChapterLibraryMaterial[]) => void;
    onClose: () => void;
}) {
    const [keyword, setKeyword] = useState('');
    const [query, setQuery] = useState('');
    const [offsets, setOffsets] = useState([0]);
    const [revision, setRevision] = useState(0);
    const [selected, setSelected] = useState<ChapterLibraryMaterial[]>([]);
    const params = new URLSearchParams({ purpose: 'general', limit: '10', offset: String(offsets.at(-1)) });

    if (query) params.set('q', query);
    const result = useListing<FileOption>('library/files?' + params.toString(), revision);
    const nextOffset = result?.['page']?.['next_offset'];

    function search() {
        setQuery(keyword.trim());
        setOffsets([0]);
        setRevision((value) => value + 1);
    }

    function toggle(file: FileOption, checked: boolean) {
        const id = file['file_id'];

        setSelected((current) => {
            if (!checked) return current.filter((item) => item['library_file_id'] !== id);
            if (current.length >= remaining || current.some((item) => item['library_file_id'] === id)) return current;
            return [
                ...current,
                {
                    library_file_id: id,
                    library_content_version: file['content_version'],
                    name: file['filename'],
                },
            ];
        });
    }

    return (
        <Modal
            open
            title="从资料库选取"
            okText="关联所选资料"
            cancelText="取消"
            okButtonProps={{
                className: 'admin-primary-gradient',
                disabled: !selected.length || selected.length > remaining,
            }}
            onOk={() => onConfirm(selected)}
            onCancel={onClose}
        >
            <p>选择后关联到本章，保存草稿后生效。</p>
            <label>
                搜索资料
                <Input
                    maxLength={120}
                    value={keyword}
                    onPressEnter={search}
                    onChange={(event) => setKeyword(event.target.value)}
                />
            </label>
            <Button onClick={search}>搜索资料</Button>
            {!result && <p role="status">正在读取资料…</p>}
            {result?.['error'] && <p role="alert">{result['error']}</p>}
            {result?.['page']?.['items'].length === 0 && <p>没有符合条件的资料。</p>}
            <ul>
                {result?.['page']?.['items'].map((file) => {
                    const bound = materials.find((item) => item['library_file_id'] === file['file_id']);
                    const chosen = selected.find((item) => item['library_file_id'] === file['file_id']);
                    const version = (bound ?? chosen)?.['library_content_version'] ?? file['content_version'];

                    return (
                        <li key={file['file_id']}>
                            <Checkbox
                                checked={!!bound || !!chosen}
                                disabled={!!bound || (!chosen && selected.length >= remaining)}
                                onChange={(event) => toggle(file, event.target.checked)}
                            >
                                {file['title']} · {file['filename']} · 内容 v{version}
                                {bound ? ' · 已关联' : ''}
                            </Checkbox>
                        </li>
                    );
                })}
            </ul>
            <Space wrap>
                <span role="status">已选 {selected.length} 项</span>
                {(offsets.length > 1 || nextOffset != null) && (
                    <>
                        <Button disabled={offsets.length < 2} onClick={() => setOffsets((value) => value.slice(0, -1))}>
                            上一页资料
                        </Button>
                        <Button
                            disabled={nextOffset == null}
                            onClick={() => nextOffset != null && setOffsets((value) => [...value, nextOffset])}
                        >
                            下一页资料
                        </Button>
                    </>
                )}
            </Space>
        </Modal>
    );
}
