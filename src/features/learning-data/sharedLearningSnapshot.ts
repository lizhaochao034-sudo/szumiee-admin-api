/**
 * @fileoverview 将共享学习 API 的摘要和详情转换为课程库及路线看板使用的数据记录。
 *
 * 共享库没有固定课程版本：课程详情直接放进 databaseContent，versions 保持为空；
 * 路线引用统一使用版本号 0 表示当前内容。服务端状态原样写入 databaseStatus，
 * 只有 disabled 额外写入 status，供课程库筛选可用课程。
 */

import {
    sharedLearningRepository as source,
    type SharedCourse,
    type SharedCourseDetail,
    type SharedPage,
    type SharedRoute,
    type SharedRouteDetail,
} from './sharedCourseRepository';
import { readCourseVersion } from './sharedCourseVersions';
import { sharedRoutePublication, type SharedRouteRelease } from './sharedRoutePublication';
import { STAGE_LEVELS, type CourseRecord, type RouteContent, type RouteRecord } from './types';

/**
 * 逐页读取完整摘要目录，按服务端偏移量推进。
 *
 * 搜索、状态筛选和引用统计都需要覆盖全部条目，因此循环读取直到 next_offset 为 null；
 * 任一页失败直接向上抛出，由调用方放弃本次目录。
 *
 * @param load 接收当前偏移量的单页读取函数。
 * @param signal 视图离开后用于取消后续分页的信号。
 * @returns 按服务端顺序合并后的摘要。
 * @throws 任一页的请求失败时抛出接口错误。
 */
async function readDirectory<T>(
    load: (offset: number, signal: AbortSignal) => Promise<SharedPage<T>>,
    signal: AbortSignal,
) {
    const items: T[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
        const page: SharedPage<T> = await load(offset, signal);
        items.push(...page.items);
        offset = page.next_offset;
    }
    return items;
}

/**
 * 将共享课程详情转换为学习组件的课程模型。
 *
 * 共享库不提供固定版本，内容写入 databaseContent 且 versions 留空，draft 恒为 null；
 * 只有 disabled 会同步到 status，其余状态仅保留在 databaseStatus。
 * 章节与任务的 no 是界面排序位置，displayNo 保留服务端展示编号，描述缺失时补空字符串。
 * 任务的 requirement 为 null 时原样保留，供界面展示尚未设置的状态。
 *
 * @param course 数据库返回的课程详情。
 * @returns 可用于展示章节、任务及资料的课程记录。
 */
export function mapCourse(course: SharedCourseDetail): CourseRecord {
    return {
        course_id: course.course_id,
        draft: null,
        versions: [],
        status: course.status === 'disabled' ? 'disabled' : undefined,
        databaseStatus: course.status,
        databaseContent: {
            name: course.name,
            description: course.description ?? '',
            level: course.level ?? undefined,
            cohort_ids: course.periods,
            material_notes: course['material_notes'] ?? undefined,
            materials: course.materials.map(({ name, url }) => ({ name, url })),
            chapters: course.chapters.map((chapter, index) => ({
                chapter_id: chapter.chapter_id,
                name: chapter.name,
                no: index + 1,
                displayNo: chapter.no,
                description: chapter['description'] ?? undefined,
                references: chapter['reference_links'],
                library_materials: chapter['library_materials'],
                tasks: chapter.tasks.map((task, taskIndex) => ({
                    ...task,
                    no: taskIndex + 1,
                    displayNo: task.no,
                    description: task.description ?? '',
                })),
            })),
        },
    };
}

/**
 * 读取一门课程的明细，供课程详情和路线右栏查看当前章节资料。
 *
 * 省略 signal 时使用不会被中断的独立信号，便于脱离视图单独回读。
 *
 * @param courseId 共享课程 ID。
 * @param signal 取消过期请求的信号，省略时用于独立回读。
 * @returns 含章节、任务和资料的课程记录。
 * @throws 接口失败时抛出用户可见的读取错误。
 */
export async function loadSharedCourse(courseId: string, signal = new AbortController().signal): Promise<CourseRecord> {
    return mapCourse(await source.getCourse(courseId, signal));
}

// 读取一份课程正文。固定版本必须在版本接口校验归属，任何读取错误原样交给页面。
// @param courseId 共享课程 ID。
// @param versionId 固定的发布版本 ID，空值读取当前草稿。
// @param signal 调用方的取消信号。
// @param loadDraft 路线既有的草稿加载器，省略时读取共享课程草稿。
// @returns 含章节、任务和资料的课程记录。
// @throws 读取失败或固定版本归属错配。
export function readSharedCourseDetail(
    courseId: string,
    versionId: string | undefined,
    signal: AbortSignal,
    loadDraft: (id: string, signal: AbortSignal) => Promise<CourseRecord> = loadSharedCourse,
): Promise<CourseRecord> {
    return versionId ? readCourseVersion(courseId, versionId, signal).then(mapCourse) : loadDraft(courseId, signal);
}

/**
 * 以数据库状态构建看板记录，保留更新时间供草稿写入校验。
 *
 * 详情只代表当前路线编排，发布快照由独立接口读取。
 * 未知阶段等级直接报错，避免静默丢弃该阶段及其课程。
 * 课程引用统一使用版本号 0 表示共享库当前内容。
 *
 * @param route 路线详情，包含课程顺序和阶段。
 * @returns 统一的路线记录。
 * @throws 接口返回未知阶段时抛出错误，避免静默遗漏课程。
 */
function mapRoute(route: SharedRouteDetail): RouteRecord {
    const content = {
        name: route.name,
        period: route.period,
        description: route.description ?? '',
        stages: route.stages.map((stage) => {
            const level = STAGE_LEVELS.find((value) => value === stage.level);
            if (!level) throw new Error('共享数据包含未知的路线阶段。');
            return {
                stage_id: stage.stage_id,
                level,
                // 共享排课只返回课程 ID。内部使用 0 区分当前内容和演示固定版本。
                courses: stage.courses.map((course) => ({
                    course_id: course.course_id,
                    version: 0,
                    prerequisite_id: course.prerequisite_id ?? null,
                    sharedVersionId: course.course_version_id ?? undefined,
                    sharedVersionNumber: course.course_version_number ?? undefined,
                    sharedVersionName: course.course_version_id ? course.name : undefined,
                })),
            };
        }),
    };
    return {
        route_id: route.route_id,
        draft: content,
        published: null,
        updated_at: route.updated_at,
        databaseStatus: route.status,
    };
}

/**
 * 读取课程摘要，供目录搜索、状态筛选和节数展示。
 *
 * 直接使用接口字段，章节数与状态从摘要读取，不逐门请求详情。
 *
 * @param signal 取消目录请求的信号。
 * @returns 各页课程摘要。
 */
export function loadSharedCourseDirectory(signal: AbortSignal): Promise<SharedCourse[]> {
    return readDirectory(source.listCourses, signal);
}

/**
 * 逐条读取当前编排与最近发布快照，供课程库在后台统计引用。
 *
 * 路线目录只含摘要，而引用统计需要阶段内的课程 ID，因此按目录顺序串行读取详情，
 * 以限制并发请求量。
 *
 * @param signal 切换视图时用于取消引用统计的信号。
 * @returns 含各阶段课程引用的路线记录。
 * @throws 路线目录或任一详情读取失败时抛出错误，由课程库单独重试。
 */
export async function loadSharedRouteReferences(signal: AbortSignal): Promise<RouteRecord[]> {
    const routes = (await readDirectory(source.listRoutes, signal)).filter(
        (route) => route.route_id !== exampleRouteId,
    );
    const records: RouteRecord[] = [];
    for (const { route_id, period } of routes) {
        const [detail, release] = await Promise.all([
            source.getRoute(route_id, signal),
            sharedRoutePublication.findRelease(route_id, signal),
        ]);
        records.push({ ...mapRoute(detail), published: release ? mapReleaseContent(release, period) : null });
    }
    return records;
}

/** 将现有发布快照适配为课程引用使用的路线正文。 */
function mapReleaseContent(release: SharedRouteRelease, period: string): RouteContent {
    const { name, description, stages } = release.snapshot;
    return {
        name,
        description,
        period,
        stages: stages.map((stage, index) => {
            const level = STAGE_LEVELS.find((value) => value === stage.name);
            if (!level) throw new Error('发布快照包含未知的路线阶段。');
            return {
                stage_id: String(index),
                level,
                courses: stage.courses.map((course) => ({
                    course_id: course.course_id,
                    version: 0,
                    prerequisite_id: null,
                    sharedVersionId: course.course_version_id ?? undefined,
                })),
            };
        }),
    };
}

/**
 * 读取路线摘要并构建可供列表展示的记录。
 *
 * 用空阶段数组复用 mapRoute，使列表与详情共用同一套状态判定；
 * 阶段和课程在选中路线后由 loadSharedRoute 单独读取。
 *
 * @param signal 离开路线视图时用于取消分页的信号。
 * @returns 含路线名称、状态和期次的目录记录。
 */
export async function loadSharedRouteDirectory(signal: AbortSignal): Promise<RouteRecord[]> {
    return (await readDirectory<SharedRoute>(source.listRoutes, signal))
        .filter((route) => route.route_id !== exampleRouteId)
        .map((route) => mapRoute({ ...route, stages: [] }));
}

/**
 * 仅读取选中的共享路线，供看板显示及草稿编辑。
 *
 * 返回记录的 updated_at 会作为后续保存的并发标记，因此必须随记录一起保留。
 *
 * @param routeId 目录中的目标路线 ID。
 * @param signal 切换路线时用于取消请求的信号。
 * @returns 含阶段、课程和写入校验时间的路线。
 * @throws 读取失败或阶段格式不受支持时抛出错误。
 */
export async function loadSharedRoute(routeId: string, signal: AbortSignal): Promise<RouteRecord> {
    return mapRoute(await source.getRoute(routeId, signal));
}

/**
 * 将课程摘要转为路线编排可用的课程目录。
 *
 * 只保留名称和状态，章节留空由右栏另行读取；status 同样只透传 disabled，
 * 编排时据此过滤停用课程。
 *
 * @param course 课程列表接口返回的摘要。
 * @returns 用于名称展示和可用状态筛选的课程记录。
 */

/**
 * 获取路线目录摘要，目录键只用来控制数据何时刷新。
 *
 * 读取函数每次都重新拉取整份目录，查询键只决定何时刷新，因此参数本身不参与请求。
 *
 * @param _key 目录查询键，仅作为读取钩子的缓存键。
 * @param signal 取消目录请求的信号。
 * @returns 供列表展示与选中的路线摘要。
 */
export function readRouteDirectory(_key: string, signal: AbortSignal) {
    return loadSharedRouteDirectory(signal);
}

/**
 * 获取路线编排可用的课程候选目录。
 *
 * 这里只取摘要并映射为编排记录，章节由右栏按课程单独读取，避免一次拉取全部详情。
 *
 * @param _key 目录查询键，仅用于控制刷新时机。
 * @param signal 取消目录请求的信号。
 * @returns 课程摘要及其可用状态。
 */
export async function readRouteCourseDirectory(_key: string, signal: AbortSignal) {
    return (await loadSharedCourseDirectory(signal)).map(mapRouteCourseSummary);
}

export function mapRouteCourseSummary(course: SharedCourse): CourseRecord {
    return {
        course_id: course.course_id,
        draft: null,
        versions: [],
        status: course.status === 'disabled' ? 'disabled' : undefined,
        databaseStatus: course.status,
        databaseContent: { name: course.name, description: course.description ?? '', chapters: [] },
    };
}

/**
 * 转换路线草稿的写入载荷，维持管理员设置的阶段与课程顺序。
 *
 * 只有传入已持久化的阶段 ID 集合时才提交 stage_id：已有阶段回传原 ID，
 * 新阶段提交 null 交由服务端分配；课程只提交 ID 与前置关系，不携带演示用的版本号。
 *
 * @param content 编辑中的路线草稿。
 * @param persistedStageIds 保存时传入已有阶段的 ID 集合，新阶段交由服务端分配 ID。
 * @returns 符合共享路线接口契约的请求体。
 */
function routePayload(content: RouteContent, persistedStageIds?: ReadonlySet<string>) {
    return {
        name: content.name,
        period: content.period,
        description: content.description,
        stages: content.stages.map(({ stage_id, level, courses }) => ({
            ...(persistedStageIds && { stage_id: persistedStageIds.has(stage_id) ? stage_id : null }),
            level,
            courses: courses.map(({ course_id, prerequisite_id, sharedVersionId }) => ({
                course_id,
                prerequisite_id,
                course_version_id: sharedVersionId,
            })),
        })),
    };
}

/**
 * 共享路线草稿写入，返回持久化的路线和并发校验时间。
 *
 * 返回值经 mapRoute 转换，updated_at 已更新为本次写入后的时间，供下次保存使用。
 */
export const sharedRouteDraft = {
    /**
     * 创建共享路线草稿并回收服务端分配的 ID 和更新时间。
     *
     * 响应缺少 route_id 或 updated_at 时由写入层判为失败，草稿不会被保存。
     *
     * @param content 新路线名称、期次及初始阶段。
     * @returns 持久化后的路线详情。
     * @throws 创建失败或响应不完整时抛出接口错误。
     */
    create: async (content: RouteContent) => mapRoute(await source.createRoute(routePayload(content))),
    /**
     * 保存既有草稿，以编辑开始时的更新时间检测并发写入。
     *
     * 他人先保存时服务端返回 409，本次内容不会写入，界面需重新读取草稿后再编辑。
     *
     * @param id 要保存的路线 ID。
     * @param content 编辑完成后的草稿内容。
     * @param expectedUpdatedAt 服务端最近一次返回的更新时间。
     * @param persistedStageIds 编辑前已持久化的阶段 ID。
     * @returns 包含新校验时间的路线详情。
     * @throws 冲突、权限不足或其他写入失败时抛出接口错误。
     */
    save: async (
        id: string,
        content: RouteContent,
        expectedUpdatedAt: string,
        persistedStageIds: ReadonlySet<string>,
    ) => mapRoute(await source.saveRouteDraft(id, routePayload(content, persistedStageIds), expectedUpdatedAt)),
};

// 仅排除联调样例，真实路线可以同名。
export const exampleRouteId = 'fixture_route';
