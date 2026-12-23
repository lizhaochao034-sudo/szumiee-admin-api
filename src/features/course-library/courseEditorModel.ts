/**
 * @fileoverview 维护课程编辑器的纯数据操作：版本选择、路线引用查找、排序、校验与提交前整理。
 *
 * 本文件不发起请求，也不读写浏览器存储，只计算并返回新的数据。
 * editorContent 负责打开时的归一化，renumber 与 moveItem 维护编辑顺序，
 * validateCourseEditor 与 coursePayload 分别服务于保存前校验和字段整理。
 */

import { courseVersionFieldErrors } from '../learning-data/validation';
import type { Chapter, CourseContent, RouteRecord } from '../learning-data/types';

/**
 * 查找直接引用该课程、或把它作为先修课的路线。
 *
 * 同时扫描草稿与已发布正文；同一路线命中多处也只返回一次，供目录的路线引用列与弹窗统计。
 *
 * @param routes 待检查的路线记录。
 * @param id 要查询的课程 ID。
 * @returns 每条匹配路线只出现一次的列表。
 */
export function referencingRoutes(routes: RouteRecord[], id: string) {
    return routes.filter((route) =>
        [route.draft, route.published].some((content) =>
            content?.stages.some((stage) =>
                stage.courses.some((ref) => ref.course_id === id || ref.prerequisite_id === id),
            ),
        ),
    );
}

/**
 * 按数组顺序为章节和各章任务重排 no，保留原有 ID 与展示编号。
 *
 * 编辑器每次增删、移动章节或接收外部正文后都会调用，使排序位置与界面显示一致。
 *
 * @param chapters 当前草稿章节。
 * @returns 从 1 开始连续编号的新数组。
 */
export function renumber(chapters: Chapter[]): Chapter[] {
    return chapters.map((chapter, index) => ({
        ...chapter,
        no: index + 1,
        tasks: chapter.tasks.map((task, taskIndex) => ({ ...task, no: taskIndex + 1 })),
    }));
}

/**
 * 把指定条目上移或下移一位。
 *
 * 越界时返回原数组而不抛出错误，排序按钮可直接调用，无需额外判断首尾位置。
 *
 * @param items 原数组。
 * @param index 条目的零基索引。
 * @param offset -1 表示上移，1 表示下移。
 * @returns 移动后的新数组，越界时返回原数组。
 */
export function moveItem<T>(items: T[], index: number, offset: -1 | 1): T[] {
    const target = index + offset;
    if (index < 0 || index >= items.length || target < 0 || target >= items.length) return items;
    const next = [...items];
    next.splice(target, 0, ...next.splice(index, 1));
    return next;
}

/**
 * 只接受能被 URL 解析的 HTTP 或 HTTPS 链接。
 *
 * 用于链接校验与渲染 href，可拦下 javascript: 等协议；返回值已去除首尾空白。
 *
 * @param value 原始链接。
 * @returns 合法链接，格式无效时返回 undefined。
 */
export function safeResourceUrl(value?: string) {
    const text = value?.trim() ?? '';
    if (!/^https?:\/\//i.test(text)) return undefined;
    try {
        new URL(text);
        return text;
    } catch {
        return undefined;
    }
}

/**
 * 归一化来源正文：按 no 排序章节与任务后重新编号。
 *
 * 打开已有草稿或复制课程时调用，保证编辑顺序与服务端记录一致；省略来源时返回空白草稿，
 * 供新建流程直接使用。
 *
 * @param content 可选的来源正文。
 * @returns 排序并重新编号的编辑内容，省略来源时返回空白草稿。
 */
export function editorContent(content?: CourseContent): CourseContent {
    if (!content) return { name: '', description: '', chapters: [] };
    return {
        ...content,
        chapters: renumber(
            [...content.chapters]
                .sort((a, b) => a.no - b.no)
                .map((chapter) => ({
                    ...chapter,
                    tasks: [...chapter.tasks].sort((a, b) => a.no - b.no),
                })),
        ),
    };
}

/**
 * 校验去除首尾空白后的名称长度。
 *
 * 空白不计入长度，与 coursePayload 提交前统一 trim 的行为保持一致。
 *
 * @param name 草稿中的原始名称。
 * @returns 首条校验提示，合法时为空字符串。
 */
function nameError(name: string) {
    if (!name.trim()) return '名称不能为空';
    if (name.trim().length > 200) return '名称最多 200 字';
    return '';
}

/**
 * 逐项校验课程、章节和任务，版本模式额外要求等级与期次。
 *
 * CourseEditor 传入 validationMode 后每次渲染都会调用本函数，返回的 Map 同时驱动字段错误与顶部错误摘要；
 * 键为字段名或实体 ID，任务数、时长等复合键的拼接规则由本函数约定，调用方按同一规则查询。
 *
 * @param content 当前编辑内容。
 * @param mode 草稿校验或版本校验。
 * @returns 以字段键索引的错误位置与提示。
 */
export function validateCourseEditor(content: CourseContent, mode: 'draft' | 'version') {
    const errors = new Map<string, { location: string; message: string }>();
    /**
     * 登记当前字段的校验失败。
     *
     * 提示为空表示通过，调用方无需在每处校验前判断结果。
     *
     * @param key 字段错误索引，与界面查询错误时的键一致。
     * @param location 显示在错误摘要中的位置。
     * @param message 校验提示，留空时不登记。
     */
    function check(key: string, location: string, message: string) {
        if (message) errors.set(key, { location, message });
    }
    check('name', '课程', nameError(content.name));
    if (mode === 'version') {
        const fields = courseVersionFieldErrors(content);
        check('level', '课程等级', fields.level);
        check('cohort_ids', '适用期次', fields.cohort_ids);
    }
    // 两个链接都可选，留空时跳过格式校验；填写后必须是完整的 HTTP 或 HTTPS 地址。
    check(
        'web_url',
        '网课链接',
        !content.web_url?.trim() || safeResourceUrl(content.web_url) ? '' : '请输入完整的 HTTP 或 HTTPS 链接',
    );
    check(
        'disk_url',
        '网盘链接',
        !content.disk_url?.trim() || safeResourceUrl(content.disk_url) ? '' : '请输入完整的 HTTP 或 HTTPS 链接',
    );
    // 章节与任务的数量上限对应编辑器中新增按钮的禁用条件，避免加出无法保存的内容。
    check('chapters', '章节目录', content.chapters.length > 500 ? '最多 500 章' : '');
    content.chapters.forEach((chapter, index) => {
        const location = '第 ' + (index + 1) + ' 章';
        check(chapter.chapter_id, location, nameError(chapter.name));
        check(chapter.chapter_id + '-tasks', location, chapter.tasks.length > 200 ? '最多 200 项任务' : '');
        chapter.tasks.forEach((task, taskIndex) => {
            const taskLocation = location + ' · 第 ' + (taskIndex + 1) + ' 项任务';
            check(task.task_id, taskLocation, nameError(task.name));
            check(
                task.task_id + '-minutes',
                taskLocation,
                Number.isSafeInteger(task.estimated_minutes) && task.estimated_minutes >= 0
                    ? ''
                    : '预计用时须为非负整数',
            );
        });
    });
    return errors;
}

/**
 * 整理提交字段：去除名称与链接首尾空白、去掉重复期次并重新编号。
 *
 * 可选字段保持 undefined，避免把未提供的等级或链接写成空串。
 *
 * @param content 编辑中的课程正文。
 * @returns 已整理并去除重复期次的正文。
 */
export function coursePayload(content: CourseContent): CourseContent {
    return {
        ...content,
        ...(content.level !== undefined && { level: content.level.trim() }),
        ...(content.cohort_ids !== undefined && {
            cohort_ids: [...new Set(content.cohort_ids.map((period) => period.trim()).filter(Boolean))],
        }),
        name: content.name.trim(),
        ...(content.web_url !== undefined && { web_url: content.web_url.trim() }),
        ...(content.disk_url !== undefined && { disk_url: content.disk_url.trim() }),
        chapters: renumber(
            content.chapters.map((chapter) => ({
                ...chapter,
                name: chapter.name.trim(),
                tasks: chapter.tasks.map((task) => ({ ...task, name: task.name.trim() })),
            })),
        ),
    };
}
