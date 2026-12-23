/**
 * @fileoverview 封装管理员共享学习 API，统一课程、章节任务和路线的读取与写入。
 *
 * 所有请求走同源会话并禁用缓存；写入失败时区分“服务端已拒绝”和“无法确认结果”，
 * 后者要求调用方先回读再决定是否重试，避免重复创建课程或路线。
 * 接口清单与字段约定见 docs/learning/字段映射与接口约定.md。
 */

import type { TaskRequirement } from './types';
import { apiFetch } from '../../shared/http/client';

/** 课程库列表项，版本号为空表示尚无发布记录。 */
export type SharedCourse = {
    course_id: string;
    name: string;
    description: string | null;
    status: string;
    updated_at: string;
    chapter_count: number;
    latest_version_number?: number | null;
};
/** 路线列表项，course_count 为已编排的课程数量。 */
export type SharedRoute = {
    route_id: string;
    name: string;
    description: string | null;
    period: string;
    status: string;
    updated_at: string;
    course_count: number;
};
/**
 * 章节任务的服务端表示，no 是字符串形式的展示编号，revision 用于并发校验。
 * requirement 为 null 表示旧任务尚未设置修读要求。
 */
type SharedTask = {
    task_id: string;
    revision: string;
    name: string;
    no: string;
    description: string | null;
    estimated_minutes: number;
    counts_toward_progress: boolean;
    requirement: TaskRequirement | null;
};
/**
 * 课程详情，章节、任务与资料均来自详情接口。
 *
 * 共享库不提供固定的课程版本，这里始终是课程当前内容；periods 为适用期次列表，
 * materials 中 url 可为空，表示只有文件记录而暂无可下载地址。
 */
export type SharedCourseDetail = SharedCourse & {
    draft_revision?: string;
    material_notes?: string | null;
    level?: string | null;
    periods?: string[];
    period?: string;
    chapters: Array<{
        chapter_id: string;
        name: string;
        no: string;
        description?: string | null;
        tasks: SharedTask[];
        reference_links?: import('./types').ChapterReference[];
        library_materials?: import('./types').ChapterLibraryMaterial[];
    }>;
    materials: Array<{
        name: string;
        oss_key: string | null;
        url: string | null;
        library_file_id?: string | null;
        library_content_version?: number | null;
    }>;
};
/** 路线详情，stages 按 pos 顺序给出课程引用，prerequisite_id 为空表示没有前置课程。 */
export type SharedRouteDetail = SharedRoute & {
    stages: Array<{
        stage_id: string;
        level: string;
        courses: Array<{
            course_id: string;
            name: string;
            pos: number;
            course_version_id?: string | null;
            course_version_number?: number | null;
            prerequisite_id?: string | null;
        }>;
    }>;
};
/** 分页响应，next_offset 为 null 表示没有下一页。 */
export type SharedPage<T> = { items: T[]; next_offset: number | null };
/** 列表分页大小，课程库与路线列表共用。 */
const sharedPageSize = 30;
/** 课程等级选项，顺序与界面下拉一致。 */
export const sharedCourseLevels = ['初阶', '中阶', '高阶'] as const;
/** 新建课程使用的适用期次，类型上只接受这一取值。 */
export const sharedCoursePeriod = '2026-2027';
/**
 * 课程名称、简介与章节数的上限。
 *
 * 与接口校验保持一致，界面据此限制输入长度和章节数量。
 */
export const sharedCourseLimits = { name: 120, description: 2000, chapters: 100 } as const;
/** 新建共享课程的请求体，章节按数组顺序提交，服务端据此分配 no。 */
export type SharedCourseCreate = {
    client_request_id?: string;
    require_course_version?: boolean;
    name: string;
    description?: string | null;
    level: (typeof sharedCourseLevels)[number];
    period: typeof sharedCoursePeriod;
    chapters: Array<{ name: string }>;
};

type CreationRecord = { requestId: string; stageId?: string; courseId?: string };

// 只在当前标签页保留建课请求键和已确认的业务 ID。刷新后正文必须从授权接口回读。
function readCreation(key: string): CreationRecord | undefined {
    try {
        const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');

        if (
            typeof value?.requestId === 'string' &&
            /^[0-9a-f-]{36}$/i.test(value.requestId) &&
            (value.courseId === undefined || typeof value.courseId === 'string') &&
            (value.stageId === undefined || typeof value.stageId === 'string')
        ) {
            return value;
        }
    } catch {
        // 禁止浏览器存储时，写入前给出提示。
    }
}

// 同一次操作始终使用相同的请求键，独立课与不同路线、不同账号分别恢复。
export class CourseCreationConflict extends Error {}

export function courseCreation(adminId: string, routeId?: string) {
    const key = 'admin.course.create.' + JSON.stringify([adminId, routeId]);

    function remember(record: CreationRecord) {
        try {
            sessionStorage.setItem(key, JSON.stringify(record));
        } catch {
            throw new Error('无法在当前标签页保存建课请求标识。请启用会话存储后重试。');
        }
    }

    async function create(payload: SharedCourseCreate, stageId?: string) {
        const pending = readCreation(key) ?? { requestId: crypto.randomUUID(), stageId };
        if (pending.stageId !== stageId) throw new Error('请先回到原阶段核对上次提交的课程。');
        if (pending.courseId) {
            return sharedLearningRepository.getCourse(pending.courseId, new AbortController().signal);
        }
        remember(pending);
        const course = await createCourse({ ...payload, client_request_id: pending.requestId });

        remember({ ...pending, courseId: course.course_id });
        return course;
    }

    function finish() {
        sessionStorage.removeItem(key);
    }

    return { create, finish, pending: () => readCreation(key) };
}

/**
 * 读取一页共享库摘要，检查分页游标是否可以继续推进。
 *
 * 只有 next_offset 为 null 或严格大于当前偏移量时才认为还有下一页，
 * 否则继续翻页会重复读取同一批数据，因此直接判为响应格式错误。
 *
 * @param resource 课程或路线目录。
 * @param offset 服务端返回的起始偏移量，首页为 0。
 * @param signal 切换视图时用于取消当前请求的信号。
 * @returns 摘要列表和下一页偏移量。
 * @throws 请求失败或分页格式无效时抛出错误。
 */
async function list<T>(resource: 'courses' | 'routes', offset: number, signal: AbortSignal): Promise<SharedPage<T>> {
    const params = new URLSearchParams({ offset: String(offset), limit: String(sharedPageSize) });
    const page = await read<SharedPage<T>>(resource + '?' + params, signal);
    if (
        !page ||
        !Array.isArray(page.items) ||
        (page.next_offset !== null && (!Number.isSafeInteger(page.next_offset) || page.next_offset <= offset))
    ) {
        throw new Error('共享数据响应格式错误。');
    }
    return page;
}

/**
 * 通过管理员同源会话读取共享资源，不复用浏览器缓存。
 *
 * 404 在课程与路线场景含义不同，调用方需按所在视图理解为“记录已不存在”；
 * 其余状态统一提示重试，避免把服务端异常直接暴露给管理员。
 *
 * @param resource 相对于学习 API 前缀的资源路径。
 * @param signal 取消当前请求的信号。
 * @returns 服务端解析后的 JSON 内容。
 * @throws 响应失败时抛出对应的读取错误。
 */
async function read<T>(resource: string, signal: AbortSignal): Promise<T> {
    const response = await apiFetch('learning/' + resource, { signal });
    if (response.status === 401) throw new Error('登录已失效，请重新登录。');
    if (response.status === 403) throw new Error('当前账号无权查看共享数据。');
    if (response.status === 404) throw new Error('该记录已不存在，请返回列表。');
    if (!response.ok) throw new Error('共享数据加载失败，请重试。');
    return response.json() as Promise<T>;
}

/**
 * 创建共享课程和有序章节，以服务端分配的课程 ID 为准。
 *
 * 只有 201 且返回 course_id 才算创建成功；网络中断或状态码异常时结果未知，
 * 调用方重试必须沿用本次请求键，避免重复提交产生同名课程。
 *
 * @param payload 课程名称、简介、等级、期次和有序章节。
 * @returns 创建响应中的课程详情，调用方可用课程 ID 回读。
 * @throws 拒绝写入或无法确认写入结果时抛出提示。
 */
async function createCourse(payload: SharedCourseCreate): Promise<SharedCourseDetail> {
    const uncertain = '未能确认课程是否已创建。重试将沿用本次建课请求，请勿另开页面重复创建。';
    const response = await apiFetch('learning/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    }).catch(() => {
        throw new Error(uncertain);
    });
    if (response.status === 401) throw new Error('登录已失效，请重新登录。');
    if (response.status === 403) throw new Error('当前账号无权新增共享课程。');
    if (response.status === 409 || response.status === 422) {
        const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
        const detail = typeof body?.detail === 'string' && body.detail.trim() ? body.detail : null;
        if (response.status === 409) throw new CourseCreationConflict(detail ?? '课程与现有记录冲突，请核对后重试。');
        throw new Error(detail ?? '请检查课程信息后再提交。');
    }
    if (response.status === 503) throw new Error('共享课程暂时无法保存，请稍后重试。');
    if (response.status !== 201) throw new Error(uncertain);
    const course = (await response.json().catch(() => null)) as SharedCourseDetail | null;
    if (typeof course?.course_id !== 'string' || !course.course_id.trim()) throw new Error(uncertain);
    return course;
}

// 复制写入结果不确定时，先回读目录再决定是否重试。
export async function copySharedCourse(id: string): Promise<SharedCourseDetail> {
    const uncertain = '未能确认课程是否已复制，请先刷新课程库核对。';
    const response = await apiFetch('learning/courses/' + encodeURIComponent(id) + '/copy', { method: 'POST' }).catch(
        () => {
            throw new Error(uncertain);
        },
    );
    const body = await response.json().catch(() => null);
    if (response.status === 201 && typeof body?.course_id === 'string' && body.course_id) return body;
    if (!response.ok && typeof body?.detail === 'string') throw new Error(body.detail);
    throw new Error(uncertain);
}

export type CourseAvailability = Pick<SharedCourse, 'course_id' | 'status' | 'updated_at'>;

// 使用目录读取的修订请求改变课程状态，返回服务端确认的状态与修订。
// @param course 待操作课程的目录摘要。
// @param disabled 是否停用。
// @returns 服务端确认的课程状态与修订。
export async function setCourseAvailability(
    course: CourseAvailability,
    disabled: boolean,
): Promise<CourseAvailability> {
    const uncertain = '未能确认课程状态，请核对刷新后的目录。';
    const response = await apiFetch('learning/courses/' + encodeURIComponent(course['course_id']) + '/availability', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disabled, expected_updated_at: course['updated_at'] }),
    }).catch(() => {
        throw new Error(uncertain);
    });
    const body = (await response.json().catch(() => null)) as
        (Partial<CourseAvailability> & { detail?: unknown }) | null;

    if (!response.ok && typeof body?.['detail'] === 'string') throw new Error(body['detail']);
    if (
        !response.ok ||
        !body ||
        body['course_id'] !== course['course_id'] ||
        typeof body['status'] !== 'string' ||
        (body['status'] === 'disabled') !== disabled ||
        typeof body['updated_at'] !== 'string'
    ) {
        throw new Error(uncertain);
    }

    return { course_id: body['course_id'], status: body['status'], updated_at: body['updated_at'] };
}

/** 路线草稿的提交结构，stage_id 缺省或为 null 表示新阶段，由服务端分配标识。 */
type SharedRouteDraft = {
    name: string;
    period: string;
    description: string;
    stages: Array<{
        stage_id?: string | null;
        level: string;
        courses: Array<{ course_id: string; course_version_id?: string; prerequisite_id?: string | null }>;
    }>;
};

/**
 * 提交路线草稿并读取服务端保存结果。
 *
 * PUT 携带 expected_updated_at 做乐观并发校验，他人已保存时返回 409 而不是覆盖；
 * 新建成功为 201、保存成功为 200，其他状态无法确认是否已写入。
 *
 * @param method POST 新建草稿，PUT 保存已有草稿。
 * @param path 对应操作的路线 API 相对路径。
 * @param payload 路线草稿内容及编辑前的更新时间。
 * @returns 持久化后的路线详情。
 * @throws 校验失败、写入冲突或无法确认保存结果时抛出错误。
 */
export class RouteVersionConflict extends Error {}

async function writeRoute(
    method: 'POST' | 'PUT',
    path: string,
    payload: SharedRouteDraft & { expected_updated_at?: string },
): Promise<SharedRouteDetail> {
    const uncertain = '未能确认路线是否已保存，请先核对路线列表。';
    const response = await apiFetch('learning/' + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    }).catch(() => {
        throw new Error(uncertain);
    });
    if (response.status === 401) throw new Error('登录已失效，请重新登录。');
    if (response.status === 403) throw new Error('当前账号无权保存路线草稿。');
    if (response.status === 404) throw new Error('该路线已不存在，请核对后重试。');
    if (response.status === 409 || response.status === 422 || response.status === 503) {
        const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
        const detail = typeof body?.detail === 'string' && body.detail.trim() ? body.detail : undefined;
        if (response.status === 409) throw new RouteVersionConflict(detail ?? '路线数据有冲突，请重新核对。');
        if (detail) throw new Error(detail);
        if (response.status === 422) throw new Error('请检查路线信息后再提交。');
        throw new Error('暂时无法保存路线，请稍后重试。');
    }
    if (response.status !== (method === 'POST' ? 201 : 200)) throw new Error(uncertain);
    const route = (await response.json().catch(() => null)) as SharedRouteDetail | null;
    if (!route?.route_id || !route.updated_at || !Array.isArray(route.stages)) throw new Error(uncertain);
    return route;
}

/** 任务表单的公共字段；修读要求由创建和更新各自声明。 */
export type SharedTaskInput = {
    name: string;
    description: string;
    estimated_minutes: number | null;
    counts_toward_progress: boolean;
};

/**
 * 新增、更新或删除指定章节中的任务。界面写入成功后会回读课程详情。
 *
 * 创建由客户端生成 task_id，更新与删除都携带 expected_revision，删除也带 JSON 请求体；
 * 创建须指定 requirement。更新未设置的旧任务时，可省略 requirement 以保留原值。
 * 成功时由调用方回读详情获取最新数据。
 *
 * @param courseId 任务所属的共享课程 ID。
 * @param chapterId 任务所属的章节 ID。
 * @param operation 写入方法和对应载荷。创建携带客户端生成的 ID，更新和删除携带旧版本号。
 * @throws 写入冲突、服务端拒绝或无法确认写入结果时抛出提示。
 */
export class SharedTaskWriteError extends Error {
    readonly requiresReadback: boolean;

    constructor(message: string, requiresReadback: boolean) {
        super(message);
        this.requiresReadback = requiresReadback;
    }
}

async function writeTask(
    courseId: string,
    chapterId: string,
    operation:
        | { method: 'POST'; payload: SharedTaskInput & { task_id: string; requirement: TaskRequirement } }
        | {
              method: 'PUT';
              taskId: string;
              payload: SharedTaskInput & { expected_revision: string; requirement?: TaskRequirement };
          }
        | { method: 'DELETE'; taskId: string; payload: { expected_revision: string } },
) {
    const path = 'courses/' + encodeURIComponent(courseId) + '/chapters/' + encodeURIComponent(chapterId) + '/tasks';
    const resource = operation.method === 'POST' ? path : path + '/' + encodeURIComponent(operation.taskId);
    const uncertain = '无法确认任务写入结果，请先读取并核对。';
    const response = await apiFetch('learning/' + resource, {
        method: operation.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(operation.payload),
    }).catch(() => {
        throw new SharedTaskWriteError(uncertain, true);
    });
    if (response.ok) return;
    if (response.status === 401) throw new Error('登录已失效，请重新登录。');
    if (response.status === 403) throw new Error('当前账号无权编辑共享课程任务。');
    const messages: Record<number, string> = {
        404: '该课程、章节或任务已不存在，请刷新核对。',
        409: '任务数据有冲突，请刷新后重新核对。',
        422: '请检查任务信息后再提交。',
        503: '共享任务暂时无法保存，请稍后重试。',
    };
    if (!messages[response.status]) throw new SharedTaskWriteError(uncertain, true);
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    throw new SharedTaskWriteError(
        typeof body?.detail === 'string' && body.detail.trim() ? body.detail : messages[response.status],
        [404, 409, 503].includes(response.status),
    );
}

/** 当前管理员的写入能力，接口缺省或不为 true 时界面按无权限处理。 */
export type LearningCapabilities = {
    can_create_course: boolean;
    can_write_course_versions: boolean;
    can_write_routes: boolean;
    can_write_tasks: boolean;
    can_manage_course_availability: boolean;
};

/**
 * 共享学习仓库，供学习工作区、课程库和路线管理调用。
 *
 * 写方法失败时抛出中文提示；提示“无法确认”时必须先回读服务端数据再决定是否重试。
 */
export const sharedLearningRepository = {
    /**
     * 读取写入能力，只有明确返回 true 的权限才会启用。
     *
     * 字段缺省或类型不符都按无权限处理，避免服务端未部署完整时误开写入入口。
     *
     * @param signal 取消能力读取请求的信号。
     * @returns 共享课程、路线和章节任务的写入开关。
     */
    capabilities: async (signal: AbortSignal): Promise<LearningCapabilities> => {
        const value = await read<Partial<LearningCapabilities> | null>('capabilities', signal);
        const canWriteCourseVersions = value?.['can_write_course_versions'] === true;

        // 旧接口缺少版本权限时，禁止开启需要后续保存正文的建课流程。
        return {
            can_create_course: canWriteCourseVersions && value?.['can_create_course'] === true,
            can_write_course_versions: canWriteCourseVersions,
            can_write_routes: value?.can_write_routes === true,
            can_write_tasks: value?.can_write_tasks === true,
            can_manage_course_availability: value?.['can_manage_course_availability'] === true,
        };
    },
    createCourse,
    writeTask,
    /**
     * 根据编辑内容创建共享路线草稿。
     *
     * 服务端分配 route_id 与 updated_at，返回结果用于后续保存和发布。
     *
     * @param payload 待创建的草稿内容。
     * @returns 服务端保存的草稿详情。
     */
    createRoute: (payload: SharedRouteDraft) => writeRoute('POST', 'routes', payload),
    /**
     * 以编辑前的更新时间为条件保存已有路线草稿。
     *
     * 更新时间不一致时服务端返回 409，界面需重新读取草稿后才能继续编辑，
     * 因此不能省略该字段直接覆盖。
     *
     * @param id 目标路线 ID。
     * @param payload 编辑后的草稿内容。
     * @param expectedUpdatedAt 编辑前读取的服务端更新时间。
     * @returns 服务端保存的草稿详情及新更新时间。
     */
    saveRouteDraft: (id: string, payload: SharedRouteDraft, expectedUpdatedAt: string) =>
        writeRoute('PUT', 'routes/' + encodeURIComponent(id) + '/draft', {
            ...payload,
            expected_updated_at: expectedUpdatedAt,
        }),
    /**
     * 按偏移量读取共享课程摘要。
     *
     * @param offset 起始偏移量。
     * @param signal 取消当前请求的信号。
     * @returns 课程摘要页及下一页偏移量。
     */
    listCourses: (offset: number, signal: AbortSignal) => list<SharedCourse>('courses', offset, signal),
    /**
     * 按偏移量读取共享路线摘要。
     *
     * @param offset 起始偏移量。
     * @param signal 取消当前请求的信号。
     * @returns 路线摘要页及下一页偏移量。
     */
    listRoutes: (offset: number, signal: AbortSignal) => list<SharedRoute>('routes', offset, signal),
    /**
     * 根据课程 ID 读取章节、任务和资料详情。
     *
     * @param id 共享课程 ID，会被编码后拼入路径。
     * @param signal 取消当前请求的信号。
     * @returns 共享课程详情。
     */
    getCourse: (id: string, signal: AbortSignal) =>
        read<SharedCourseDetail>('courses/' + encodeURIComponent(id), signal),
    /**
     * 根据路线 ID 读取阶段和课程安排。
     *
     * @param id 共享路线 ID，会被编码后拼入路径。
     * @param signal 取消当前请求的信号。
     * @returns 共享路线详情。
     */
    getRoute: (id: string, signal: AbortSignal) => read<SharedRouteDetail>('routes/' + encodeURIComponent(id), signal),
};
