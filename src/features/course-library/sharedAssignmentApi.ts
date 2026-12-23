/**
 * @fileoverview 封装共享课程大作业及附件的 HTTP 接口。
 *
 * 对应后端 app/learning/assignments.py，统一使用同源会话：列表为 GET
 * /api/auth/learning/courses/{courseId}/assignments，新增为 POST 同一路径，
 * 更新为 PUT /api/auth/learning/courses/{courseId}/assignments/{assignmentId}，写请求体为 multipart 表单。
 */

import { sameFetch } from '../../shared/http/client';
import { downloadAttachment } from '../../shared/http/fileContent';

/** 大作业附件元数据；download_url 由服务端返回，渲染前仍需校验是否同源。 */
export type AssignmentFile = { file_id: string; original_name: string; size_bytes: number; download_url: string };

/** 一条课程大作业；revision 用于更新时做并发校验。 */
export type Assignment = {
    assignment_id: string;
    course_id: string;
    name: string;
    description: string | null;
    revision: string;
    requirement_pdf: AssignmentFile | null;
    attachments: AssignmentFile[];
};

/** 作业列表及当前账号的写权限，写权限以服务端返回的 can_write 为准。 */
export type AssignmentList = { items: Assignment[]; can_write: boolean; submission_open_ids?: string[] | null };

/** 保存作业的表单内容；requirement 留空表示沿用已存的要求 PDF，removedIds 只在更新时使用。 */
type SaveInput = { name: string; description: string; requirement?: File; attachments: File[]; removedIds: string[] };

/** 上传限制：单文件 10 MiB，配套资料最多 5 份，选择文件与保存前的提示共用这一组值。 */
export const assignmentFileLimits = { bytes: 10 * 1024 * 1024, attachments: 5 } as const;

/**
 * 构造指定课程的共享大作业请求路径。
 * @param courseId 需要编码的共享课程 ID。
 * @returns 大作业集合接口路径。
 */
function assignmentPath(courseId: string) {
    return '/api/auth/learning/courses/' + encodeURIComponent(courseId) + '/assignments';
}

// @param path 已核对来源的作业附件下载路径。
// @param file 列表中的文件原名与确切字节数。
// @returns 读取完整文件并触发浏览器下载。
export async function downloadAssignmentFile(path: string, file: AssignmentFile) {
    const request = async () => {
        const response = await sameFetch(path);

        if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error('下载失败（HTTP ' + response.status + '）');
        }

        return response;
    };

    await downloadAttachment(request, { filename: file['original_name'], size_bytes: file['size_bytes'] });
}

/**
 * 带 HTTP 状态的请求错误，供界面区分可重试与必须刷新列表的场景。
 *
 * status 为 0 表示请求未收到响应，此时保存结果未知。
 */
export class AssignmentRequestError extends Error {
    readonly status: number;

    /**
     * 创建包含可展示文案及 HTTP 状态的请求错误。
     * @param message 给管理员看的提示。
     * @param status HTTP 状态码，0 表示未收到响应。
     */
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

/**
 * 解析错误响应并选取读取或写入场景对应的提示。
 *
 * 仅 400、413、415、422、503 会优先展示服务端 detail，其余状态使用固定文案，避免把内部错误直接透给管理员。
 *
 * @param response 失败的 HTTP 响应。
 * @param action 触发错误的操作。
 * @throws 含 HTTP 状态及界面提示的 AssignmentRequestError。
 */
async function fail(response: Response, action: 'read' | 'write') {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    const details = typeof body?.detail === 'string' ? body.detail.trim() : '';
    const messages: Record<number, string> = {
        401: '登录已失效，请重新登录。',
        403: action === 'read' ? '当前账号无权查看课程大作业。' : '当前账号无权编辑课程大作业。',
        404: '课程大作业或接口暂不可用，请刷新后重试。',
        409: '作业已被更新，请关闭窗口并刷新列表后重新编辑。',
        413: '上传文件过大，请调整后重试。',
        415: '文件格式不受支持，请更换后重试。',
        422: '请检查作业内容和上传文件。',
        503: '作业服务暂不可用，请稍后重试。',
    };
    const fallback = action === 'read' ? '课程大作业加载失败，请重试。' : '保存失败，请检查后重试。';
    throw new AssignmentRequestError(
        details && [400, 413, 415, 422, 503].includes(response.status)
            ? details
            : messages[response.status] || fallback,
        response.status,
    );
}

// 读取指定课程的作业列表、附件元数据及当前账号的写权限。
// @param courseId 共享课程 ID，列表中每项作业必须属于该课程。
// @param signal 页面切换或刷新时取消请求的信号。
// @returns 作业列表、附件元数据及写权限。
// @throws 请求失败、响应列表结构不合法或作业归属不符时抛出错误。
export async function readAssignments(courseId: string, signal: AbortSignal): Promise<AssignmentList> {
    // 每次进入课程都重新读取，避免使用已失效的写权限与附件版本号。
    const response = await sameFetch(assignmentPath(courseId), { signal });

    if (!response.ok) await fail(response, 'read');
    const data = (await response.json().catch(() => null)) as AssignmentList | null;

    if (
        !data ||
        !Array.isArray(data['items']) ||
        typeof data['can_write'] !== 'boolean' ||
        data['items'].some((item) => item?.['course_id'] !== courseId)
    ) {
        throw new Error('课程大作业响应格式错误。');
    }

    return data;
}

function isFileRef(file: AssignmentFile, itemPath: string) {
    const id = file?.['file_id'];

    if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return false;
    if (!Number.isSafeInteger(file['size_bytes']) || file['size_bytes'] <= 0) return false;
    if (typeof file['original_name'] !== 'string' || !file['original_name'].trim()) return false;

    return file['download_url'] === itemPath + '/files/' + id + '/download';
}

function matchesUpload(ref: AssignmentFile, file: File) {
    return ref['original_name'] === file.name.trim() && ref['size_bytes'] === file.size;
}

function matchesOriginal(ref: AssignmentFile, original: AssignmentFile) {
    return (
        ref['file_id'] === original['file_id'] &&
        ref['original_name'] === original['original_name'] &&
        ref['size_bytes'] === original['size_bytes']
    );
}

function matchesFiles(saved: Assignment, input: SaveInput, current?: Assignment) {
    const pdf = saved['requirement_pdf'];
    const attachments = saved['attachments'];
    const previous = current?.['requirement_pdf'] ?? null;
    const originals = current?.['attachments'] ?? [];
    const itemPath = assignmentPath(saved['course_id']) + '/' + encodeURIComponent(saved['assignment_id']);

    if (!Array.isArray(attachments) || attachments.length > assignmentFileLimits.attachments) return false;
    const refs = pdf === null ? attachments : [pdf, ...attachments];

    if (!refs.every((file) => isFileRef(file, itemPath))) return false;
    if (new Set(refs.map((file) => file['file_id'])).size !== refs.length) return false;
    const existingIds = new Set(originals.map((file) => file['file_id']));

    if (previous) existingIds.add(previous['file_id']);
    if (input['requirement']) {
        if (!pdf || existingIds.has(pdf['file_id']) || !matchesUpload(pdf, input['requirement'])) return false;
    } else if (previous ? !pdf || !matchesOriginal(pdf, previous) : pdf !== null) {
        // 仅有旧 OSS 键的要求在列表和回执中均为 null。
        return false;
    }

    // 同一事务的附件按文件 ID 排序，逐件消耗匹配项，允许多份同名同大小的文件。
    const remaining = [...attachments];

    for (const original of originals) {
        if (input['removedIds'].includes(original['file_id'])) continue;
        const index = remaining.findIndex((file) => matchesOriginal(file, original));

        if (index < 0) return false;
        remaining.splice(index, 1);
    }

    if (remaining.length !== input['attachments'].length) return false;
    for (const upload of input['attachments']) {
        const index = remaining.findIndex((file) => matchesUpload(file, upload));

        if (index < 0 || existingIds.has(remaining[index]['file_id'])) return false;
        remaining.splice(index, 1);
    }

    return true;
}

function matchesSave(saved: Assignment | null, courseId: string, input: SaveInput, current?: Assignment) {
    return (
        saved?.['course_id'] === courseId &&
        typeof saved['assignment_id'] === 'string' &&
        !!saved['assignment_id'].trim() &&
        (!current || saved['assignment_id'] === current['assignment_id']) &&
        typeof saved['revision'] === 'string' &&
        !!saved['revision'].trim() &&
        saved['revision'] !== current?.['revision'] &&
        saved['name'] === input['name'] &&
        // multipart 将文本域的换行统一为 CRLF，保留空行数和段内空格。
        saved['description'] === (input['description'].replace(/\r\n?|\n/g, '\r\n') || null) &&
        matchesFiles(saved, input, current)
    );
}

function unconfirmedSave() {
    return new AssignmentRequestError('无法确认作业是否已保存，请关闭窗口并刷新列表核对。', 0);
}

// @param courseId 当前共享课程 ID。
// @param input 已去除首尾空白的表单文字、新文件和待移除的附件 ID。
// @param current 编辑时的原作业及并发版本，创建时省略。
// @returns 写入状态、作业版本及文件清单均与提交一致时完成。
// @throws 结果未知时用状态 0 锁定提交，关闭后回读核对。
export async function saveAssignment(courseId: string, input: SaveInput, current?: Assignment): Promise<void> {
    const body = new FormData();

    body.set('name', input['name']);
    body.set('description', input['description']);
    if (input['requirement']) body.set('requirement_pdf', input['requirement']);
    for (const file of input['attachments']) body.append('attachments', file);
    if (current) {
        body.set('revision', current['revision']);
        for (const id of input['removedIds']) body.append('remove_attachment_ids', id);
    }

    const path = assignmentPath(courseId) + (current ? '/' + encodeURIComponent(current['assignment_id']) : '');
    const response = await sameFetch(path, { method: current ? 'PUT' : 'POST', body }).catch(() => {
        throw unconfirmedSave();
    });

    if ([400, 401, 403, 404, 409, 413, 415, 422].includes(response.status)) await fail(response, 'write');
    const mediaType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();

    if (response.status !== (current ? 200 : 201) || mediaType !== 'application/json') {
        await response.body?.cancel().catch(() => undefined);
        throw unconfirmedSave();
    }

    const saved: Assignment | null = await response.json().catch(() => null);

    if (!matchesSave(saved, courseId, input, current)) throw unconfirmedSave();
}

/** 核对当前课程、作业版本与回执，避免错课或网络中断后显示已开放。 */
export async function openSubmissions(courseId: string, item: Assignment): Promise<void> {
    if (item.course_id !== courseId || !item.requirement_pdf) throw new Error('请重新读取作业和要求文件');
    const url = assignmentPath(courseId) + '/' + encodeURIComponent(item.assignment_id) + '/open-submissions';
    const response = await sameFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: item.revision }),
    });
    if (!response.ok) await fail(response, 'write');
    const result = await response.json();
    if (result?.course_id !== courseId || result?.assignment_id !== item.assignment_id || result?.active !== true) {
        throw new Error('开放回执不符');
    }
    const current = await readAssignments(courseId, new AbortController().signal);
    if (!current.submission_open_ids?.includes(item.assignment_id)) throw new Error('尚未确认开放结果');
}
