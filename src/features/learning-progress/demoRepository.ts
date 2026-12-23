/** 独立的学习情况样例仓库，供页面评审与自动化验收。 */
import { courseKey, type StudentDetail, type StudentSummary } from './model';

const students: StudentDetail[] = [
    {
        id: 'demo-learner-01',
        name: '林晓研',
        account: 'demo_learner_01',
        grade: '2025 级',
        department: '培训部',
        training: 'active',
        route: '卓工协会学习路线',
        stage: '初阶',
        percent: 50,
        currentCourse: 'C 语言程序设计',
        tutor: '陈助教',
        engineerLevel: '暂无认定',
        courses: [
            {
                id: 'c-basics',
                version: 2,
                name: 'C 语言程序设计',
                tutor: '陈助教',
                state: 'learning',
                percent: 50,
                requiredPercent: 67,
                chapters: [
                    {
                        id: 'intro',
                        name: '程序设计入门',
                        percent: 100,
                        tasks: [
                            {
                                id: 'environment',
                                name: '配置 C 语言开发环境',
                                done: true,
                                requirement: 'required',
                                counts: true,
                            },
                            {
                                id: 'hello',
                                name: '编写第一个 C 程序',
                                done: true,
                                requirement: 'required',
                                counts: true,
                            },
                        ],
                    },
                    {
                        id: 'branch',
                        name: '选择与循环结构',
                        percent: 0,
                        tasks: [
                            {
                                id: 'branch-practice',
                                name: '完成条件分支练习',
                                done: false,
                                requirement: 'required',
                                counts: true,
                            },
                            {
                                id: 'loop-extension',
                                name: '循环结构拓展练习',
                                done: false,
                                requirement: 'optional',
                                counts: true,
                            },
                        ],
                    },
                    {
                        id: 'array',
                        name: '数组和函数',
                        percent: null,
                        tasks: [
                            {
                                id: 'array-practice',
                                name: '完成数组练习',
                                done: null,
                                requirement: 'optional',
                                counts: false,
                            },
                        ],
                    },
                ],
            },
            {
                id: 'c-basics',
                version: 1,
                name: 'C 语言程序设计',
                state: 'completed',
                percent: 100,
                archived: true,
                chapters: [
                    {
                        id: 'intro',
                        name: '旧版课程入门',
                        percent: 100,
                        tasks: [{ id: 'hello', name: '旧版入门练习', done: true }],
                    },
                ],
            },
            { id: 'mcu', version: 1, name: '51 单片机基础', state: 'not-started', percent: 0, chapters: [] },
            { id: 'cad', version: 1, name: '工程制图基础', state: 'missing', percent: null, chapters: [] },
        ],
        events: [
            { id: 'route', at: '2026-11-20T09:00:00+08:00', label: '分配卓工协会学习路线', actor: '系统' },
            { id: 'progress', at: '2026-12-02T18:30:00+08:00', label: '更新 C 语言程序设计学习进度', actor: '学员' },
            { id: 'report', at: '2026-11-28T16:20:00+08:00', label: '确认入门章节汇报通过', actor: '陈助教' },
        ],
        badges: [
            {
                id: 'star',
                name: '学习之星',
                icon: 'star',
                earnedAt: '2026-11-26T10:00:00+08:00',
                description: '完成入门学习任务。',
            },
            {
                id: 'practice',
                name: '实践达人',
                icon: 'practice',
                earnedAt: '2026-11-28T10:00:00+08:00',
                description: '完成课程实践练习。',
            },
            {
                id: 'team',
                name: '协作伙伴',
                icon: 'team',
                earnedAt: '2026-11-29T10:00:00+08:00',
                description: '参与学习小组协作。',
            },
        ],
    },
    {
        id: 'demo-learner-02',
        name: '周知行',
        account: 'demo_learner_02',
        training: 'withdrawn',
        grade: '2024 级',
        percent: null,
        courses: [],
        events: [],
        badges: [],
    },
];

/** 页面使用该读取契约，联调时可替换为管理员 API。 */
interface LearningProgressRepository {
    list(signal: AbortSignal): Promise<StudentSummary[]>;
    read(studentId: string, signal: AbortSignal): Promise<StudentDetail | null>;
}

/** 按稳定 ID 读取演示资料，每次读取详情返回独立副本。 */
export const demoLearningProgressRepository: LearningProgressRepository = {
    async list(signal) {
        signal.throwIfAborted();
        return students.map(({ id, name, account, training, grade, department, route, stage, percent }) => ({
            id,
            name,
            account,
            training,
            grade,
            department,
            route,
            stage,
            percent,
        }));
    },
    async read(studentId, signal) {
        signal.throwIfAborted();
        const student = students.find(({ id }) => id === studentId);
        return student ? structuredClone(student) : null;
    },
};

/** 判断本地演示中是否允许确认一门仍适用的课程。 */
export function canDemoConfirm(student: StudentDetail, course: StudentDetail['courses'][number]) {
    return (
        student.training === 'active' &&
        !course.archived &&
        !course.confirmed &&
        course.state !== 'completed' &&
        course.state !== 'missing'
    );
}

/** 在页面内保存模拟确认结果，保留任务进度和工程师等级。 */
export function demoConfirmCourses(student: StudentDetail, keys: string[], note: string): StudentDetail {
    const candidates = student.courses.filter(
        (course) => keys.includes(courseKey(course)) && canDemoConfirm(student, course),
    );
    if (candidates.length === 0 || candidates.length !== keys.length) throw new Error('确认范围已变化，请重新选择。');
    return {
        ...student,
        percent: candidates.some((course) => course.name === student.currentCourse) ? 100 : student.percent,
        courses: student.courses.map((course) =>
            candidates.includes(course) ? { ...course, confirmed: true, percent: 100, state: 'completed' } : course,
        ),
        events: [
            ...student.events,
            ...candidates.map((course) => ({
                id: 'demo-confirm-' + courseKey(course),
                at: new Date().toISOString(),
                label: '模拟确认通过：' + course.name + ' · v' + course.version + (note ? ' · ' + note : ''),
                actor: '演示操作',
            })),
        ],
    };
}
