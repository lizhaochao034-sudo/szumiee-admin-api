// 访问正式课程草稿和不可变版本。

import type { SharedCourseDetail } from './sharedCourseRepository';
import { readProgress } from '../learning-progress/progressApi';
import { sameFetch } from '../../shared/http/client';

export type Version = { version_id: string; name: string; version_number: number; draft_revision: string };

// @param courseId 课程业务标识。
// @param signal 课程切换取消请求。
// @returns 当前课程全部已发布版本，保留服务端次序。
export async function listCourseVersions(courseId: string, signal: AbortSignal): Promise<Version[]> {
    const path = '/api/auth/learning/courses/' + encodeURIComponent(courseId) + '/versions';
    const versions: Version[] = [];
    let offset = 0;
    for (;;) {
        const response = await readProgress(path + '?offset=' + offset + '&limit=100', signal);
        if (!response.ok) throw new Error('版本目录读取失败（HTTP ' + response.status + '）');
        const page = await response.json();
        versions.push(...page.items);
        if (page.next_offset === null) return versions;
        if (!Number.isSafeInteger(page.next_offset) || page.next_offset <= offset) throw new Error('版本分页异常');
        offset = page.next_offset;
    }
}

export async function readCourseVersion(courseId: string, versionId: string, signal: AbortSignal) {
    const path = '/api/auth/learning/courses/' + encodeURIComponent(courseId) + '/versions/';
    const response = await readProgress(path + encodeURIComponent(versionId), signal);
    if (!response.ok) throw new Error('读取课程版本失败（HTTP ' + response.status + '）');
    const version = (await response.json()) as Version & { snapshot: SharedCourseDetail };
    if (version.version_id !== versionId || version.snapshot?.course_id !== courseId) {
        throw new Error('未读取到指定课程版本');
    }
    return version.snapshot;
}

async function writeCourseVersion<T>(id: string, action: 'draft' | 'versions', body: object): Promise<T> {
    const path = '/api/auth/learning/courses/' + encodeURIComponent(id) + '/' + action;
    const response = await sameFetch(path, {
        method: action === 'draft' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);

    if (!response.ok || !result) {
        throw new Error(
            typeof result?.detail === 'string' ? result.detail : '课程操作失败（HTTP ' + response.status + '）',
        );
    }
    return result as T;
}

// @param id 课程 ID，revision 是详情或上次保存返回的修订号，content 为课程正文。
// @returns 完整草稿及下一次提交使用的修订号。
export async function saveCourseDraft(
    id: string,
    revision: string,
    content: object,
): Promise<SharedCourseDetail & { draft_revision: string }> {
    const saved = await writeCourseVersion<SharedCourseDetail>(id, 'draft', {
        ...content,
        expected_revision: revision,
    });

    if (saved['course_id'] !== id || !saved['draft_revision']) throw new Error('未能确认课程草稿保存结果。');
    return { ...saved, draft_revision: saved['draft_revision'] };
}

// @param id 课程 ID，revision 为已保存的草稿修订号，notes 为选填版本说明。
// @returns 发布后的版本摘要。
export async function publishDraftVersion(id: string, revision: string, notes: string | null): Promise<Version> {
    const version = await writeCourseVersion<Version>(id, 'versions', {
        expected_revision: revision,
        release_notes: notes,
    });

    if (typeof version.version_id !== 'string' || !version.version_id.trim()) {
        throw new Error('未能确认发布的课程版本。');
    }
    return version;
}
