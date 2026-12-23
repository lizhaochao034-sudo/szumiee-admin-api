/**
 * @fileoverview 共享路线发布客户端，负责搜索学员、管理名单及发布路线快照。
 *
 * 名单与发布都以读取时获得的 revision 和 updated_at 做并发校验：版本过期时服务端返回 409
 * 且不写入，学员仍看到旧的已发布快照。写入失败提示先重新读取再核对，
 * 因为无法确认服务端是否已经应用本次变更。
 */

import { RouteVersionConflict } from './sharedCourseRepository';
import { apiFetch } from '../../shared/http/client';

// 与服务端 RecipientsUpdate 的整份名单和新增归属数量上限一致。
export const MAX_ROUTE_RECIPIENTS = 500;

/** 成员搜索结果，linked 为 false 表示服务平台账号尚未绑定。 */
export type SharedStudent = {
    student_id: string;
    account: string;
    name: string;
    linked?: boolean;
    school?: string | null;
    grade?: string | null;
    department?: string | null;
    camp_departments?: string[];
    identities?: string[];
};
/** 带路线归属的学员，route_id 为 null 表示尚未分配路线。 */
export type SharedStudentAssignment = SharedStudent & { route_id: string | null; route_name: string | null };
/**
 * 路线名单与发布信息。
 *
 * revision 是名单版本，保存与发布都要回传；published_at 非 null 表示名单已生效，
 * published_updated_at 记录上次发布时的草稿更新时间，界面据此提示发布后又有改动。
 */
export type SharedRouteRecipients = {
    students: SharedStudent[];
    revision: string;
    published_at: string | null;
    published_updated_at?: string | null;
};

type SharedReleaseCourse = { course_id: string; name: string; course_version_id?: string | null };

/** 发布时固化的路线名称、说明、阶段与课程名称。 */
export type SharedRouteRelease = {
    route_id: string;
    published_at: string;
    published_updated_at: string;
    snapshot: {
        name: string;
        description: string;
        stages: { name: string; courses: SharedReleaseCourse[] }[];
    };
};

/** 写入请求的方法和 JSON 载荷。 */
type Write = { method: 'PUT' | 'POST'; payload: Record<string, unknown> };

/**
 * 使用管理员同源会话访问名单和发布接口。
 *
 * 服务端返回 detail 时优先展示，否则按状态码映射提示；409 表示名单版本或草稿时间已过期，
 * 本次写入未生效，调用方必须重新读取后再操作。请求被主动取消时原样抛出，
 * 让调用方忽略过期请求，而不是提示用户失败。
 *
 * @param resource 相对于 /api/auth/learning 前缀的资源路径。
 * @param options 取消信号，以及写入时的请求方法和载荷。
 * @returns 成功的响应对象，由调用方解析业务字段。
 * @throws 网络失败、取消或响应非成功时抛出错误。
 */
async function request(
    resource: string,
    options: { signal?: AbortSignal; write?: Write; notFound?: string; allowMissing?: boolean },
) {
    const { signal, write, notFound } = options;
    const unavailable = write ? '无法确认操作结果，请重新读取服务端数据后核对。' : '共享路线数据加载失败，请重试。';
    const response = await apiFetch('learning/' + resource, {
        signal,
        ...(write && {
            method: write.method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(write.payload),
        }),
    }).catch((error: unknown) => {
        if (signal?.aborted) throw error;
        throw new Error(unavailable);
    });
    if (response.ok || (options.allowMissing && response.status === 404)) return response;
    if (response.status === 404 && notFound) throw new Error(notFound);
    const messages: Record<number, string> = {
        401: '登录已失效，请重新登录。',
        403: '当前账号没有此操作权限。',
        404: '该路线已不存在或接口尚未开放，请刷新后核对。',
        409: '路线或名单已被更新，请重新读取后核对。',
        422: '请检查路线或名单后再提交。',
        503: '共享路线暂时不可用，请稍后重试。',
    };
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    const message =
        typeof body?.detail === 'string' && body.detail.trim()
            ? body.detail
            : (messages[response.status] ?? unavailable);
    if (response.status === 409) throw new RouteVersionConflict(message);
    throw new Error(message);
}

/**
 * 构造已编码的路线基础资源路径。
 *
 * @param id 共享路线 ID。
 * @returns 路线接口资源名。
 */
function routeResource(id: string) {
    return 'routes/' + encodeURIComponent(id);
}

/**
 * 检查返回的学员标识，避免以无效数据覆盖已保存名单。
 *
 * student_id、account 与 name 都必须是字符串；任一不符就整体报错，
 * 界面因此保留原名单，不会把残缺学员写入新的选择。
 *
 * @param value 服务端返回的学员列表。
 * @returns 通过校验的学员列表。
 * @throws 字段缺失或类型不符时抛出错误。
 */
function readStudents(value: unknown): SharedStudent[] {
    if (
        !Array.isArray(value) ||
        !value.every(
            (student) =>
                typeof student?.student_id === 'string' &&
                typeof student.account === 'string' &&
                typeof student.name === 'string' &&
                (student.school == null || typeof student.school === 'string') &&
                (student.grade == null || typeof student.grade === 'string') &&
                (student.department == null || typeof student.department === 'string') &&
                (student['camp_departments'] == null ||
                    (Array.isArray(student['camp_departments']) &&
                        student['camp_departments'].every((value: unknown) => typeof value === 'string'))) &&
                (student.identities == null ||
                    (Array.isArray(student.identities) &&
                        student.identities.every((identity: unknown) => typeof identity === 'string'))),
        )
    ) {
        throw new Error('学员数据格式错误，请重新读取。');
    }
    return value.map((student) => ({ ...student, identities: student.identities ?? [] })) as SharedStudent[];
}

/**
 * 校验路线归属，避免把缺失字段误当成未分配。
 *
 * route_id 与 route_name 必须存在且为字符串或 null，这里用 in 判断而不是真值判断，
 * 否则未分配路线与字段缺失会被视为同一种情况。
 *
 * @param value 搜索接口返回的学员列表。
 * @returns 带路线归属的学员列表。
 * @throws 归属字段缺失或类型不符时抛出错误。
 */
function readStudentAssignments(value: unknown): SharedStudentAssignment[] {
    const students = readStudents(value);
    if (
        !students.every(
            (student) =>
                'route_id' in student &&
                (student.route_id === null || typeof student.route_id === 'string') &&
                'route_name' in student &&
                (student.route_name === null || typeof student.route_name === 'string'),
        )
    ) {
        throw new Error('学员路线归属格式错误，请重试搜索。');
    }
    return students as SharedStudentAssignment[];
}

/**
 * 校验名单及发布信息，保留下一次写入所需的并发标记。
 *
 * revision 必须是字符串，published_at 必须为字符串或 null；格式不符时拒绝使用该响应，
 * 界面保留原名单。published_updated_at 只接受字符串，缺省表示服务端没有提供发布时间戳。
 *
 * @param response 共享路线接口的成功响应。
 * @returns 当前名单、版本与发布时间。
 * @throws 服务端返回格式不符时抛出错误。
 */
async function readDistribution(response: Response): Promise<SharedRouteRecipients> {
    const data = (await response.json()) as Partial<SharedRouteRecipients> | null;
    if (typeof data?.revision !== 'string' || (data.published_at !== null && typeof data.published_at !== 'string')) {
        throw new Error('路线名单格式错误，请重新读取。');
    }
    return {
        students: readStudents(data.students),
        revision: data.revision,
        published_at: data.published_at,
        published_updated_at: typeof data.published_updated_at === 'string' ? data.published_updated_at : undefined,
    };
}

/** 校验发布快照归属与正文。 */
async function parseRelease(response: Response, id: string): Promise<SharedRouteRelease> {
    const data = (await response.json().catch(() => null)) as Partial<SharedRouteRelease> | null;
    const snapshot = data?.snapshot;
    if (
        data?.route_id !== id ||
        typeof data.published_at !== 'string' ||
        typeof data.published_updated_at !== 'string' ||
        typeof snapshot?.name !== 'string' ||
        typeof snapshot.description !== 'string' ||
        !Array.isArray(snapshot.stages) ||
        !snapshot.stages.every(
            (stage: SharedRouteRelease['snapshot']['stages'][number]) =>
                typeof stage?.name === 'string' &&
                Array.isArray(stage.courses) &&
                stage.courses.every(
                    (course) => typeof course?.course_id === 'string' && typeof course.name === 'string',
                ),
        )
    ) {
        throw new Error('发布快照格式错误，请重试。');
    }
    return {
        route_id: data.route_id,
        published_at: data.published_at,
        published_updated_at: data.published_updated_at,
        snapshot,
    };
}

/**
 * 搜索真实学员并独立读取、替换和发布路线名单。
 *
 * 名单接口接受完整学员 ID 列表；同一名学员只能归入一条路线，
 * 因此写入时还要提交新增学员的旧归属，由服务端逐名校验。
 */
export const sharedRoutePublication = {
    /** 读取已发布快照，校验路线归属和快照结构后才交给预览。 */
    async getRelease(id: string, signal: AbortSignal): Promise<SharedRouteRelease> {
        const response = await request(routeResource(id) + '/release', {
            signal,
            notFound: '该路线暂无已发布快照，或路线已不存在。',
        });
        return parseRelease(response, id);
    },
    /** 只将服务明确返回的未发布状态视为无快照。 */
    async findRelease(id: string, signal: AbortSignal): Promise<SharedRouteRelease | null> {
        const response = await request(routeResource(id) + '/release', { signal, allowMissing: true });
        if (response.status === 404) {
            const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
            if (body?.detail === '路线尚未发布') return null;
            throw new Error('发布快照无法读取，请刷新路线目录后重试。');
        }
        return parseRelease(response, id);
    },
    /**
     * 按账号或姓名搜索学员，并读取他们当前的路线归属。
     *
     * 结果中的 route_id 会作为保存名单时 expected_assignments 的取值，
     * 用于让服务端确认学员被选中之后没有转入其他路线。
     *
     * @param query 学员搜索关键词，空字符串读取默认候选。
     * @param signal 取消过期搜索请求的信号。
     * @returns 学员和对应的路线归属。
     */
    async searchStudents(query: string, signal: AbortSignal) {
        const students: SharedStudentAssignment[] = [];
        let offset = 0;
        for (;;) {
            const response = await request(
                'students?' + new URLSearchParams({ q: query, offset: String(offset), limit: '100' }),
                { signal },
            );
            const data = (await response.json()) as { students?: unknown; next_offset?: unknown } | null;
            students.push(...readStudentAssignments(data?.students));
            if (data?.next_offset == null) return students;
            const next = data['next_offset'];

            if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= offset) {
                throw new Error('成员名单分页数据无效，请重试搜索。');
            }

            offset = next;
        }
    },
    /**
     * 读取指定路线当前的名单和发布信息。
     *
     * 返回的 revision 必须随保存和发布一起提交，否则服务端以 409 拒绝本次写入。
     *
     * @param id 共享路线 ID。
     * @param signal 可选的取消信号。
     * @returns 名单、名单版本和发布时间。
     */
    async getRecipients(id: string, signal?: AbortSignal): Promise<SharedRouteRecipients> {
        const response = await request(routeResource(id) + '/recipients', { signal });
        return readDistribution(response);
    },
    /**
     * 替换名单。服务端会核对名单版本和新增学员的归属，避免覆盖并发变更。
     *
     * 名单版本已过期或某名新增学员已被转入其他路线时返回 409，本次修改不会写入，
     * 界面需重新读取名单后再提交；空数组表示清空名单。
     *
     * @param id 共享路线 ID。
     * @param studentIds 替换后的完整学员 ID 列表。
     * @param revision 读取名单时获得的版本。
     * @param expectedAssignments 新增学员与选中时路线 ID 的映射，未分配时为 null。
     * @returns 保存后的名单及发布信息。
     */
    async saveRecipients(
        id: string,
        studentIds: string[],
        revision: string,
        expectedAssignments: Record<string, string | null>,
    ) {
        const addedCount = Object.keys(expectedAssignments).length;

        if (studentIds.length > MAX_ROUTE_RECIPIENTS || addedCount > MAX_ROUTE_RECIPIENTS) {
            throw new Error('每条路线最多指定 ' + MAX_ROUTE_RECIPIENTS + ' 名成员。');
        }

        const response = await request(routeResource(id) + '/recipients', {
            write: {
                method: 'PUT',
                payload: {
                    student_ids: studentIds,
                    expected_revision: revision,
                    expected_assignments: expectedAssignments,
                },
            },
        });
        return readDistribution(response);
    },
    /**
     * 发布指定草稿和名单版本对应的路线快照。
     *
     * 草稿在读取后被保存过、或名单被改动过都会返回 409，本次发布不生效，
     * 学员仍看到旧快照；发布成功后 published_at 才会有值。
     *
     * @param id 共享路线 ID。
     * @param expectedUpdatedAt 读取草稿时获得的更新时间。
     * @param revision 读取名单时获得的版本。
     * @returns 当前名单及服务端记录的发布信息。
     */
    async publish(id: string, expectedUpdatedAt: string, revision: string) {
        const response = await request(routeResource(id) + '/publish', {
            write: { method: 'POST', payload: { expected_updated_at: expectedUpdatedAt, expected_revision: revision } },
        });
        return readDistribution(response);
    },
};
