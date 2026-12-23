/** 学员学习详情展示模型。缺失记录不折算成零进度。 */
export type CourseState = 'completed' | 'learning' | 'not-started' | 'missing';
export type TrainingState = 'active' | 'withdrawn';
export type ProgressTask = {
    id: string;
    name: string;
    done: boolean | null;
    requirement?: 'required' | 'optional';
    counts?: boolean;
};
export type ProgressCount = { done: number; count: number };
export type ChapterProgress = {
    id: string;
    name: string;
    percent: number | null;
    accessible?: boolean;
    tasks: ProgressTask[];
};
export type CourseProgress = {
    id: string;
    version: number | null;
    versionId?: string;
    name: string;
    tutor?: string;
    state: CourseState;
    percent: number | null;
    requiredPercent?: number | null;
    total?: ProgressCount;
    required?: ProgressCount;
    archived?: boolean;
    confirmed?: boolean;
    chapters: ChapterProgress[];
};
export type LearningEvent = { id: string; at: string; label: string; actor?: string };
export type EarnedBadge = {
    id: string;
    name: string;
    icon?: 'star' | 'practice' | 'team';
    imageUrl?: string;
    earnedAt?: string | null;
    description?: string | null;
};
export type StudentSummary = {
    id: string;
    name: string;
    account: string;
    training: TrainingState | null;
    grade?: string;
    department?: string;
    campDepartments?: string[];
    identities?: string[];
    route?: string;
    routeId?: string;
    routePublished?: boolean;
    school?: string;
    stage?: string;
    percent: number | null;
};
export type StudentRosterRow = StudentSummary & {
    avatarUrl?: string;
    currentCourse?: string;
    tutor?: string;
    engineerLevel?: string;
};
export type StudentDetail = StudentRosterRow & {
    courses: CourseProgress[];
    events: LearningEvent[];
    badges: EarnedBadge[];
};
export const courseLabels: Record<CourseState, string> = {
    completed: '已完成',
    learning: '学习中',
    'not-started': '未开始',
    missing: '暂无记录',
};
export const trainingLabels: Record<TrainingState, string> = { active: '正在培训', withdrawn: '退出培训' };

/** 构造同一学员内用于定位课程及版本的稳定键。 */
export function courseKey(course: CourseProgress) {
    return JSON.stringify([course.id, course.version]);
}

/** 将有效的业务时间转换为项目时区的展示文本。 */
export function displayLearningTime(value?: string | null) {
    if (!value) return '时间未记录';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '时间未记录';
    const parts = new Intl.DateTimeFormat('sv-SE', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Shanghai',
        hourCycle: 'h23',
    }).formatToParts(date);
    const valueFor = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
    return (
        [valueFor('year'), valueFor('month'), valueFor('day')].join('-') +
        ' ' +
        [valueFor('hour'), valueFor('minute')].join(':')
    );
}
