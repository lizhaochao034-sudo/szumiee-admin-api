// 将已上传资料的固定内容版本追加到课程草稿。
import type { SharedCourseDetail } from '../learning-data/sharedCourseRepository';
import type { LibraryFile } from './libraryFiles';
import { requestResource } from './transport';

export interface CourseChoice {
    course_id: string;
    name: string;
}

// 详情和追加都返回同一课程草稿。跨课程或缺失修订号的响应不能作为写入依据。
async function readDraft(response: Response, courseId: string) {
    const draft: SharedCourseDetail = await response.json();
    const revision = draft?.['draft_revision'];

    if (
        response.status !== 200 ||
        draft?.['course_id'] !== courseId ||
        typeof revision !== 'string' ||
        !/^[a-f0-9]{64}$/.test(revision) ||
        !Array.isArray(draft['materials'])
    ) {
        throw new Error('课程草稿信息不完整，请重新读取。');
    }

    return { revision, materials: draft['materials'] };
}

// 同一文件的其他版本、同名附件和旧外链都不能确认此次绑定。
function hasAttachment(materials: SharedCourseDetail['materials'], file: LibraryFile) {
    return materials.some(
        (item) =>
            item['library_file_id'] === file['file_id'] && item['library_content_version'] === file['content_version'],
    );
}

// @param file 已上传的资料及所返回的内容版本。
// @param course 操作员选择的课程。
// @returns 已在目标草稿确认固定版本，写入结果不明时只回读一次。
// @throws 明确拒绝或未能确认时由原提示区保留已上传的资料。
export async function bindUploadedFile(file: LibraryFile, course: CourseChoice) {
    const courseId = course['course_id'];
    const path = 'learning/courses/' + encodeURIComponent(courseId);
    const current = await readDraft(await requestResource(path), courseId);

    if (hasAttachment(current['materials'], file)) return;

    try {
        const response = await requestResource(path + '/draft/materials', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                expected_revision: current['revision'],
                name: Array.from(file['title']).slice(0, 120).join('').trim(),
                library_file_id: file['file_id'],
                library_content_version: file['content_version'],
            }),
        });
        const saved = await readDraft(response, courseId);

        if (hasAttachment(saved['materials'], file)) return;
    } catch (error) {
        // 明确拒绝交由操作员处理，重试时重新获取修订号。
        const status = error instanceof Error && 'status' in error ? error['status'] : undefined;

        if (typeof status === 'number' && [401, 403, 404, 409, 422].includes(status)) throw error;
    }

    const latest = await readDraft(await requestResource(path), courseId);
    if (!hasAttachment(latest['materials'], file)) {
        throw new Error('当前草稿未查到本次上传的内容版本，请核对后再重试绑定。');
    }
}
