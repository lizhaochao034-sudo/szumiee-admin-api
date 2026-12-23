// 校验单课导入业务规则并生成当前草稿的章节替换内容。

import { sharedCourseLimits } from '../learning-data/sharedCourseRepository';
import type { DraftChapter } from './CourseDraftChapters';
import type { WorkbookChapter } from './courseWorkbook';

// @param rows 工作簿提取的原始行。
// @returns 按章节序号排序的行及阻止替换的问题。
export function preflightCourseExcel(rows: WorkbookChapter[]) {
    const errors: string[] = [];
    const ordered = [...rows].sort((a, b) => Number(a['chapterNo']) - Number(b['chapterNo']));
    const taskCount = rows.reduce((count, row) => count + row['tasks'].length, 0);
    const courses = new Set(rows.map((row) => row['course']));
    const limit = sharedCourseLimits['name'];

    if (!rows.length) errors.push('请填写至少一章。');
    if (rows.length > sharedCourseLimits['chapters']) errors.push('当前草稿最多支持 100 章。');
    if (taskCount > 1000) errors.push('当前草稿最多支持 1000 项任务。');
    if (rows.length && (courses.size !== 1 || courses.has(''))) errors.push('请为每行填写同一门课程。');
    if (ordered.some((row, index) => !/^[1-9]\d*$/.test(row['chapterNo']) || Number(row['chapterNo']) !== index + 1)) {
        errors.push('章节序号须从 1 连续编号且不重复。');
    }
    for (const row of rows) {
        const label = '第 ' + row['rowNumber'] + ' 行';
        if (!row['chapterName'] || [...row['chapterName']].length > limit) {
            errors.push(label + '章节名称须为 1–' + limit + ' 字。');
        }
        if (row['tasks'].some((task) => [...task].length > limit)) {
            errors.push(label + '的单项任务文字超过 ' + limit + ' 字。');
        }
    }

    return { ordered, errors, taskCount };
}

// @param current 当前编辑态的章节，数组顺序为目标序号。
// @param rows 已预检的有序章节行。
// @returns 替换后的章节草稿。新增记录在保存时由后端分配 ID。
export function replaceCourseChapters(current: DraftChapter[], rows: WorkbookChapter[]): DraftChapter[] {
    return rows.map((row, index) => {
        const previous = current[index];

        return {
            ...previous,
            key: previous?.['key'] ?? crypto.randomUUID(),
            name: row['chapterName'],
            no: row['chapterNo'],
            tasks: row['tasks'].map((name, taskIndex) => {
                const task = previous?.['tasks'][taskIndex];

                return {
                    ...task,
                    name,
                    no: String(taskIndex + 1),
                    description: task?.['description'] ?? null,
                    estimated_minutes: task?.['name'] === name ? task['estimated_minutes'] : 0,
                    counts_toward_progress: task?.['counts_toward_progress'] ?? true,
                    requirement: task ? task['requirement'] : 'required',
                };
            }),
        };
    });
}
