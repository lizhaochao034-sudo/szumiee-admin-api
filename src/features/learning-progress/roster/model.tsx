// 学习名单分页、列宽与加载状态。
import { listProgressRoster } from '../progressRosterData';
import type { StudentRosterRow } from '../model';
import { type Field } from './filters';

export const ROSTER_PAGE_SIZE = 20;

export const ROSTER_PAGE_PARAM = 'rosterPage';

export const rosterColumnWidths: Record<Field, number> = {
    school: 145,
    grade: 90,
    department: 150,
    identity: 120,
    stage: 120,
    course: 155,
    progress: 145,
    tutor: 120,
};

export type RosterLoad =
    | { mode: 'demo'; data: Awaited<ReturnType<typeof listProgressRoster>> }
    | { mode: 'shared'; rows: StudentRosterRow[] }
    | { mode: 'error'; forbidden: boolean };
