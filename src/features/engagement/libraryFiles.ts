// 统一资料上传、替换、写后详情核对及固定版本的预览和下载。
import { downloadAttachment, readFileContent } from '../../shared/http/fileContent';
import { requestResource } from './transport';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const filePath = 'library/files';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface Reference {
    kind: string;
    target_id: string;
}

interface CourseUsage {
    course_id: string;
    course_name: string;
    source: 'draft' | 'published';
    course_version_id: string | null;
    course_version_number: number | null;
    chapter_id: string | null;
    chapter_name: string | null;
    content_version: number;
}

export interface LibraryFile {
    course_usages?: CourseUsage[] | null;
    file_id: string;
    folder_id: string | null;
    title: string;
    description: string | null;
    category: string | null;
    filename: string;
    purpose: string;
    version: number;
    content_version: number;
    references: Reference[];
    media_type: string;
    size_bytes: number;
    reference_count?: number | null;
    updated_at?: string | null;
}

type UploadTarget =
    { original: LibraryFile } | { purpose: string; title: string; description: string; folder_id: string | null };

// 明确拒绝允许用户修正，替换冲突和未知结果须先读取原文件。
type UploadResult =
    { state: 'confirmed'; file: LibraryFile } | { state: 'conflict'; message: string } | { state: 'unknown' };

function isVersion(value: number) {
    return Number.isSafeInteger(value) && value > 0;
}

function isDetail(file: LibraryFile) {
    return (
        typeof file?.['file_id'] === 'string' &&
        uuid.test(file['file_id']) &&
        (file['folder_id'] === null || (typeof file['folder_id'] === 'string' && uuid.test(file['folder_id']))) &&
        isVersion(file['version']) &&
        isVersion(file['content_version']) &&
        typeof file['title'] === 'string' &&
        !!file['title'].trim() &&
        typeof file['filename'] === 'string' &&
        !!file['filename'].trim() &&
        typeof file['media_type'] === 'string' &&
        Number.isSafeInteger(file['size_bytes']) &&
        file['size_bytes'] > 0 &&
        Array.isArray(file['references'])
    );
}

// @param upload 选取的本机文件，单件限制以字节为单位。
// @param target 新建表单或替换前的文件详情，替换时不提交未保存的元数据。
// @returns 仅凭可信的 201 回执确认本次写入，网络异常和残缺回执不重放。
// @throws 本地校验失败或服务端明确拒绝时保留原表单供修改。
export async function uploadLibraryFile(upload: File, target: UploadTarget): Promise<UploadResult> {
    if (!upload.size) throw new Error('文件为空，请重新选择。');
    if (upload.size > MAX_UPLOAD_BYTES) throw new Error('文件超过 10 MiB');
    const filename = upload.name.trim();

    // 与服务端按 Unicode 码点计数，拒绝控制字符和不可见格式字符。
    if (!filename || filename === '.' || filename === '..' || [...filename].length > 255 || /\p{C}/u.test(filename)) {
        throw new Error('文件名无效，请重新选择。');
    }

    const original = 'original' in target ? target['original'] : undefined;
    const metadata = 'original' in target ? target['original'] : target;
    const body = new FormData();

    body.set('file', upload);
    body.set('purpose', metadata['purpose']);
    if (original) {
        body.set('replace_file_id', original['file_id']);
        body.set('expected_version', String(original['version']));
    } else {
        body.set('title', metadata['title']);
        if (metadata['description']) body.set('description', metadata['description']);
        if (metadata['folder_id']) body.set('folder_id', metadata['folder_id']);
    }

    try {
        const response = await requestResource(filePath, { method: 'POST', body });
        const file: LibraryFile = await response.json();

        if (
            response.status === 201 &&
            isDetail(file) &&
            file['purpose'] === metadata['purpose'] &&
            file['folder_id'] === metadata['folder_id'] &&
            file['title'] === metadata['title'] &&
            file['filename'] === filename &&
            file['size_bytes'] === upload.size &&
            (!original || file['file_id'] === original['file_id']) &&
            file['version'] === (original?.['version'] ?? 0) + 1 &&
            file['content_version'] === (original?.['content_version'] ?? 0) + 1
        ) {
            return { state: 'confirmed', file };
        }
    } catch (error) {
        if (error instanceof Error && 'status' in error) {
            const status = error['status'];

            if (original && status === 409) return { state: 'conflict', message: error.message };
            if (typeof status === 'number' && [401, 403, 404, 409, 413, 415, 422].includes(status)) throw error;
        }
    }

    return { state: 'unknown' };
}

// @param known 已确认的详情或写入回执。两个版本都不能因延迟回读而倒退。
// @param signal 详情不再使用时取消回读。
// @returns 最新文件详情，正文版本不变时文件名和字节数也必须保持一致。
export async function refreshLibraryFile(known: LibraryFile, signal?: AbortSignal) {
    const response = await requestResource(filePath + '/' + encodeURIComponent(known['file_id']), { signal });
    const current: LibraryFile = await response.json();

    if (
        response.status !== 200 ||
        !isDetail(current) ||
        current['file_id'] !== known['file_id'] ||
        current['purpose'] !== known['purpose'] ||
        current['version'] < known['version'] ||
        current['content_version'] < known['content_version'] ||
        (current['content_version'] === known['content_version'] &&
            (current['filename'] !== known['filename'] || current['size_bytes'] !== known['size_bytes'])) ||
        (current['course_usages'] !== null && !Array.isArray(current['course_usages']))
    ) {
        throw new Error('资料详情与已确认版本不符，请重新读取。');
    }

    return current;
}

type FileVersion = Pick<LibraryFile, 'file_id' | 'filename' | 'content_version'> & { size_bytes?: number };

function requestFile(file: FileVersion, disposition: 'download' | 'preview', signal?: AbortSignal) {
    if (!isVersion(file['content_version'])) throw new Error('资料版本无效，请重新读取。');
    const params = new URLSearchParams({ disposition, content_version: String(file['content_version']) });
    const path = filePath + '/' + encodeURIComponent(file['file_id']) + '/content?' + params;

    return requestResource(path, { signal });
}

// @param file 当前详情中允许预览的图片。
// @param signal 离开当前文件或正文版本时取消读取。
// @returns 已核对版本和响应类型的图片正文，由预览组件管理对象地址。
export async function readLibraryImage(file: LibraryFile, signal?: AbortSignal) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file['media_type'])) {
        throw new Error('此文件无法预览，请下载查看。');
    }
    return readFileContent(() => requestFile(file, 'preview', signal), file, file['media_type']);
}

// @param file 选择时的文件名和正文版本。路线归档没有该版本的字节数。
// @throws 固定版本不可用或附件与所选资料不符时，在生成下载链接前中止。
export async function downloadLibraryFile(file: FileVersion) {
    await downloadAttachment(() => requestFile(file, 'download'), file);
}
