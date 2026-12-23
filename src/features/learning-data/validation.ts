/**
 * @fileoverview 校验本地演示课程版本和路线发布所需的数据。
 *
 * 课程校验只在生成版本时执行，草稿允许保存不完整内容；路线校验在发布前执行。
 * 返回的提示文案直接显示在课程编辑器的字段下方和路线管理的错误提示区，
 * 共享库写入的内容由后端校验并通过响应 detail 返回，不经过本文件。
 */

import { STAGE_LEVELS } from './types';
import type { CourseContent, CourseRecord, RouteContent } from './types';

/**
 * 检查可引用的演示课程版本所需的内容。
 *
 * 只拦截生成版本必需的字段：名称、等级、适用期次、章节名，以及任务名与预计用时；
 * 简介等可以后补的内容不在此校验。各类错误合并成一个列表，由调用方一次性展示。
 *
 * @param content 待生成版本的课程内容。
 * @returns 校验提示列表，通过时为空。
 */
export function validateCourse(content: CourseContent): string[] {
    const errors: string[] = [];
    if (!content.name.trim()) errors.push('请填写课程名称。');
    errors.push(...Object.values(courseVersionFieldErrors(content)).filter(Boolean));
    if (content.chapters.some((chapter) => !chapter.name.trim())) errors.push('请填写所有章节的名称。');
    if (
        content.chapters.some((chapter) =>
            chapter.tasks.some(
                (task) => !task.name.trim() || !Number.isInteger(task.estimated_minutes) || task.estimated_minutes < 0,
            ),
        )
    )
        errors.push('请填写所有任务的名称，预计用时应为非负整数。');
    return errors;
}

/**
 * 检查生成可用版本所需的等级和适用期次。
 *
 * 按字段返回提示，供课程编辑器挂在对应输入项下方；通过时该字段为空字符串，
 * 因此调用方可以直接用空值判断是否显示错误。
 *
 * @param content 当前课程编辑内容。
 * @returns 各字段的校验提示，通过时对应空字符串。
 */
export function courseVersionFieldErrors(content: CourseContent) {
    return {
        level: content.level?.trim() ? '' : '请选择课程等级。',
        cohort_ids: content.cohort_ids?.some((period) => period.trim()) ? '' : '请填写至少一个适用期次。',
    };
}

/**
 * 检查本地路线是否可以发布，前置课程必须排在当前课程之前。
 *
 * 按阶段顺序遍历课程引用，同一门课只能出现一次；提示用 Set 去重，
 * 避免同一类问题在界面上重复出现。
 *
 * @param content 待发布的路线内容。
 * @param courses 用于核对课程及其版本的目录。
 * @returns 去重后的校验提示，通过时为空。
 */
export function validateRoute(content: RouteContent, courses: CourseRecord[]): string[] {
    const errors = new Set<string>();
    if (!content.name.trim() || !content.period.trim()) errors.add('请填写路线名称和适用期次。');
    if (
        content.stages.some((stage) => !STAGE_LEVELS.includes(stage.level)) ||
        new Set(content.stages.map((stage) => stage.level)).size !== content.stages.length
    )
        errors.add('阶段等级必须有效且不重复。');
    const references = content.stages.flatMap((stage) => stage.courses);
    if (!references.length) errors.add('请至少安排一门课程。');
    // 按路线顺序校验，只有已访问的课程才可用作前置课程。
    // 依次记录已出现的课程，同课重复与前置顺序两项检查共用这份顺序。
    const seen = new Set<string>();
    const catalog = new Map(courses.map((course) => [course.course_id, course]));
    for (const ref of references) {
        const version = catalog.get(ref.course_id)?.versions.find((item) => item.version === ref.version);
        if (!version) errors.add('有课程引用的版本不可用。');
        if (seen.has(ref.course_id)) errors.add('同一路线不能重复引用同一门课程。');
        if (ref.prerequisite_id !== null && !seen.has(ref.prerequisite_id))
            errors.add('前置课程必须排在当前课程之前。');
        seen.add(ref.course_id);
    }
    return [...errors];
}
