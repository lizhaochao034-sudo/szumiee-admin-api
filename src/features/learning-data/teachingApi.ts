// 按课程读取教师和助教学员，校验完整名单与当前课程、当前任教关系一致后再交给界面。
import { apiFetch } from '../../shared/http/client';

type Person = { account_id: string; name: string };
type TeachingAssignment = Person & { assignment_id: string; student_ids: string[] };
export type Teaching = {
    course_id: string;
    teacher_id: string | null;
    teachers: Person[];
    students: Person[];
    assistants: TeachingAssignment[];
    revision: string;
    can_write: boolean;
};
export type TeachingChange = { teacher_id: string | null } | { assignment_id: string; student_ids: string[] };

const endpoint = '/learning/teaching';

function isId(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function hasPeople(rows: Person[]) {
    return (
        Array.isArray(rows) &&
        rows.every((row) => isId(row?.['account_id']) && typeof row['name'] === 'string') &&
        new Set(rows.map((row) => row['account_id'])).size === rows.length
    );
}

function matchesCourse(data: Teaching, courseId: string) {
    if (
        data?.['course_id'] !== courseId ||
        !isId(data['revision']) ||
        !(data['teacher_id'] === null || isId(data['teacher_id'])) ||
        !hasPeople(data['teachers']) ||
        !hasPeople(data['students']) ||
        !hasPeople(data['assistants'])
    ) {
        return false;
    }

    const students = new Set(data['students'].map((row) => row['account_id']));
    const assignments = new Set<string>();

    return data['assistants'].every((row) => {
        const assignment = row['assignment_id'];
        const ids = row['student_ids'];

        if (!isId(assignment) || assignments.has(assignment)) return false;
        assignments.add(assignment);
        return Array.isArray(ids) && new Set(ids).size === ids.length && ids.every((id) => students.has(id));
    });
}

async function readResult(response: Response, courseId: string): Promise<Teaching> {
    const data = await response.json().catch(() => null);

    if (!response.ok) {
        const message = typeof data?.['detail'] === 'string' ? data['detail'] : '暂时无法读取授课安排';
        if (response.status === 409) throw new Error('授课安排已变化，请重新读取后核对。');
        throw new Error(response.status + ' · ' + message);
    }

    if (!matchesCourse(data, courseId)) throw new Error('返回的课程或负责名单不匹配，请重新读取。');
    return data;
}

// @param courseId 当前课程标识，不传版本标识。
// @param signal 切换课程或折叠时终止旧读取。
// @returns 本课程的教师、在任助教及可分配学员。
// @throws 课程不符或名单不完整时拒绝显示。
export async function readTeaching(courseId: string, signal: AbortSignal): Promise<Teaching> {
    const query = new URLSearchParams({ course_id: courseId });
    const response = await apiFetch(endpoint + '?' + query, { signal });

    return readResult(response, courseId);
}

// @param current 由当前课程最新读取或保存回执提供的名单及版本。
// @param change 教师变更或一个任教关系下的整组负责学员。
// @returns 已核对目标和完整名单的服务器回执。
// @throws 版本冲突、未知写入结果或回执与请求不符时阻止直接重提。
export async function saveTeaching(current: Teaching, change: TeachingChange): Promise<Teaching> {
    const courseId = current['course_id'];
    const path = 'teacher_id' in change ? '/teacher' : '/students';
    const response = await apiFetch(endpoint + path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id: courseId, expected_revision: current['revision'], ...change }),
    });
    const saved = await readResult(response, courseId);

    if ('teacher_id' in change) {
        if (saved['teacher_id'] !== change['teacher_id']) throw new Error('授课教师回执不符，请重新读取。');
    } else {
        const findTarget = (row: TeachingAssignment) => row['assignment_id'] === change['assignment_id'];
        const target = saved['assistants'].find(findTarget);
        const expected = new Set(change['student_ids']);

        if (
            !target ||
            target['account_id'] !== current['assistants'].find(findTarget)?.['account_id'] ||
            target['student_ids'].length !== expected.size ||
            !target['student_ids'].every((id) => expected.has(id))
        ) {
            throw new Error('负责学员回执不符，请重新读取。');
        }
    }

    return saved;
}
