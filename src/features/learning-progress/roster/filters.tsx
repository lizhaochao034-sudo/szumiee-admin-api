// 学习名单的字段筛选和选项显示。
import type { StudentRosterRow } from '../model';

export const fields = {
    school: '学校',
    grade: '年级',
    department: '部门',
    identity: '身份',
    stage: '学习阶段',
    course: '当前课程',
    progress: '学习进度',
    tutor: '负责助教',
};

export type Field = keyof typeof fields;

export const fieldKeys = Object.keys(fields) as Field[];

export const identityNames: Record<string, string> = {
    student: '学员',
    lecturer: '讲师',
    ta: '助教',
    department_officer: '部门干事',
    department_head: '部长',
    camp_leader: '组长',
    mgmt: '管理成员',
};

const progressLabels = {
    '0': '未开始（0%）',
    '1': '进行中（大于0%、小于100%）',
    '100': '已完成（100%）',
    unknown: '暂无进度',
};

export function fieldValue(row: StudentRosterRow, field: Field) {
    switch (field) {
        case 'school':
            return row.school ?? '未填写学校';
        case 'grade':
            return row.grade ?? '未填写年级';
        case 'department':
            return row.department ?? row.campDepartments?.[0] ?? '未填写部门';
        case 'identity':
            return (
                (row.identities ?? []).map((identity) => identityNames[identity] ?? identity).join('、') || '未记录身份'
            );
        case 'stage':
            return row.stage ?? '未填写阶段';
        case 'course':
            return row.currentCourse ?? '暂无在学课程';
        case 'tutor':
            return row.tutor ?? '待分配';
        case 'progress':
            return row.percent === null ? 'unknown' : row.percent === 0 ? '0' : row.percent === 100 ? '100' : '1';
    }
}

export function optionLabel(field: Field, value: string) {
    if (field === 'progress') return progressLabels[value as keyof typeof progressLabels] ?? value;
    if (field === 'identity') return identityNames[value] ?? value;
    return value;
}
