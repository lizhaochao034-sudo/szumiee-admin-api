// 展示归档路线保留的发布快照及其固定文件版本。
import { Button, Modal } from 'antd';
import { useState } from 'react';
import { Pagination } from '../../shared/Pagination';
import { downloadLibraryFile } from './libraryFiles';
import { useListing, type Page } from './transport';

const PAGE_SIZE = 20;

interface ArchivedMaterial {
    route_id: string;
    route_name: string;
    file_id: string;
    title: string;
    filename: string;
    content_version: number;
}

// @param props 关闭弹窗的回调。
// @returns 可分页核对和下载固定文件版本的只读弹窗。
export function RouteArchiveDialog({ onClose }: { onClose: () => void }) {
    const [page, setPage] = useState(1);
    const [revision, setRevision] = useState(0);
    const [downloading, setDownloading] = useState(false);
    const [downloadError, setDownloadError] = useState('');
    const query = new URLSearchParams({ offset: String((page - 1) * PAGE_SIZE), limit: String(PAGE_SIZE) });
    const result = useListing<ArchivedMaterial>('library/route-archives?' + query, revision);
    const data = result?.['page'] as (Page<ArchivedMaterial> & { partial: boolean }) | undefined;

    async function download(item: ArchivedMaterial) {
        setDownloading(true);
        setDownloadError('');
        try {
            await downloadLibraryFile(item);
        } catch (error) {
            setDownloadError(String(error));
        } finally {
            setDownloading(false);
        }
    }

    return (
        <Modal
            open
            title="路线归档资料"
            width={960}
            onCancel={onClose}
            footer={<Button onClick={onClose}>关闭</Button>}
        >
            <p>资料来自归档路线保留的最近一次发布快照。</p>
            {!result && <p role="status">正在读取路线归档资料…</p>}
            {result?.['error'] && (
                <div role="alert">
                    路线归档资料读取失败。{result['error']}{' '}
                    <Button autoInsertSpace={false} onClick={() => setRevision((value) => value + 1)}>
                        重试
                    </Button>
                </div>
            )}
            {downloadError && <p role="alert">文件下载失败。{downloadError}</p>}
            {data?.['partial'] && <p role="status">部分归档路线的发布快照或版本记录无法核验。</p>}
            {data &&
                (data['items'].length ? (
                    <div className="library-table library-archive-table">
                        <table>
                            <thead>
                                <tr>
                                    <th scope="col">原学习路线</th>
                                    <th scope="col">资料名称</th>
                                    <th scope="col">内容版本</th>
                                    <th scope="col">操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data['items'].map((item) => (
                                    <tr
                                        key={JSON.stringify([
                                            item['route_id'],
                                            item['file_id'],
                                            item['content_version'],
                                        ])}
                                    >
                                        <td>
                                            <strong>{item['route_name']}</strong>
                                            <div>{item['route_id']}</div>
                                        </td>
                                        <td>{item['title']}</td>
                                        <td>v{item['content_version']}</td>
                                        <td>
                                            <Button
                                                type="link"
                                                disabled={downloading}
                                                onClick={() => void download(item)}
                                            >
                                                下载此版本
                                            </Button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <p>{data['partial'] ? '当前没有可核验的资料。' : '当前页暂无路线归档资料。'}</p>
                ))}
            <Pagination
                page={page}
                hasNext={data?.['next_offset'] != null}
                onChange={setPage}
                label="路线归档资料分页"
            />
        </Modal>
    );
}
