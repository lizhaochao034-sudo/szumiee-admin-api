// 展示章节参考链接并编辑当前草稿中的链接列表。

import { Alert, Button, Input, Modal, Space } from 'antd';
import { useId, useState } from 'react';
import type { ChapterLibraryMaterial, ChapterReference } from '../learning-data/types';
import { normalizeResourceUrl } from '../learning-data/localLearningResources';

import ChapterLibraryPicker from './ChapterLibraryPicker';

type Edit = ChapterReference & { index?: number };

// @param props 章节链接及可选草稿写回函数。
// @returns 本章参考资料列表及草稿编辑操作。
export default function ChapterReferenceLinks({
    links = [],
    materials = [],
    onChange,
    onChangeMaterials,
}: {
    links?: ChapterReference[];
    materials?: ChapterLibraryMaterial[];
    onChangeMaterials?: (materials: ChapterLibraryMaterial[]) => void;
    onChange?: (links: ChapterReference[]) => void;
}) {
    const titleId = useId();
    const [edit, setEdit] = useState<Edit>();
    const [remove, setRemove] = useState<number>();
    const [error, setError] = useState('');
    const [picking, setPicking] = useState(false);
    const [removeFile, setRemoveFile] = useState<ChapterLibraryMaterial>();
    const count = links.length + materials.length;
    const remaining = 100 - count;

    function openEdit(next: Edit) {
        setError('');
        setEdit(next);
    }

    function saveLink() {
        if (!edit || !onChange) return;
        const name = edit['name'].trim();
        const url = normalizeResourceUrl(edit['url'].trim());

        if (!name || [...name].length > 180) {
            setError('请输入 1–180 字的资料名称。');
            return;
        }

        if (!url || url.length > 2048) {
            setError('请输入完整的 HTTP 或 HTTPS 链接，地址不能含用户名和密码。');
            return;
        }

        if (links.some((link, index) => index !== edit['index'] && normalizeResourceUrl(link['url']) === url)) {
            setError('本章已添加此链接。');
            return;
        }

        const description = edit['description']?.trim();
        const link = { name, url, ...(description ? { description } : {}) };
        const next =
            edit['index'] === undefined
                ? [...links, link]
                : links.map((item, index) => (index === edit['index'] ? link : item));

        onChange(next);
        setEdit(undefined);
    }

    return (
        <section aria-labelledby={titleId}>
            <Space wrap>
                <strong id={titleId}>本章参考资料</strong>
                <span>共 {count} 项</span>
                {onChange && (
                    <Button disabled={remaining <= 0} onClick={() => openEdit({ name: '', url: '' })}>
                        添加参考链接
                    </Button>
                )}
                {onChangeMaterials && (
                    <Button disabled={remaining <= 0} onClick={() => setPicking(true)}>
                        从资料库选取
                    </Button>
                )}
            </Space>
            {links.length > 0 && (
                <ul>
                    {links.map((link, index) => {
                        const url = normalizeResourceUrl(link['url']);

                        return (
                            <li key={link['url']}>
                                <Space wrap>
                                    {url ? (
                                        <a href={url} target="_blank" rel="noopener noreferrer">
                                            {link['name']}
                                        </a>
                                    ) : (
                                        link['name']
                                    )}
                                    {onChange && (
                                        <Button
                                            type="link"
                                            aria-label={'修改 ' + link['name']}
                                            onClick={() => openEdit({ ...link, index })}
                                        >
                                            修改
                                        </Button>
                                    )}
                                    {onChange && (
                                        <Button
                                            data-admin-remove
                                            type="link"
                                            danger
                                            aria-label={'移除 ' + link['name']}
                                            onClick={() => setRemove(index)}
                                        >
                                            移除
                                        </Button>
                                    )}
                                </Space>
                                {link['description'] && <p>{link['description']}</p>}
                            </li>
                        );
                    })}
                </ul>
            )}
            {materials.length > 0 && (
                <ul>
                    {materials.map((item) => {
                        const id = item['library_file_id'];
                        const version = item['library_content_version'];
                        const href =
                            '/api/auth/library/files/' + encodeURIComponent(id) + '/content?content_version=' + version;

                        return (
                            <li key={id}>
                                <Space wrap>
                                    <a href={href} target="_blank" rel="noopener noreferrer">
                                        {item['name']}
                                    </a>
                                    <span>内容 v{version}</span>
                                    {onChangeMaterials && (
                                        <Button
                                            data-admin-remove
                                            type="link"
                                            danger
                                            aria-label={'移除资料 ' + item['name']}
                                            onClick={() => setRemoveFile(item)}
                                        >
                                            移除
                                        </Button>
                                    )}
                                </Space>
                            </li>
                        );
                    })}
                </ul>
            )}
            {count === 0 && <p>本章暂无参考资料。</p>}
            {picking && onChangeMaterials && (
                <ChapterLibraryPicker
                    materials={materials}
                    remaining={remaining}
                    onClose={() => setPicking(false)}
                    onConfirm={(files) => {
                        onChangeMaterials([...materials, ...files]);
                        setPicking(false);
                    }}
                />
            )}
            {removeFile && onChangeMaterials && (
                <Modal
                    open
                    title="移除本章参考资料"
                    okText="确认移除"
                    cancelText="取消"
                    okButtonProps={{ className: 'admin-remove-solid', danger: true }}
                    onCancel={() => setRemoveFile(undefined)}
                    onOk={() => {
                        const id = removeFile['library_file_id'];

                        onChangeMaterials(materials.filter((item) => item['library_file_id'] !== id));
                        setRemoveFile(undefined);
                    }}
                >
                    <p>将从当前章节草稿移除「{removeFile['name']}」。</p>
                </Modal>
            )}
            {edit && onChange && (
                <Modal
                    open
                    title={edit['index'] === undefined ? '添加参考链接' : '修改参考链接'}
                    okText="确认链接"
                    okButtonProps={{ className: 'admin-primary-gradient' }}
                    cancelText="取消"
                    onOk={saveLink}
                    onCancel={() => setEdit(undefined)}
                >
                    {error && <Alert type="error" title={error} />}
                    <label>
                        资料名称
                        <Input
                            maxLength={180}
                            value={edit['name']}
                            onChange={(event) => setEdit({ ...edit, name: event.target.value })}
                        />
                    </label>
                    <label>
                        链接地址
                        <Input
                            maxLength={2048}
                            value={edit['url']}
                            onChange={(event) => setEdit({ ...edit, url: event.target.value })}
                        />
                    </label>
                    <label>
                        资料简介（选填）
                        <Input.TextArea
                            rows={3}
                            maxLength={1000}
                            value={edit['description'] ?? ''}
                            onChange={(event) => setEdit({ ...edit, description: event.target.value })}
                        />
                    </label>
                </Modal>
            )}
            {remove !== undefined && onChange && (
                <Modal
                    open
                    title="移除本章参考资料"
                    okText="确认移除"
                    cancelText="取消"
                    okButtonProps={{ className: 'admin-remove-solid', danger: true }}
                    onCancel={() => setRemove(undefined)}
                    onOk={() => {
                        onChange(links.filter((_, index) => index !== remove));
                        setRemove(undefined);
                    }}
                >
                    <p>将从当前章节草稿移除「{links[remove]?.['name']}」。</p>
                </Modal>
            )}
        </section>
    );
}
