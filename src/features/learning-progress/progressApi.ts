import {
    courseLabels,
    type ChapterProgress,
    type CourseProgress,
    type EarnedBadge,
    type LearningEvent,
    type ProgressCount,
    type ProgressTask,
    type StudentDetail,
    type StudentRosterRow,
} from './model';
import { sameFetch } from '../../shared/http/client';

const studentsPath = '/api/auth/learning/progress/students';

function invalidResponse(): never {
    throw new Error('学习情况接口返回了无效的数据');
}

function record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalidResponse();
    return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
    return Array.isArray(value) ? value : invalidResponse();
}

function text(value: unknown): string {
    return typeof value === 'string' && value.trim() ? value : invalidResponse();
}

function optionalText(value: unknown): string | undefined {
    if (value == null || value === '') return undefined;
    return text(value);
}

function flag(value: unknown): boolean | undefined {
    if (value == null) return undefined;
    return typeof value === 'boolean' ? value : invalidResponse();
}

function integer(value: unknown): number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalidResponse();
}

function percent(value: unknown): number | null {
    if (value == null) return null;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
        ? value
        : invalidResponse();
}

function progressCount(value: unknown): ProgressCount {
    const entry = record(value);
    const done = integer(entry.done);
    const count = integer(entry.count);
    if (done > count) return invalidResponse();
    return { done, count };
}

function countPercent(value: ProgressCount) {
    return value.count ? Math.round((100 * value.done) / value.count) : null;
}

function studentRow(value: unknown): StudentRosterRow {
    const row = record(value);
    const { training } = row;
    if (training != null && training !== 'active' && training !== 'withdrawn') return invalidResponse();
    return {
        id: text(row.id),
        name: optionalText(row.name) ?? '未填写姓名',
        account: optionalText(row.account) ?? '',
        training: training ?? null,
        percent: percent(row.percent),
        school: optionalText(row.school),
        grade: optionalText(row.grade),
        department: optionalText(row.department),
        campDepartments: Array.isArray(row.camp_departments) ? list(row.camp_departments).map(text) : [],
        identities: Array.isArray(row.identities) ? list(row.identities).map(text) : [],
        route: optionalText(row.route),
        routeId: optionalText(row.routeId),
        routePublished: flag(row.routePublished),
        stage: optionalText(row.stage),
        currentCourse: optionalText(row.currentCourse),
        tutor: optionalText(row.tutor),
        engineerLevel: optionalText(row.engineerLevel),
        avatarUrl: optionalText(row.avatarUrl),
    };
}

function taskProgress(value: unknown): ProgressTask {
    const task = record(value);
    const { requirement } = task;
    if (requirement != null && requirement !== 'required' && requirement !== 'optional') return invalidResponse();
    return {
        id: text(task.id),
        name: text(task.name),
        done: flag(task.done) ?? null,
        counts: flag(task.counts),
        requirement: requirement ?? undefined,
    };
}

function chapterProgress(value: unknown): ChapterProgress {
    const chapter = record(value);
    return {
        id: text(chapter.id),
        name: text(chapter.name),
        percent: percent(chapter.percent),
        accessible: flag(chapter.accessible),
        tasks: list(chapter.tasks).map(taskProgress),
    };
}

function courseProgress(value: unknown): CourseProgress {
    const course = record(value);
    const state = text(course.state);
    if (!Object.hasOwn(courseLabels, state)) return invalidResponse();
    const total = progressCount(course.total);
    const required = progressCount(course.required);
    return {
        id: text(course.id),
        name: text(course.name),
        version: course.version === null ? null : integer(course.version),
        versionId: optionalText(course.versionId),
        tutor: optionalText(course.tutor),
        state: state as CourseProgress['state'],
        archived: flag(course.archived),
        total,
        required,
        percent: course.percent === undefined ? countPercent(total) : percent(course.percent),
        requiredPercent:
            course.requiredPercent === undefined ? countPercent(required) : percent(course.requiredPercent),
        chapters: list(course.chapters).map(chapterProgress),
    };
}

function learningEvent(value: unknown): LearningEvent {
    const event = record(value);
    return { id: text(event.id), at: text(event.at), label: text(event.label), actor: optionalText(event.actor) };
}

function earnedBadge(value: unknown): EarnedBadge {
    const badge = record(value);
    return {
        id: text(badge.id),
        name: text(badge.name),
        imageUrl: optionalText(badge.imageUrl),
        earnedAt: optionalText(badge.earnedAt),
        description: optionalText(badge.description),
    };
}

// @param path 同源学习读取路径。
// @param signal 取消离开页面后的请求。
// @returns 服务端原始响应。
export function readProgress(path: string, signal: AbortSignal) {
    return sameFetch(path, { signal });
}

/** 读取所有名单页供本地搜索和筛选使用，接口失败时交由页面重试。 */
export async function listSharedProgressRoster(signal: AbortSignal): Promise<StudentRosterRow[]> {
    const rows = new Map<string, StudentRosterRow>();
    let offset = 0;
    for (;;) {
        const response = await readProgress(studentsPath + '?offset=' + offset, signal);
        if (!response.ok) throw response;
        const page = record(await response.json());
        for (const value of list(page.items)) {
            const row = studentRow(value);
            rows.set(row.id, row);
        }
        if (page.next_offset === null) return [...rows.values()];
        const next = integer(page.next_offset);
        // 后端游标必须前进，格式错误时避免无限请求。
        if (next <= offset) return invalidResponse();
        offset = next;
    }
}

/** 根据稳定 ID 读取详情，只有服务端 404 表示未找到学员。 */
export async function readSharedStudentProgress(studentId: string, signal: AbortSignal): Promise<StudentDetail | null> {
    const response = await readProgress(studentsPath + '/' + encodeURIComponent(studentId), signal);
    if (response.status === 404) return null;
    if (!response.ok) throw response;
    const detail = record(await response.json());
    const student = studentRow(detail);
    if (student.id !== studentId) return invalidResponse();
    return {
        ...student,
        courses: list(detail.courses).map(courseProgress),
        events: list(detail.events).map(learningEvent),
        badges: list(detail.badges).map(earnedBadge),
    };
}
