// 资料目录定位、标识与路径显示。
import { type LibraryFile } from '../libraryFiles';
import { readData } from '../transport';

export const PAGE_SIZE = 20;

export interface Folder {
    folder_id: string;
    parent_id: string | null;
    name: string;
    version: number;
    kind: string;
    child_folder_count?: number | null;
    file_count?: number | null;
    subtree_file_count?: number | null;
}

export type ListedFile = LibraryFile & { updated_at: string };

export const identifyFolder = (item: Folder) => item['folder_id'];

export const identifyFile = (item: ListedFile) => item['file_id'];

export function folderCounts(folder?: Folder) {
    return (folder?.['child_folder_count'] ?? '—') + ' 个文件夹 · ' + (folder?.['file_count'] ?? '—') + ' 份文件';
}

export function readFolderPath(folderId: string | null, signal: AbortSignal): Promise<Folder[]> {
    if (!folderId) return Promise.resolve([]);
    signal.throwIfAborted();
    return readData<Folder[]>('library/folders/' + folderId + '/path', 'GET', undefined, signal);
}

export function formatLocation(path: Folder[]) {
    return path.map((item) => item['name']).join(' / ') || '资料云盘';
}
