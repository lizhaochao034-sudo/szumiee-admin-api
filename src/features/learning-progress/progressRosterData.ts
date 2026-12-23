import { demoLearningProgressRepository } from './demoRepository';
import type { CourseProgress, StudentDetail, StudentSummary } from './model';

export const rosterRoutes = [
    { id: 'association', name: '卓工协会学习路线', published: true },
    { id: 'camp', name: '卓工训练营学习路线', published: false },
] as const;
export const rosterSchools = ['深圳大学', '广东医科大学'];
export const certificationLevels = ['初阶', '中阶', '高阶', '卓越'] as const;

type RouteId = (typeof rosterRoutes)[number]['id'];
type Stage = '初阶' | '中阶';
export type RosterLearner = StudentSummary & {
    school: string;
    routeIds: readonly RouteId[];
    organisation: RouteId;
    currentCourse: string;
    tutor?: string;
    avatarUrl?: string;
    engineerLevel?: string;
    courses: CourseProgress[];
};

// The prototype's final published route and its phase-specific audience/progress records.
const stageCourses = {
    初阶: ['C语言', '51设计焊接', '51单片机学习', 'STM32绘制与焊接', 'STM32学习'],
    中阶: [
        '医学电子学',
        '心电板设计与焊接',
        '呼吸板设计与焊接',
        '血氧板设计与焊接',
        'MATLAB算法',
        'STM32实现算法',
        'QT上位机',
    ],
} as const;
const rosterCourses = (Object.keys(stageCourses) as Stage[]).flatMap((stage) =>
    stageCourses[stage].map((name, index) => ({
        id: 'association-' + stage + '-' + (index + 1),
        routeId: 'association' as const,
        stage,
        name,
    })),
);

const courseFacts: Record<Stage, Record<string, (number | null)[]>> = {
    初阶: {
        '202600101': [100, 0, 68, 0, 0],
        '202600102': [100, 100, 100, 100, 100],
        '202600104': [31, 0, 0, 0, 0],
        'DEMO-CERT-20261106': [100, 100, 100, 100, 100],
        '202600106': [100, 0, 72, 0, 0],
        '202600107': [20, 0, 0, 0, 0],
    },
    中阶: {
        '202500203': [100, 100, 100, 100, 100, 100, 100],
        '202500205': [0, 0, 0, 0, 0, 0, 86],
        '202500208': [0, 0, 0, 0, 64, 0, 0],
    },
};

// Out-of-audience records can still establish active learning in published courses.
const activeAttendance: Record<string, readonly RouteId[]> = {
    '202600101': ['association'],
    '202600104': ['association'],
    '202500205': ['association'],
    '202500208': ['association'],
    '202500301': ['association'],
    '202500302': ['association'],
    '202600303': ['association'],
};

type Seed = [
    name: string,
    account: string,
    grade: string,
    stage: Stage,
    currentCourse: string,
    percent: number,
    tutor: string | null,
    schoolIndex: number,
    active: boolean,
    organisation: RouteId,
    routes: RouteId[],
];
const seeds: Seed[] = [
    [
        '张明远',
        '202600101',
        '2026级',
        '初阶',
        '51单片机学习 · v1',
        68,
        '陈嘉禾',
        0,
        true,
        'association',
        ['association'],
    ],
    ['李思涵', '202600102', '2026级', '初阶', 'STM32学习 · v1', 100, '周书言', 0, true, 'association', ['association']],
    [
        '陈子昂',
        '202500203',
        '2025级',
        '中阶',
        '心电板设计与焊接 · v1',
        100,
        null,
        0,
        true,
        'association',
        ['association'],
    ],
    ['王语桐', '202600104', '2026级', '初阶', 'C语言 · v1', 31, null, 1, true, 'camp', ['association', 'camp']],
    ['刘奕辰', '202500205', '2025级', '中阶', 'QT上位机 · v1', 86, null, 0, true, 'association', ['association']],
    ['赵一诺', '202600106', '2026级', '初阶', '51单片机学习 · v1', 72, null, 1, false, 'camp', ['association', 'camp']],
    ['林沐阳', '202600107', '2026级', '初阶', 'C语言 · v1', 20, '王若宁', 0, false, 'association', ['association']],
    ['许清越', '202500208', '2025级', '中阶', 'MATLAB算法 · v1', 64, null, 0, true, 'association', ['association']],
    [
        '认定通过学员（离线样例）',
        'DEMO-CERT-20261106',
        '2026级',
        '初阶',
        'C语言 · v1',
        100,
        '林知夏',
        1,
        true,
        'camp',
        ['association', 'camp'],
    ],
    [
        '林嘉宁',
        '202500301',
        '2025级',
        '中阶',
        '心电板设计与焊接 · v1',
        45,
        null,
        0,
        true,
        'association',
        ['association'],
    ],
    [
        '周奕安',
        '202500302',
        '2025级',
        '中阶',
        '心电板设计与焊接 · v1',
        55,
        null,
        0,
        true,
        'association',
        ['association'],
    ],
    [
        '陈书禾',
        '202600303',
        '2026级',
        '中阶',
        '心电板设计与焊接 · v1',
        65,
        null,
        0,
        true,
        'association',
        ['association'],
    ],
    ['黄沐辰', '202500401', '2025级', '中阶', '心电板设计与焊接 · v1', 75, '林知夏', 1, true, 'camp', ['camp']],
    ['吴思源', '202500402', '2025级', '中阶', '心电板设计与焊接 · v1', 35, '林知夏', 1, true, 'camp', ['camp']],
    ['梁知行', '202600403', '2026级', '中阶', '心电板设计与焊接 · v1', 45, '林知夏', 1, true, 'camp', ['camp']],
    ['郑语晴', '202600404', '2026级', '初阶', '51设计焊接 · v1', 55, null, 1, true, 'camp', ['camp']],
    ['何景然', '202600405', '2026级', '初阶', '51设计焊接 · v1', 65, null, 1, true, 'camp', ['camp']],
    ['罗可欣', '202500406', '2025级', '初阶', '51设计焊接 · v1', 75, null, 1, true, 'camp', ['camp']],
    ['许星澄', '202600407', '2026级', '初阶', '51设计焊接 · v1', 35, null, 1, true, 'camp', ['camp']],
];

function courseProgress(id: string, name: string, percent: number | null, tutor?: string): CourseProgress {
    const state =
        percent === null ? 'missing' : percent === 100 ? 'completed' : percent === 0 ? 'not-started' : 'learning';
    return { id, name, percent, tutor, state, version: 1, chapters: [] };
}

const rosterFixtures: RosterLearner[] = seeds.map(
    (
        [name, account, grade, stage, currentCourse, percent, tutor, schoolIndex, active, organisation, routeIds],
        index,
    ) => {
        const facts = courseFacts[stage][account];
        const activeName = currentCourse.replace(/ · v1$/, '');
        const courses = facts
            ? rosterCourses
                  .filter((course) => course.stage === stage)
                  .map((course, i) =>
                      courseProgress(
                          course.id,
                          course.name,
                          facts[i],
                          course.name === activeName ? (tutor ?? undefined) : undefined,
                      ),
                  )
            : [courseProgress('prototype-current-' + account, activeName, percent, tutor ?? undefined)];
        return {
            id: 'prototype-learner-' + String(index + 1).padStart(2, '0'),
            name,
            account,
            grade,
            stage,
            currentCourse,
            percent,
            tutor: tutor ?? undefined,
            training: active ? 'active' : 'withdrawn',
            organisation,
            routeIds,
            route: rosterRoutes.find(({ id }) => id === organisation)?.name,
            school: rosterSchools[schoolIndex],
            courses,
        };
    },
);

/** Base fixture for prototype IDs absent from the demo repository. */
export function readProgressRosterFixture(studentId: string): StudentDetail | null {
    const learner = rosterFixtures.find(({ id }) => id === studentId);
    return learner ? structuredClone({ ...learner, events: [], badges: [] }) : null;
}

export async function listProgressRoster(signal: AbortSignal) {
    const demos = await demoLearningProgressRepository.list(signal);
    return { rows: rosterFixtures, demos };
}

export type CourseStat = (typeof rosterCourses)[number] & {
    due: CourseEntry[];
    learning: CourseEntry[];
    completed: CourseEntry[];
    notStarted: CourseEntry[];
    unknown: CourseEntry[];
    history: CourseEntry[];
    ratio: number | null;
};
export type CourseEntry = { learner: RosterLearner; percent: number | null };

export function courseStatistics(rows: RosterLearner[], route: string, school: string): CourseStat[] {
    const schoolRows = rows.filter((row) => !school || row.school === school);
    return rosterCourses
        .filter((course) => !route || route === course.routeId)
        .map((course) => {
            const records = schoolRows.flatMap((learner): CourseEntry[] => {
                const record = learner.courses.find((item) => item.id === course.id);
                return record ? [{ learner, percent: record.percent }] : [];
            });
            const due = records.filter(({ learner }) => learner.training === 'active');
            const completed = due.filter(({ percent }) => percent === 100);
            return {
                ...course,
                due,
                completed,
                learning: due.filter(({ percent }) => percent !== null && percent > 0 && percent < 100),
                notStarted: due.filter(({ percent }) => percent === 0),
                unknown: due.filter(({ percent }) => percent === null),
                history: records.filter(({ learner }) => learner.training !== 'active'),
                ratio: due.length ? Math.round((completed.length / due.length) * 100) : null,
            };
        });
}

export function routeRoster(rows: RosterLearner[], route: RouteId | '') {
    return rows.filter((row) => !route || row.routeIds.includes(route));
}

export function activeLearners(rows: RosterLearner[], route: RouteId | '') {
    return rows.filter(
        ({ account, training }) =>
            training === 'active' &&
            Object.hasOwn(activeAttendance, account) &&
            (!route || activeAttendance[account].includes(route)),
    );
}
